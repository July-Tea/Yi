/**
 * PDF → Markdown 工作流：提取（云端 Datalab 或本机 Marker）→ 本地图片 → AI 清洗（自检修复）→ 断段缝合 → 视觉复核 → 自动命名。
 * 支持批量：导入的每个 PDF 先入队，经「提取 → 整理 → 复核」三段流水线（见 pipeline.ts）；
 * 每段有自己的名额，一篇做完一段就让出名额，下一篇马上接上。一篇失败不影响其他篇。
 * 复核全程由模型和程序自行完成，不向用户暴露中间结果。
 */
import OpenAI from 'openai'
import { modelError, reasonOf } from './reason'
import { createHash } from 'node:crypto'
import { copyFile, mkdir, readdir, readFile, rm, stat, writeFile, appendFile } from 'node:fs/promises'
import { basename, extname, join } from 'node:path'
import type { AgentActivity, ConvertEvent } from '@shared/types'
import { MarkdownCleaner, type CleanStats } from './cleaner'
import { extractPdf } from './datalab'
import { atomicWrite, docPath, findDocByPdfHash, libraryDir, newFolderName, readMeta, sha256File, writeMeta } from './library'
import { catalog } from './catalog'
import { configured, isClaude, Llm, type ModelConf } from './llm'
import { localizeImageLinks } from './markup'
import { PdfPages } from './pdfpages'
import { RenderPage } from './render'
import { findMissing } from './coverage'
import { locateTable, parseSheet, type TableEvidence } from './table-diff'
import { splitParagraphs } from '@shared/paragraphs'
import { fakeTables, looksLikeChart } from '@shared/charts'
import { pipeGrid } from '@shared/table-layout'
import { describeAbreast, findAbreast, ratioOf } from './abreast'
import { captureFrom, captureLog } from './capture'
import { PageFinder, needsRestore, residueLines, restoreFigures } from './figures'
import type { AgentStat, Pending, Checkpoint } from './agent/review'
import { refigure } from './refigure'
import { agentOf, modelName, reviewersOf, workerOf } from './models'
import { getSettings, markerHome } from './settings'
import { preferencePrompt } from './memory'
import { writeBaseline } from './baseline'
import { clearChunkCache, extractWithMarker, hasLlama, needsLlama, resolveBinary } from './marker'
import { stitch } from './stitch'
import { tidy } from './tidy'
import { describeTables, markLooks, pageLooks } from './table-check'
import { verify } from './verify'
import { docLogger } from './doclog'
import { ms } from './log'
import { Pipeline, type Job, type Limits, type Stage } from './pipeline'

/** 一篇文档在三段之间传递的成果与上下文（只在内存里；落盘的部分仍支持断点续传）。 */
interface Ctx {
  emit: Emit
  reviewOnly?: boolean
  /** 重新复核时不接上次的，整篇从头来 */
  fresh?: boolean
  t0: number
  settings?: Awaited<ReturnType<typeof getSettings>>
  folder?: string
  stem?: string
  raw?: string
  result?: string
  partial?: string
  cleanerStats?: CleanStats
  stitched?: number
  figures?: number
}
type Emit = (event: ConvertEvent) => void
type ReadyHook = (id: string, file: string) => void
type ConvertJob = Job<Ctx>

/** 复核已经从产品里去掉，代码先留着；只有测试还打开它 */
const REVIEW = process.env.YI_REVIEW === '1'

const STAGE_LABEL: Record<Stage, string> = { extract: '提取', clean: '整理', review: '复核' }
const WAIT_MESSAGE: Record<Stage, string> = { extract: '排队中', clean: '等待整理', review: '等待复核' }

/** 把假表格换回原图之后的原稿：清洗、终检与复核都以它为准；_source.md 保持提取时的样子。 */
const RESTORED = '.restored-source'
const readRaw = (folder: string, source: string) => readFile(join(folder, RESTORED), 'utf8').catch(() => readFile(join(folder, source), 'utf8'))

/** 用到时才打开原 PDF；打不开就当没有，整理照常进行。 */
function lazyOriginal(id: string) {
  let opening: Promise<{ pages: PdfPages; finder: PageFinder } | null> | undefined
  return {
    get: () =>
      (opening ??= PdfPages.open(id).then(
        (pages) => ({ pages, finder: new PageFinder({ pages: pages.pages, layout: (n) => pages.layout(n).catch(() => ({ width: 0, height: 0, runs: [] })) }) }),
        () => (docLogger(id, 'convert').warn('打不开原 PDF，跳过与原页的对照'), null)
      )),
    close: async () => void (await (await opening)?.pages.close().catch(() => {}))
  }
}

