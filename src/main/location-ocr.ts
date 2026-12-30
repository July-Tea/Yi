import { access, constants, mkdtemp, readFile, rm, stat } from 'node:fs/promises'
import { delimiter, isAbsolute, join } from 'node:path'
import { tmpdir } from 'node:os'
import { atomicWrite, docPath } from './library'
import { run, searchPath } from './subprocess'
import type { OcrLanguage, OcrOptions, OcrStatus, PdfTextPage } from '@shared/pdf-location'
import { logger, ms } from './log'

const log = logger('location-ocr')
const jobs = new Map<string, AbortController>()
const MAX_CACHE = 32 * 1024 * 1024
const MAX_PDF = 256 * 1024 * 1024
const languages = new Set<OcrLanguage>(['eng', 'chi_sim', 'eng+chi_sim'])

async function executable(name: string, custom?: string) {
  const paths = custom ? (isAbsolute(custom) ? [custom] : []) : searchPath().split(delimiter).filter(isAbsolute).map((dir) => join(dir, name))
  for (const path of paths) {
    try {
      await access(path, constants.X_OK)
      if ((await stat(path)).isFile()) return path
    } catch { /* try the next path */ }
  }
  return undefined
}

async function detect(options: OcrOptions): Promise<{ status: OcrStatus; binary?: string }> {
  const [binary, brew] = await Promise.all([executable('ocrmypdf', options.path.trim()), executable('brew')])
  const available = !!brew
  if (!binary) return { status: { state: 'missing', brew: available } }
  try {
    const version = await run(binary, ['--version'], { timeoutMs: 8000 })
    const number = version.tail.trim().match(/^\d+\.\d+(?:\.\d+)?[^\s]*/)?.[0]
    if (version.code !== 0 || !number) return { status: { state: 'broken', brew: available } }
    const tesseract = await executable('tesseract')
    if (!tesseract) return { status: { state: 'broken', brew: available, version: number } }
    const langs = await run(tesseract, ['--list-langs'], { timeoutMs: 8000 })
    if (langs.code !== 0) return { status: { state: 'broken', brew: available, version: number } }
    const packs = new Set(langs.tail.trim().split(/\s+/))
    if (!options.language.split('+').every((language) => packs.has(language))) return { status: { state: 'language', brew: available, version: number } }
    return { binary, status: { state: 'ready', brew: available, version: number } }
  } catch {
    return { status: { state: 'broken', brew: available } }
  }
}

function validate(options: OcrOptions) {
  if (!languages.has(options?.language) || typeof options.path !== 'string' || options.path.length > 4096) throw new Error('OCR 设置无效')
}

export async function ocrStatus(options: OcrOptions) {
  validate(options)
  return (await detect(options)).status
}

async function cacheFiles(id: string, language: OcrLanguage) {
  if (!languages.has(language)) throw new Error('OCR 语言无效')
  const original = await docPath(id, '00_original.pdf')
  const { size, mtimeMs, ctimeMs } = await stat(original)
  return { original, size, stamp: [size, mtimeMs, ctimeMs].join('/'), path: await docPath(id, '.pdf-location-v1-' + language + '.json') }
}

type Cache = { stamp: string; pages: Record<number, PdfTextPage> }
async function readCache(path: string, stamp: string): Promise<Cache> {
  try {
    if ((await stat(path)).size <= MAX_CACHE) {
      const cache = JSON.parse(await readFile(path, 'utf8')) as Cache
      if (cache.stamp === stamp && cache.pages && typeof cache.pages === 'object') return cache
    }
  } catch { /* cache can be rebuilt */ }
  return { stamp, pages: {} }
}

export async function readOcrPages(id: string, language: OcrLanguage) {
  const { path, stamp } = await cacheFiles(id, language)
  return readCache(path, stamp)
}

export async function saveOcrPages(id: string, language: OcrLanguage, expected: string, pages: Record<number, PdfTextPage>) {
  const { path, stamp } = await cacheFiles(id, language)
  if (expected !== stamp) return
  const cache = await readCache(path, stamp)
  const encoded = JSON.stringify({ stamp, pages: { ...cache.pages, ...pages } })
  if (encoded.length <= MAX_CACHE / 2) await atomicWrite(path, encoded)
}

export const cancelLocationOcr = (id: string) => jobs.get(id)?.abort()

export async function recognizePages(id: string, options: OcrOptions, pages: number[]) {
  validate(options)
  if (!Array.isArray(pages) || !pages.length || pages.length > 12 || pages.some((page) => !Number.isSafeInteger(page) || page < 1 || page > 10000)) throw new Error('OCR 页码无效')
  if (jobs.size) return { state: 'busy' as const }
  const controller = new AbortController()
  jobs.set(id, controller)
  const t = performance.now()
  let temp: string | undefined
  try {
    const { original, stamp, size } = await cacheFiles(id, options.language)
    if (size > MAX_PDF) return { state: 'large' as const }
    const { binary, status } = await detect(options)
    if (controller.signal.aborted) return { state: 'cancelled' as const }
    if (!binary) return status
    temp = await mkdtemp(join(tmpdir(), 'yi-location-ocr-'))
    const output = join(temp, 'recognized.pdf')
    const result = await run(binary, ['--force-ocr', '--skip-big', '50', '--pages', pages.join(','), '--output-type', 'pdf', '--optimize', '0', '--jobs', '2', '-l', options.language, original, output], { signal: controller.signal, timeoutMs: 6 * 60_000 })
    if (result.code !== 0) {
      log.warn('识别失败，退出码 ' + result.code + '，耗时 ' + ms(t) + 'ms')
      return { state: 'failed' as const }
    }
    if ((await stat(output)).size > MAX_PDF) return { state: 'large' as const }
    const bytes = await readFile(output)
    controller.signal.throwIfAborted()
    log.info('识别完成，页数 ' + pages.length + '，耗时 ' + ms(t) + 'ms')
    return { state: 'complete' as const, stamp, bytes }
  } catch {
    if (!controller.signal.aborted) log.warn('识别未完成，耗时 ' + ms(t) + 'ms')
    return { state: controller.signal.aborted ? 'cancelled' as const : 'failed' as const }
  } finally {
    if (temp) await rm(temp, { recursive: true, force: true }).catch(() => {})
    jobs.delete(id)
  }
}
