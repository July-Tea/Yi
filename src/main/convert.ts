/**
 * PDF → Markdown 工作流：Datalab 提取 → 本地图片 → AI 清洗（自检修复）→ 断段缝合 → 视觉复核 → 自动命名。
 * 支持批量：导入的每个 PDF 先入队，按「同时处理篇数」依次开跑；一篇失败不影响其他篇。
 * 复核全程由模型和程序自行完成，不向用户暴露中间结果。
 */
import { copyFile, mkdir, readFile, rm, writeFile, appendFile } from 'node:fs/promises'
import { basename, extname, join } from 'node:path'
import type { ConvertEvent } from '@shared/types'
import { MarkdownCleaner } from './cleaner'
import { extractPdf } from './datalab'
import { atomicWrite, docPath, findDocByPdfHash, findDuplicate, listFolders, newFolderName, readMeta, sha256File, writeMeta } from './library'
import { chooseFolder } from './filing'
import { Llm, configured } from './llm'
import { localizeImageLinks } from './markup'
import { reviewOutline } from './outline'
import { PdfPages } from './pdfpages'
import { reviewWithVision } from './review'
import { getSettings, supervisorOf } from './settings'
import { stitch } from './stitch'
import { tidy } from './tidy'
import { extractCard } from './title'
import { verify } from './verify'
import { docLogger } from './doclog'
import { ms } from './log'

const jobs = new Map<string, AbortController>()
const queue: { id: string; emit: Emit }[] = []
type Emit = (event: ConvertEvent) => void
type ReadyHook = (id: string, file: string) => void

let readyHook: ReadyHook | undefined
/** 文档转换完成后的回调（用于「自动翻译」），由 index.ts 注册。 */
export const onReady = (hook: ReadyHook) => void (readyHook = hook)

export const isActive = (id: string) => jobs.has(id) || queue.some((q) => q.id === id)

export async function cancel(id: string) {
  const at = queue.findIndex((q) => q.id === id)
  if (at >= 0) {
    const [{ emit }] = queue.splice(at, 1)
    await writeMeta(id, { stage: 'failed', error: '已取消' })
    docLogger(id, 'convert').warn('排队中被取消')
    emit({ id, stage: 'cancelled', message: '已取消' })
    return
  }
  jobs.get(id)?.abort()
}

export async function cancelAll() {
  for (const { id } of [...queue]) await cancel(id)
  for (const c of jobs.values()) c.abort()
}

/** 导入一批 PDF：先全部建好文档并排队，再按并发数处理。 */
export async function startMany(pdfPaths: string[], emit: Emit): Promise<{ ids: string[]; reused: string[] }> {
  const ids: string[] = []
  const reused: string[] = []
  for (const pdfPath of pdfPaths) {
    const startedAt = performance.now()
    // 同一份 PDF 已在库里：不重复转换，直接指向原文档。
    const hash = await sha256File(pdfPath)
    const existing = await findDocByPdfHash(hash)
    if (existing) {
      docLogger(existing, 'convert').info('再次导入同一份 PDF，已复用原文档')
      ids.push(existing)
      reused.push(existing)
      continue
    }
    const stem = basename(pdfPath, extname(pdfPath))
    // 同一秒导入多个同名文件时文件夹名会撞，加后缀。
    let id = newFolderName(stem)
    for (let n = 2; ids.includes(id); n++) id = newFolderName(stem) + '-' + n
    const folder = await docPath(id)
    await mkdir(folder, { recursive: true })
    await copyFile(pdfPath, join(folder, '00_original.pdf'))
    await writeMeta(id, { title: stem, stem, stage: 'queued', error: undefined, pdfHash: hash })
    docLogger(id, 'convert').info(`导入 PDF：${pdfPath}（复制 ${ms(startedAt)}ms）`)
    enqueue(id, emit)
    ids.push(id)
  }
  void pump()
  return { ids, reused }
}

export async function start(pdfPath: string, emit: Emit): Promise<string> {
  return (await startMany([pdfPath], emit)).ids[0]
}

export async function retry(id: string, emit: Emit) {
  if (isActive(id)) return
  docLogger(id, 'convert').info('重试转换')
  await writeMeta(id, { stage: 'queued', error: undefined })
  enqueue(id, emit)
  void pump()
}

function enqueue(id: string, emit: Emit) {
  queue.push({ id, emit })
  emit({ id, stage: 'queued', message: '排队中' })
}

let pumping = false
async function pump() {
  if (pumping) return
  pumping = true
  try {
    while (queue.length) {
      const { concurrency } = await getSettings()
      if (jobs.size >= concurrency) break
      const next = queue.shift()!
      jobs.set(next.id, new AbortController()) // 先占位，避免并发 pump 重复启动
      void run(next.id, next.emit).finally(() => void pump())
    }
  } finally {
    pumping = false
  }
}