const pipeline = new Pipeline<Ctx>({
  limits: async (): Promise<Limits> => {
    const s = await getSettings()
    // 本地 Marker 吃满 CPU/内存，一次只做一篇；云端 Datalab 按设置并行
    return { extract: s.extractEngine === 'marker' ? 1 : s.extractConcurrency, clean: s.concurrency, review: s.concurrency }
  },
  run: (stage, job) => (job.ctx.reviewOnly ? runReview(job) : stage === 'extract' ? runExtract(job) : stage === 'clean' ? runClean(job) : runFinish(job)),
  onStart: (job, waited) => {
    if (waited >= 50) docLogger(job.id, 'convert').info(`进入「${STAGE_LABEL[job.stage]}」，排队等了 ${Math.round(waited)}ms`)
  },
  onWait: (job) => {
    docLogger(job.id, 'convert').info(`本段完成，等待「${STAGE_LABEL[job.stage]}」的名额`)
    job.ctx.emit({ id: job.id, stage: job.stage === 'clean' ? 'cleaning' : 'reviewing', message: WAIT_MESSAGE[job.stage], waiting: true })
  },
  onCancelWaiting: async (job) => {
    const { emit, reviewOnly } = job.ctx
    await writeMeta(job.id, reviewOnly ? { stage: 'ready', reviewing: false } : { stage: 'failed', error: '已取消' })
    docLogger(job.id, 'convert').warn('排队中被取消')
    emit({ id: job.id, stage: 'cancelled', message: '已取消', reviewOnly })
  },
  onError: (job, e) => docLogger(job.id, 'convert').error(`流水线内部错误：${e instanceof Error ? (e.stack ?? e.message) : e}`)
})

let readyHook: ReadyHook | undefined
/** 文档转换完成后的回调（用于「自动翻译」），由 index.ts 注册。 */
export const onReady = (hook: ReadyHook) => void (readyHook = hook)

export const isActive = (id: string) => pipeline.has(id)
export const activeCount = () => pipeline.size

const recoveryFile = (id: string) => docPath(id, '.pi-review-resume.json')
const reviewVersion = (text: string) => createHash('sha256').update(text).digest('hex')

export async function cancel(id: string) {
  await pipeline.cancel(id)
  await rm(await recoveryFile(id), { force: true }).catch(() => {})
}

export async function cancelAll() {
  const ids = await readdir(await libraryDir()).catch(() => [])
  await pipeline.cancelAll()
  await Promise.all(ids.map(async (id) => rm(await recoveryFile(id), { force: true }).catch(() => {})))
}

export async function recover(emit: Emit) {
  const settings = await getSettings()
  if (!configured(agentOf(settings))) return
  const root = await libraryDir()
  for (const entry of await readdir(root, { withFileTypes: true }).catch(() => [])) {
    if (!entry.isDirectory() || entry.name.startsWith('.') || isActive(entry.name)) continue
    const id = entry.name
    const folder = await docPath(id)
    const saved = await readFile(await recoveryFile(id), 'utf8').then(JSON.parse).catch(() => null)
    if (!saved) continue
    const meta = await readMeta(id)
    if (meta?.stage !== 'converting') continue
    const names = await readdir(folder)
    if (saved.reviewOnly === true) {
      if (!REVIEW) continue
      const file = names.find((name) => name.endsWith('_cleaned.md'))
      const before = file && await readFile(join(folder, file), 'utf8').catch(() => null)
      if (typeof before === 'string' && reviewVersion(before) === saved.version) enqueue(id, emit, true)
    } else {
      const stem = meta.stem ?? meta.title ?? 'document'
      const partial = join(folder, stem + '_cleaned.partial.md')
      const [result, raw] = await Promise.all([
        readFile(partial, 'utf8'), readRaw(folder, stem + '_source.md')
      ]).catch(() => [])
      if (result !== undefined && raw !== undefined && reviewVersion(result) === saved.version) {
        pipeline.add(id, { emit, t0: performance.now(), settings, folder, stem, raw, result, partial }, 'review')
      }
    }
  }
  void pipeline.kick()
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
  void pipeline.kick()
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
  void pipeline.kick()
}

/** 只重新复核：在当前整理稿上再跑一遍 Agent。上次没做完的接着做；fresh 是整篇从头来。 */
export async function review(id: string, emit: Emit, fresh = false) {
  if (isActive(id)) return
  if (!configured(agentOf(await getSettings()))) throw new Error('请先在设置中配置 Agent 模型')
  docLogger(id, 'convert').info(fresh ? '重新复核（从头开始）' : '重新复核')
  await writeMeta(id, { stage: 'queued', reviewing: true, error: undefined })
  enqueue(id, emit, true, fresh)
  void pipeline.kick()
}

