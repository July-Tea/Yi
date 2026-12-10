/** PDF → Markdown 工作流：Datalab 提取 → 本地图片 → AI 清洗 → 排版定稿。步骤与产物文件名与原版一致。 */
import { copyFile, mkdir, rm, writeFile, appendFile } from 'node:fs/promises'
import { basename, extname, join } from 'node:path'
import type { ConvertEvent } from '@shared/types'
import { MarkdownCleaner } from './cleaner'
import { extractPdf } from './datalab'
import { atomicWrite, docPath, firstHeading, newFolderName, readMeta, writeMeta } from './library'
import { localizeImageLinks } from './markup'
import { getSettings } from './settings'
import { docLogger } from './doclog'
import { ms } from './log'

const jobs = new Map<string, AbortController>()
type Emit = (event: ConvertEvent) => void

export const isActive = (id: string) => jobs.has(id)
export const cancel = (id: string) => jobs.get(id)?.abort()

export async function start(pdfPath: string, emit: Emit): Promise<string> {
  const startedAt = performance.now()
  const stem = basename(pdfPath, extname(pdfPath))
  const id = newFolderName(stem)
  const folder = await docPath(id)
  await mkdir(folder, { recursive: true })
  await copyFile(pdfPath, join(folder, '00_original.pdf'))
  await writeMeta(id, { title: stem, stem, stage: 'converting', error: undefined })
  docLogger(id, 'convert').info(`导入 PDF：${pdfPath}（复制 ${ms(startedAt)}ms）`)
  void run(id, emit)
  return id
}

export async function retry(id: string, emit: Emit) {
  if (jobs.has(id)) return
  docLogger(id, 'convert').info('重试转换')
  await writeMeta(id, { stage: 'converting', error: undefined })
  void run(id, emit)
}

async function run(id: string, emit: Emit) {
  const controller = new AbortController()
  jobs.set(id, controller)
  const { signal } = controller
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

    dlog.info(`开始 | 模型=${settings.model} 分块=${settings.chunkParagraphs} pipeline=${!!settings.pipelineId} keys(datalab=${!!settings.datalabKey},model=${!!settings.apiKey})`)
    await log({ id, stage: 'extracting', message: '正在提取 PDF' })
    const tExtract = performance.now()
    const { markdown, images } = await extractPdf(pdf, settings.pipelineId, settings.datalabKey, signal)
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
      apiKey: settings.apiKey,
      baseUrl: settings.baseUrl,
      model: settings.model,
      chunkParagraphs: settings.chunkParagraphs,
      cacheDir: join(folder, '.ai-cache'),
      signal,
      onProgress: (current, total) => emit({ id, stage: 'cleaning', message: '正在整理 Markdown', current, total })
    })
    const result = await cleaner.organize(raw, (text) => atomicWrite(partial, text))
    dlog.info(`清洗完成 ${ms(tClean)}ms：整理稿 ${result.length} 字符`)
    await writeFile(join(folder, `${stem}_cleaned.md`), result.trimEnd() + '\n', 'utf8')
    await rm(partial, { force: true })
    await writeMeta(id, { stage: 'ready', title: firstHeading(result) ?? stem, error: undefined })
    dlog.info(`全部完成，总耗时 ${ms(t0)}ms`)
    await log({ id, stage: 'complete' })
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