async function run(id: string, emit: Emit) {
  const controller = jobs.get(id)!
  const { signal } = controller
  await writeMeta(id, { stage: 'converting', error: undefined })
  const folder = await docPath(id)
  const dlog = docLogger(id, 'convert')
  const t0 = performance.now()
  const log = async (event: ConvertEvent) => {
    emit(event)
    await appendFile(join(folder, 'stages.jsonl'), JSON.stringify(event) + '\n').catch(() => {})
  }
  try {
    const settings = await getSettings()
    const meta = await readMeta(id)
    const stem = meta?.stem ?? meta?.title ?? 'document'
    const pdf = join(folder, '00_original.pdf')
    const worker = { baseUrl: settings.baseUrl, model: settings.model, apiKey: settings.apiKey }
    const supervisor = supervisorOf(settings)

    dlog.info(`开始 | 模型=${settings.model} 主管=${supervisor?.model ?? '无'} 视觉复核=${settings.visionReview} 分块=${settings.chunkParagraphs} pipeline=${!!settings.pipelineId} keys(datalab=${!!settings.datalabKey},model=${!!settings.apiKey})`)
    await log({ id, stage: 'extracting', message: '正在提取 PDF' })
    const tExtract = performance.now()
    // 断点续传：上次已完整提取过（原稿、图片清单与全部图片都在），直接复用，不再消耗 Datalab 额度。
    let extracted: Awaited<ReturnType<typeof extractPdf>> | null = null
    try {
      const names: string[] = JSON.parse(await readFile(join(folder, '01_images.json'), 'utf8'))
      const md = await readFile(join(folder, '01_datalab_raw.md'), 'utf8')
      const images: Record<string, Buffer> = {}
      for (const n of names) images[n] = await readFile(join(folder, 'assets', basename(n)))
      if (md.trim()) extracted = { markdown: md, images } as Awaited<ReturnType<typeof extractPdf>>
    } catch {
      extracted = null
    }
    if (extracted) dlog.info('断点续传：复用上次的提取结果')
    const { markdown, images } = extracted ?? (await extractPdf(pdf, settings.pipelineId, settings.datalabKey, signal))
    dlog.info(`提取完成 ${ms(tExtract)}ms：markdown ${markdown.length} 字符，图片 ${Object.keys(images).length} 张`)
    await writeFile(join(folder, '01_datalab_raw.md'), markdown, 'utf8')
    await writeFile(join(folder, '01_images.json'), JSON.stringify(Object.keys(images), null, 2), 'utf8')
    // 重复文件名会互相覆盖，直接拒绝。
    const names = Object.keys(images).map((n) => basename(n))
    if (new Set(names).size !== names.length) throw new Error('提取图片包含重复文件名，无法安全保存')
    if (names.length) {
      await mkdir(join(folder, 'assets'), { recursive: true })
      for (const [name, data] of Object.entries(images)) await writeFile(join(folder, 'assets', basename(name)), data)
    }
    const raw = localizeImageLinks(markdown, Object.keys(images))
    await writeFile(join(folder, `${stem}_source.md`), raw, 'utf8')

    dlog.info(`已保存原稿 ${stem}_source.md（${raw.length} 字符）`)
    await log({ id, stage: 'cleaning', message: '正在整理 Markdown', current: 0, total: 0 })
    const tClean = performance.now()
    const partial = join(folder, `${stem}_cleaned.partial.md`)
    const cleaner = new MarkdownCleaner({
      worker,
      supervisor,
      chunkParagraphs: settings.chunkParagraphs,
      cacheDir: join(folder, '.ai-cache'),
      signal,
      onProgress: (current, total) => emit({ id, stage: 'cleaning', message: '正在整理 Markdown', current, total })
    })
    let result = await cleaner.organize(raw, (text) => atomicWrite(partial, text))
    dlog.info(`清洗完成 ${ms(tClean)}ms：整理稿 ${result.length} 字符`)

    // 断段缝合：规则能确定的被图表/分栏切开的段落。
    const stitched = stitch(result)
    if (stitched.merged) result = stitched.markdown
    dlog.info(`断段缝合：合并 ${stitched.merged} 处`)
    result = tidy(result).markdown

    // 视觉复核：对着 PDF 页面图片核对，只通过受护栏约束的操作修改。出任何问题都不影响文档。
    let vision: Awaited<ReturnType<typeof reviewWithVision>>['stats'] | { skipped: string } | undefined
    const reviewer = supervisor ?? worker
    if (settings.visionReview && configured(reviewer)) {
      const tReview = performance.now()
      await log({ id, stage: 'reviewing', message: '正在对照页面复核', current: 0, total: 0 })
      let pages: PdfPages | undefined
      try {
        pages = await PdfPages.open(id)
        const reviewed = await reviewWithVision(result, {
          llm: new Llm(reviewer, { cacheDir: join(folder, '.ai-cache'), signal }),
          pdf: pages,
          signal,
          onProgress: (current, total) => emit({ id, stage: 'reviewing', message: '正在对照页面复核', current, total })
        })
        result = reviewed.markdown
        vision = reviewed.stats
        dlog.info(`视觉复核 ${ms(tReview)}ms：${JSON.stringify(reviewed.stats)}`)
      } catch (e) {
        if (signal.aborted) throw e
        vision = { skipped: '复核出错' }
        dlog.warn(`视觉复核跳过：${e instanceof Error ? e.message : e}`)
      } finally {
        await pages?.close()
      }
    }

    // 标题层级复核：只把标题大纲交给模型；任何出错都不影响文档。
    if (configured(reviewer)) {
      try {
        const o = await reviewOutline(new Llm(reviewer, { cacheDir: join(folder, '.ai-cache'), signal }), result)
        result = o.markdown
        dlog.info(`标题层级复核：修正 ${o.fixed} 处`)
      } catch (e) {
        if (signal.aborted) throw e
        dlog.warn(`标题层级复核跳过：${e instanceof Error ? e.message : e}`)
      }
    }

    const tidied = tidy(result)
    result = tidied.markdown
    if (tidied.removed) dlog.info(`收尾整理：合并重复的标题或图片 ${tidied.removed} 处`)

    // 终检：整篇与原文对照一次，只记录数量（不记内容）。
    const final = verify(raw, result)
    dlog.info(`终检：${final.ok ? '通过' : final.issues.map((i) => i.kind + ' ' + i.detail).join('；')}，疑似缺失段落 ${final.lost.length}`)

    // 文献卡片（原题、作者、年份、期刊、DOI）→ 命名；查重；归档到已有的合适文件夹。都是锦上添花，出错不影响文档。
    const card = await extractCard(result, new Llm(worker, { signal, cacheDir: join(folder, '.ai-cache') }), stem)
    const latest = (await readMeta(id)) ?? meta
    const title = latest?.titleLocked ? (latest.title ?? stem) : card.title
    const duplicateOf = await findDuplicate(id, card.title, card.paper.doi).catch(() => undefined)
    let filed: string | undefined
    if (settings.autoFile && !latest?.folder) {
      try {
        const folders = await listFolders()
        filed = (await chooseFolder(new Llm(supervisor && configured(supervisor) ? supervisor : worker, { signal, cacheDir: join(folder, '.ai-cache') }), folders, card.title, card.paper, result)) ?? undefined
      } catch (e) {
        if (signal.aborted) throw e
        dlog.warn(`自动归档跳过：${e instanceof Error ? e.message : e}`)
      }
    }
    dlog.info(`文献卡片：作者 ${card.paper.authors.length} 位，年份=${card.paper.year ?? '-'}，期刊=${card.paper.venue ? '有' : '-'}，DOI=${card.paper.doi ? '有' : '-'}；重复=${duplicateOf ? '是' : '否'}；归档=${filed ? '已放入文件夹' : '未归档'}`)
    const cleanedFile = `${stem}_cleaned.md`
    await writeFile(join(folder, cleanedFile), result.trimEnd() + '\n', 'utf8')
    await rm(partial, { force: true })
    await writeFile(
      join(folder, 'review.json'),
      JSON.stringify({ at: new Date().toISOString(), durationMs: Math.round(performance.now() - t0), cleaner: cleaner.stats, stitched: stitched.merged, vision, final: { ok: final.ok, issues: final.issues.map((i) => i.kind), lostParagraphs: final.lost.length } }, null, 2),
      'utf8'
    )
    await writeMeta(id, { stage: 'ready', title, error: undefined, paper: card.paper, duplicateOf, ...(filed ? { folder: filed } : {}) })
    dlog.info(`全部完成，标题长度 ${title.length}，总耗时 ${ms(t0)}ms`)
    await log({ id, stage: 'complete' })
    if (settings.autoTranslate) readyHook?.(id, cleanedFile)
  } catch (e) {
    const cancelled = signal.aborted
    const message = cancelled ? '已取消' : e instanceof Error ? e.message : String(e)
    if (cancelled) dlog.warn(`用户取消（已运行 ${ms(t0)}ms）`)
    else dlog.error(`转换失败（已运行 ${ms(t0)}ms）：${e instanceof Error ? (e.stack ?? e.message) : e}`)
    await writeMeta(id, { stage: 'failed', error: message })
    await log({ id, stage: cancelled ? 'cancelled' : 'error', message })
  } finally {
    jobs.delete(id)
  }
}