function enqueue(id: string, emit: Emit, reviewOnly?: boolean, fresh?: boolean) {
  pipeline.add(id, { emit, reviewOnly, fresh, t0: 0 }, reviewOnly ? 'review' : 'extract')
  emit({ id, stage: 'queued', message: '排队中', reviewOnly })
}

/** 发出进度事件，并把它记进这篇文档的 stages.jsonl。 */
async function logEvent(job: ConvertJob, event: ConvertEvent) {
  job.ctx.emit(event)
  if (job.ctx.folder) await appendFile(join(job.ctx.folder, 'stages.jsonl'), JSON.stringify(event) + '\n').catch(() => {})
}

/** 给用户看的原因；模型接口的错要点明是它，免得和提取服务混淆 */
const failure = (e: unknown) => (e instanceof OpenAI.APIError ? modelError(e) : reasonOf(e))

/** 任何一段出错或被取消：记下原因、标为失败，这一篇到此为止（其他篇不受影响）。 */
async function failStage(job: ConvertJob, e: unknown): Promise<false> {
  const dlog = docLogger(job.id, 'convert')
  const cancelled = job.controller.signal.aborted
  const message = cancelled ? '已取消' : failure(e)
  const ran = Math.round(performance.now() - job.ctx.t0)
  if (cancelled) dlog.warn(`用户取消（已运行 ${ran}ms，在「${STAGE_LABEL[job.stage]}」）`)
  else dlog.error(`转换失败（已运行 ${ran}ms，在「${STAGE_LABEL[job.stage]}」）：${e instanceof Error ? (e.stack ?? e.message) : e}`)
  await writeMeta(job.id, { stage: 'failed', error: message })
  await logEvent(job, { id: job.id, stage: cancelled ? 'cancelled' : 'error', message })
  return false
}

/** PDF 总页数（用来决定要不要分段）；取不到就当作未知，整本一次做完。 */
async function pageCountOf(id: string): Promise<number | undefined> {
  let pages: PdfPages | undefined
  try {
    pages = await PdfPages.open(id)
    return pages.pages
  } catch (e) {
    docLogger(id, 'convert').warn(`取不到页数，Marker 整本一次处理：${e instanceof Error ? e.message : e}`)
    return undefined
  } finally {
    await pages?.close().catch(() => {})
  }
}

/** 第一段：从 PDF 提取 Markdown 与图片，存下原稿。 */
async function runExtract(job: ConvertJob): Promise<boolean> {
  const { id, ctx } = job
  const { signal } = job.controller
  const dlog = docLogger(id, 'convert')
  ctx.t0 = performance.now()
  try {
    await writeMeta(id, { stage: 'converting', error: undefined, reviewing: false })
    const folder = (ctx.folder = await docPath(id))
    const settings = (ctx.settings = await getSettings())
    const meta = await readMeta(id)
    const stem = (ctx.stem = meta?.stem ?? meta?.title ?? 'document')
    const pdf = join(folder, '00_original.pdf')
    const reviewer = agentOf(settings)

    dlog.info(`开始 | 模型=${workerOf(settings).model} 复核=${REVIEW && settings.agentReview ? reviewer.model : '关'} 引擎=${settings.extractEngine}${settings.extractEngine === 'marker' ? '/' + settings.markerMode : ''} pipeline=${!!settings.pipelineId} keys(datalab=${!!settings.datalabKey},model=${!!workerOf(settings).apiKey})`)
    const local = settings.extractEngine === 'marker'
    // 均衡/高精度要靠 llama.cpp；没装时 Marker 会悄悄退回快速模式（不提取插图），这里明确说出来
    const noLlama = local && needsLlama(settings.markerMode) && !(await hasLlama())
    if (noLlama) dlog.warn(`未找到 llama-server，Marker 的「${settings.markerMode}」模式会退回快速模式，不提取插图`)
    await logEvent(job, { id, stage: 'extracting', message: local ? (noLlama ? '正在提取 PDF（本机 Marker，未装 llama.cpp，按快速模式）' : '正在提取 PDF（本机 Marker）') : '正在提取 PDF' })
    const tExtract = performance.now()
    // 断点续传：上次已完整提取过（原稿、图片清单与全部图片都在），直接复用，不再消耗 Datalab 额度或本机算力。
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
    const chunkCache = join(folder, '.marker-chunks')
    const { markdown, images } =
      extracted ??
      (local
        ? await extractWithMarker(pdf, {
            binary: resolveBinary(markerHome(), settings.markerPath),
            mode: settings.markerMode,
            signal,
            pageCount: await pageCountOf(id),
            cacheDir: chunkCache,
            onProgress: (p) => ctx.emit({ id, stage: 'extracting', message: '正在提取 PDF（本机 Marker）', current: p.pages, total: p.total })
          })
        : await extractPdf(pdf, settings.pipelineId, settings.datalabKey, signal))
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
    const raw = (ctx.raw = localizeImageLinks(markdown, Object.keys(images)))
    await writeFile(join(folder, `${stem}_source.md`), raw, 'utf8')
    await clearChunkCache(chunkCache).catch(() => {}) // 整份结果已落盘，分段缓存用不着了
    dlog.info(`已保存原稿 ${stem}_source.md（${raw.length} 字符）`)
    signal.throwIfAborted()
    return true
  } catch (e) {
    return failStage(job, e)
  }
}

/** 第二段：AI 清洗、断段缝合、整理。 */
async function runClean(job: ConvertJob): Promise<boolean> {
  const { id, ctx } = job
  const { signal } = job.controller
  const dlog = docLogger(id, 'convert')
  const original = lazyOriginal(id)
  try {
    const { folder, stem, settings } = ctx
    if (!folder || stem === undefined || ctx.raw === undefined || !settings) throw new Error('缺少提取结果，无法整理')
    await logEvent(job, { id, stage: 'cleaning', message: '正在整理 Markdown', current: 0, total: 0 })
    let at = { current: 0, total: 0 }
    const doing = new Map<string, AgentActivity>()
    const show = (row?: AgentActivity) => {
      if (row) doing.set(row.name, row)
      ctx.emit({ id, stage: 'cleaning', message: '正在整理 Markdown', ...at, agents: [...doing.values()] })
    }

    const raw = (ctx.raw = await restore(id, folder, ctx, original, show, signal))
    const tClean = performance.now()
    const partial = (ctx.partial = join(folder, `${stem}_cleaned.partial.md`))
    const cleaner = new MarkdownCleaner({
      worker: workerOf(settings),
      preferences: await preferencePrompt(),
      residue: residueLines(raw),
      original: {
        agent: agentOf(settings),
        find: async (text) => (await original.get())?.finder.pagesOf(text) ?? [],
        image: async (n) => (await original.get())!.pages.image(n, 1300),
        text: async (n) => (await original.get())!.pages.text(n)
      },
      onRescue: (page, fixed) => show({ name: '对照原页', doing: [page ? `正在看第 ${page} 页` : '', fixed ? `修好 ${fixed} 处` : ''].filter(Boolean).join('，') || '没有改动', done: !page }),
      cacheDir: join(folder, '.ai-cache'),
      signal,
      onProgress: (current, total) => { at = { current, total }; show() }
    })
    let result = await cleaner.organize(raw, (text) => atomicWrite(partial, text))
    ctx.cleanerStats = cleaner.stats
    dlog.info(`清洗完成 ${ms(tClean)}ms：整理稿 ${result.length} 字符`)

    // 断段缝合：规则能确定的被图表/分栏切开的段落。
    const stitched = stitch(result)
    if (stitched.merged) result = stitched.markdown
    ctx.stitched = stitched.merged
    dlog.info(`断段缝合：合并 ${stitched.merged} 处`)
    ctx.result = tidy(result).markdown
    signal.throwIfAborted()

    if (/^\s*\|/m.test(ctx.result)) {
      const pdf = await original.get()
      const ruled = pdf && (await markLooks(ctx.result, pdf.finder, pageLooks(pdf.pages)).catch(() => null))
      if (ruled?.marked) ctx.result = ruled.markdown
      if (ruled) dlog.info(`表格对照原页：${ruled.marked} 张照原页改了画线或粗体`)
    }
    signal.throwIfAborted()
    return true
  } catch (e) {
    return failStage(job, e)
  } finally {
    await original.close()
  }
}

/** 把抽成假表格的图换回原页截图。找不准的保持原样；出错不影响整理。 */
async function restore(id: string, folder: string, ctx: Ctx, original: ReturnType<typeof lazyOriginal>, show: (row: AgentActivity) => void, signal: AbortSignal): Promise<string> {
  const raw = ctx.raw!
  const dlog = docLogger(id, 'convert')
  await rm(join(folder, RESTORED), { force: true })
  if (!needsRestore(raw)) return raw
  const t = performance.now()
  const name = '还原图表'
  show({ name, doing: '在原页上找图' })
  try {
    const pdf = await original.get()
    if (!pdf) return show({ name, doing: '打不开原 PDF，已跳过', done: true }), raw
    const taken = new Map<number, number>()
    await mkdir(join(folder, 'assets'), { recursive: true })
    const { markdown, restored, missed } = await restoreFigures(raw, pdf.finder, async ({ page, rect }) => {
      signal.throwIfAborted()
      const png = await pdf.pages.crop(page, rect)
      if (!png) return null
      const n = (taken.get(page) ?? 0) + 1
      taken.set(page, n)
      const file = `chart-p${page}-${n}.png`
      await writeFile(join(folder, 'assets', file), png)
      return 'assets/' + file
    }, (done, total) => show({ name, doing: `第 ${Math.min(done + 1, total)}/${total} 张` }))
    ctx.figures = restored
    show({ name, doing: restored ? `从原页截回 ${restored} 张图` : '没有需要截回的图', done: true })
    dlog.info(`还原图表 ${ms(t)}ms：截回 ${restored} 张，没找准 ${missed} 处`)
    if (restored) await writeFile(join(folder, RESTORED), markdown, 'utf8')
    return markdown
  } catch (e) {
    if (signal.aborted) throw e
    show({ name, doing: '没有成功，已跳过', done: true })
    dlog.warn('还原图表出错，保留提取原样')
    return raw
  }
}

/** 第三段：Agent 复核、终检、命名、查重、归档，写入成品。 */
async function runFinish(job: ConvertJob): Promise<boolean> {
  const { id, ctx } = job
  const { signal } = job.controller
  const dlog = docLogger(id, 'convert')
  try {
    const { folder, stem, raw, settings, partial } = ctx
    let result = ctx.result
    if (!folder || stem === undefined || raw === undefined || result === undefined || !settings || !partial) throw new Error('缺少整理结果，无法复核')
    const worker = workerOf(settings)
    const reviewer = agentOf(settings)

    // Agent 复核：并行分段处理，再终审全篇；出任何问题都不影响文档。
    let review: AgentStat[] | { skipped: string } | undefined
    let checked: Awaited<ReturnType<typeof agentReview>> | undefined
    if (REVIEW && settings.agentReview && configured(reviewer)) {
      await logEvent(job, { id, stage: 'reviewing', message: 'Agent 正在复核', current: 0, total: 0 })
      await atomicWrite(partial, result)
      await atomicWrite(await recoveryFile(id), JSON.stringify({ reviewOnly: false, version: reviewVersion(result) }))
      checked = await agentReview(id, result, raw, reviewer, signal, ctx.emit)
      ;({ markdown: result, review } = checked)
    }

    const tidied = tidy(result)
    result = tidied.markdown
    if (tidied.removed) dlog.info(`收尾整理：合并重复的标题或图片 ${tidied.removed} 处`)

    // 终检：整篇与原文对照一次，只记录数量（不记内容）。
    const final = verify(raw, result, { optional: residueLines(raw) })
    dlog.info(`终检：${final.ok ? '通过' : final.issues.map((i) => i.kind + ' ' + i.detail).join('；')}，疑似缺失段落 ${final.lost.length}`)

    const card = await catalog(id, result, stem, settings, worker, signal, 'convert')
    const cleanedFile = `${stem}_cleaned.md`
    await writeFile(join(folder, cleanedFile), result.trimEnd() + '\n', 'utf8')
    await writeBaseline(folder, result.trimEnd() + '\n') // 之后用户手改了什么，就是和它比出来的
    await rm(partial, { force: true })
    await writeFile(
      join(folder, 'review.json'),
      JSON.stringify({ at: new Date().toISOString(), durationMs: Math.round(performance.now() - ctx.t0), figures: ctx.figures, cleaner: ctx.cleanerStats, stitched: ctx.stitched, review, final: { ok: final.ok, issues: final.issues.map((i) => i.kind), lostParagraphs: final.lost.length } }, null, 2),
      'utf8'
    )
    await rm(await recoveryFile(id), { force: true })
    await writeMeta(id, { stage: 'ready', error: undefined, ...card, ...(await reviewState(id, { incomplete: false, pending: null, ...checked }, result.trimEnd() + '\n')) })
    dlog.info(`全部完成，标题长度 ${card.title.length}，总耗时 ${ms(ctx.t0)}ms`)
    await logEvent(job, { id, stage: 'complete', incomplete: !!checked?.incomplete, reason: checked?.reason, summary: { figures: ctx.figures ?? 0, rescued: ctx.cleanerStats?.rescued ?? 0 } })
    if (settings.autoTranslate) readyHook?.(id, cleanedFile)
    return true
  } catch (e) {
    return failStage(job, e)
  }
}

const pendingFile = async (id: string) => join(await docPath(id), 'review-pending.json')

/** 还差哪一步，给人看的 */
function leftWords(p: Pending): string {
  const steps = [p.parts.length && `第 ${p.parts.map((x) => x.n).join('、')} 部分`, p.final && '终审'].filter(Boolean).join('和')
  const pages = new Set([...p.parts.flatMap((x) => (x.pages ?? []).filter((n) => !x.seen?.includes(n))), ...(p.final ? (p.again ?? []).map((a) => a.page).filter((n) => !p.seen?.includes(n)) : [])])
  return `${steps}没做完${pages.size ? `，还差 ${pages.size} 页` : ''}`
}

/** 记下没跑成的部分，返回要写进文档信息的字段。 */
async function reviewState(id: string, done?: { incomplete: boolean; reason?: string; pending?: Pending | null }, text?: string) {
  const file = await pendingFile(id)
  // pending 为 undefined：这次整个没跑起来，上次的记录留着
  if (done?.pending) await writeFile(file, JSON.stringify({ ...done.pending, ...(text ? { saved: reviewVersion(text) } : {}) }), 'utf8')
  else if (!done || done.pending === null) await rm(file, { force: true })
  const p = done?.pending
  const reviewCount = p ? `${p.total - p.parts.length - (p.final ? 1 : 0)}/${p.total}` : undefined
  return { reviewIncomplete: !!done?.incomplete, reviewError: done?.incomplete ? done.reason : undefined, reviewCount, reviewLeft: p ? leftWords(p) : undefined }
}

/** 不再提示这篇的复核未完成。 */
export async function dismissReview(id: string) {
  if (isActive(id)) return
  docLogger(id, 'convert').info('忽略复核提示') // 进度留着：以后想接着做还能接
  await writeMeta(id, { reviewIncomplete: false, reviewError: undefined, reviewCount: undefined, reviewLeft: undefined }, false)
}

/** 正在复核的稿子，随时可取 */
const drafts = new Map<string, () => Promise<string>>()
/** 复核改到一半的全文，给等待页实时看；没在复核就没有 */
export const draftNow = async (id: string): Promise<string | null> => (await drafts.get(id)?.()) ?? null

const imagesOf = (md: string) => [...new Set([...md.matchAll(/!\[[^\]]*\]\((assets\/[^)\s]+)\)/g)].map((m) => m[1]))]

/**
 * 复核前先把误认成表格的图换回原页截图，不调用模型：让 Agent 一张张截又慢，还会漏。截得对不对由它们逐页看。
 * 换好的稿子记下来：中途退出后还用同一份，前面的进度才认得。已经有进度的不再动它的起点。
 */
async function redraw(id: string, folder: string, markdown: string, resumed: boolean): Promise<string> {
  const root = join(folder, '.pi-review'), file = join(root, 'figures.json')
  const from = reviewVersion(markdown)
  const kept = await readFile(file, 'utf8').then((t) => JSON.parse(t) as { from: string; after: string }, () => null)
  if (kept?.from === from) return kept.after
  if (resumed || !fakeTables(splitParagraphs(markdown)).length || (await stat(root).then(() => true, () => false))) return markdown
  try {
    const { after } = await refigure(id, markdown)
    await mkdir(root, { recursive: true })
    await atomicWrite(file, JSON.stringify({ from, after }))
    return after
  } catch (e) {
    docLogger(id, 'convert').warn(`换回原图没成，交给 Agent 看：${failure(e)}`)
    return markdown
  }
}

/**
 * 0.4.3 及以前存的进度：那时终审一个人把要看的页全看完，没有「复查」这一步。
 * 他还没改过稿子的，他看过的页划掉，剩下的分给几个人看；已经改过的，直接回到他那里接着做。
 */
async function fromOld(root: string, point: Checkpoint): Promise<Checkpoint> {
  if (point.looked !== undefined) return point
  const seen = new Set<number>()
  let touched = false
  for (const name of await readdir(root)) {
    if (!name.startsWith('full.md-')) continue
    const pages = await readFile(join(root, name, 'pages.json'), 'utf8').then((t) => Object.keys(JSON.parse(t)).map(Number), () => [])
    if (await readFile(join(root, name, 'full.md'), 'utf8').catch(() => point.start) === point.start) pages.forEach((n) => seen.add(n))
    else touched ||= pages.length > 0
  }
  return touched ? { ...point, looked: true } : { ...point, looked: false, again: point.again.filter((a) => !seen.has(a.page)) }
}

async function agentReview(id: string, markdown: string, raw: string, conf: ModelConf, signal: AbortSignal, emit: Emit, reviewOnly?: boolean, resume?: Pending) {
  const dlog = docLogger(id, 'convert')
  const t = performance.now()
  let pages: PdfPages | undefined
  const screen = new RenderPage(id)
  try {
    pages = await PdfPages.open(id)
    // Agent 依赖很重，第一次复核时才加载，不拖慢启动
    const [{ reviewWithAgents }, { runReviewWorkflow }, { COPY_SYSTEM }] = await Promise.all([import('./agent/review'), import('./agent/workflow'), import('./agent/prompt')])
    const folder = await docPath(id)
    const finder = new PageFinder({ pages: pages.pages, layout: (n) => pages!.layout(n).catch(() => ({ width: 0, height: 0, runs: [] })) })
    // 先照原页量好画线和粗体，Agent 看到的就是量过的；它改完再量一遍，写错的改回来
    const measured = pageLooks(pages)
    const drawn = await redraw(id, folder, markdown, !!resume)
    const start = (await markLooks(drawn, finder, measured).catch(() => null))?.markdown ?? markdown
    const texts: string[] = []
    for (let n = 1; n <= pages.pages; n++) texts.push(await pages.text(n).catch(() => ''))
    const copier = new Llm(conf, { signal, cacheDir: join(folder, '.ai-cache'), also: reviewersOf(await getSettings()) })
    /** 每张表：在原页哪里，以及只看截图独立抄的一份。抄不成不要紧，照样核对 */
    const tables = async (md: string, onProgress?: (done: number, total: number, page?: number) => void): Promise<TableEvidence[]> => {
      const list = splitParagraphs(md).filter((b, i, all) => b.trimStart().startsWith('|') && !looksLikeChart(all, i))
      const out: (TableEvidence | null)[] = list.map(() => null)
      let next = 0
      let copied = 0
      onProgress?.(0, list.length)
      await Promise.all(Array.from({ length: Math.min(5, list.length) }, async () => {
        while (next < list.length) {
          const k = next++
          let page: number | undefined
          try {
            const grid = pipeGrid(list[k])
            const spots = grid ? await locateTable(list[k], finder) : []
            page = spots[0]?.page
            if (!grid || !spots.length) continue
            const images: string[] = []
            for (const s of spots) { const shot = await pages!.photo(s.page, s.rect).catch(() => null); if (shot) images.push(shot) }
            const reply = images.length ? await copier.chat({ system: COPY_SYSTEM, user: '请抄录图片里的这张表格。', images, maxTokens: 16_000, tag: '抄录表格' }).catch((e) => { if (signal.aborted) throw e; return '' }) : ''
            out[k] = { grid, spots, blind: parseSheet(reply), text: spots.map((s) => texts[s.page - 1]).join('\n') }
          } finally { onProgress?.(++copied, list.length, page) }
        }
      }))
      const found = out.filter((e) => !!e)
      dlog.info(`表格 ${list.length} 张：在原页找到 ${found.length} 张，独立抄录 ${found.filter((e) => e.blind).length} 张`)
      return found
    }
    // 中途取消的，工作副本里还引用着这些图，下次要接着用：先记着，跑成了再清掉没用上的
    const shots = await captureLog(join(folder, '.pi-review'))
    if (drawn !== markdown) await Promise.all(imagesOf(drawn).filter((f) => !markdown.includes(f)).map((f) => shots.add(f)))
    const reviewed = await reviewWithAgents(start, {
      conf,
      strictCompletion: true,
      run: (input) => runReviewWorkflow(input, join(folder, '.pi-review'), raw),
      pdf: pages,
      raw,
      workdir: join(await docPath(id), '.agent'),
      signal,
      resume,
      checkpoint: {
        load: () => readFile(join(folder, '.pi-review', 'final.json'), 'utf8').then(JSON.parse).then((point) => fromOld(join(folder, '.pi-review'), point)).catch(() => undefined),
        save: async (point) => { await mkdir(join(folder, '.pi-review'), { recursive: true }); await atomicWrite(join(folder, '.pi-review', 'final.json'), JSON.stringify(point)) }
      },
      preferences: await preferencePrompt(),
      render: (md) => screen.shots(md),
      tables,
      missing: (md) => findMissing(md, texts),
      witness: texts.join('\n'),
      pageTexts: texts,
      capture: { ...captureFrom(folder, { finder: async () => finder, crop: (n, rect) => pages!.crop(n, rect) }), onCaptured: (c) => shots.add(c.file) },
      layoutHints: async (md, part) => {
        const list = await findAbreast(splitParagraphs(md), finder, {
          ratio: (path) => /^(?:\.\/)?(?:assets\/)?[^/\\]+$/.test(path) ? readFile(join(folder, path)).then(ratioOf, () => null) : Promise.resolve(null),
          region: async (n, rect) => { const png = await pages!.crop(n, rect); return png && ratioOf(png) }
        })
        dlog.info(`版面比对：${list.length} 处像是并排的`)
        return (part ? '' : await describeTables(md, finder).catch(() => '')) + describeAbreast(list)
      },
      using: () => modelName(conf),
      // 每个 Agent 是一个 Claude Code 进程，同时开少一些
      concurrency: () => (isClaude(conf) ? 3 : 5),
      onDraft: (now) => drafts.set(id, now),
      onProgress: (current, total, agents, flow) => emit({ id, stage: 'reviewing', message: 'Agent 正在复核', current, total, agents, flow, reviewOnly })
    })
    const failed = reviewed.agents.filter((x) => x.failed).length
    dlog.info(`反向查漏：复核前 ${findMissing(start, texts).length} 处，复核后 ${findMissing(reviewed.markdown, texts).length} 处`)
    // 都做完了，各 Agent 的工作副本就用不上了；留着会让下次「重新复核」直接拿旧结果
    if (!reviewed.pending) await shots.clean(folder, reviewed.markdown)
    if (!reviewed.pending) await rm(join(folder, '.pi-review'), { recursive: true, force: true })
    dlog.info(`Agent 复核 ${ms(t)}ms：${reviewed.agents.length} 个，采纳 ${reviewed.agents.filter((x) => x.accepted).length} 个，没做完 ${failed} 个`)
    const looks = await markLooks(reviewed.markdown, finder, measured).catch(() => null)
    if (looks?.marked) reviewed.markdown = looks.markdown
    return { markdown: reviewed.markdown, review: reviewed.agents as AgentStat[] | { skipped: string }, incomplete: !!reviewed.pending, reason: reviewed.agents.find((x) => x.failed)?.stopped, pending: reviewed.pending as Pending | null | undefined }
  } catch (e) {
    if (signal.aborted) throw e
    dlog.warn('Agent 复核出错，保留整理稿')
    return { markdown, review: { skipped: '复核出错' } as AgentStat[] | { skipped: string }, incomplete: true, reason: failure(e) as string | undefined, pending: undefined as Pending | null | undefined }
  } finally {
    drafts.delete(id)
    await Promise.all([pages?.close(), screen.close()])
  }
}

/** 只重新复核：在当前整理稿上再跑一遍 Agent（直接进复核段）。 */
async function runReview(job: ConvertJob): Promise<boolean> {
  const { id } = job
  const { emit } = job.ctx
  const { signal } = job.controller
  const dlog = docLogger(id, 'convert')
  try {
    await writeMeta(id, { stage: 'converting' })
    emit({ id, stage: 'reviewing', message: 'Agent 正在复核', current: 0, total: 0, reviewOnly: true })
    const folder = await docPath(id)
    const names = await readdir(folder)
    const cleaned = names.find((n) => n.endsWith('_cleaned.md'))
    if (!cleaned) throw new Error('没有找到整理稿')
    const file = join(folder, cleaned)
    const before = await readFile(file, 'utf8')
    const source = names.find((n) => n.endsWith('_source.md'))
    const raw = source ? await readRaw(folder, source) : before
    if (job.ctx.fresh) {
      // 从头开始：以现在的稿子为准，上次的进度都不要
      await (await captureLog(join(folder, '.pi-review'))).clean(folder, before)
      await rm(join(folder, '.pi-review'), { recursive: true, force: true })
      await rm(await pendingFile(id), { force: true })
      job.ctx.fresh = false
    }
    const resume: Pending | undefined = await readFile(await pendingFile(id), 'utf8').then(JSON.parse).catch(() => undefined)
    // 之后改过稿子，或者工作副本不在了：以现在的稿子为准，终审只看还没看过的页
    if (resume?.saved !== reviewVersion(before) || !names.includes('.pi-review')) delete resume?.start
    await atomicWrite(await recoveryFile(id), JSON.stringify({ reviewOnly: true, version: reviewVersion(before) }))
    const done = await agentReview(id, before, raw, agentOf(await getSettings()), signal, emit, true, resume)
    signal.throwIfAborted()
    const after = tidy(done.markdown).markdown.trimEnd() + '\n'
    if (after !== before) {
      // 复核期间用户若改过文档，以用户的为准。
      if ((await readFile(file, 'utf8')) !== before) throw new Error('复核期间文档被修改，结果未写入')
      // 补跑时留着最早的那份：它才是复核动手之前的样子
      if (!resume || !(await stat(file + '.bak').catch(() => null))) await writeFile(file + '.bak', before, 'utf8')
      await atomicWrite(file, after)
    }
    await writeBaseline(folder, after)
    await rm(await recoveryFile(id), { force: true })
    await writeMeta(id, { stage: 'ready', reviewing: false, ...(await reviewState(id, done, after)) })
    emit({ id, stage: 'complete', reviewOnly: true, incomplete: done.incomplete, reason: done.reason })
    return true
  } catch (e) {
    const cancelled = signal.aborted
    if (cancelled) dlog.warn('用户取消复核')
    else dlog.error(`复核失败：${e instanceof Error ? (e.stack ?? e.message) : e}`)
    await writeMeta(id, { stage: 'ready', reviewing: false, ...(cancelled ? {} : { reviewIncomplete: true, reviewError: failure(e) }) })
    emit({ id, stage: cancelled ? 'cancelled' : 'error', message: cancelled ? '已取消' : failure(e), reviewOnly: true })
    return false
  }
}
