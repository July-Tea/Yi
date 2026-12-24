import { shell } from 'electron'
import { cp, mkdir, readFile, readdir, rename, stat, writeFile, copyFile } from 'node:fs/promises'
import { basename, extname, join, resolve, sep } from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import type { DocRecord, DocStage, FolderRecord, LibraryState, PaperCard } from '@shared/types'
import { getSettings } from './settings'
import { nameTaken, reorder, sanitize, subtreeIds } from '@shared/tree'
import { logger } from './log'
import { pairFiles } from './pairing'

const log = logger('library')

interface Meta {
  title: string
  stage: DocStage
  updated: string
  stem?: string
  folder?: string
  error?: string
  /** 用户手动改过名：自动命名不再覆盖 */
  titleLocked?: boolean
  paper?: PaperCard
  duplicateOf?: string
  reviewIncomplete?: boolean
  reviewError?: string
  reviewCount?: string
  reviewLeft?: string
  reviewing?: boolean
  /** 原始 PDF 的 sha256，导入时用来识别重复 */
  pdfHash?: string
}

export const libraryDir = async () => (await getSettings()).libraryDir

/** 解析文档内路径，拒绝越出文档文件夹的请求。 */
export async function docPath(id: string, file = ''): Promise<string> {
  const root = resolve(await libraryDir())
  const folder = resolve(root, id)
  if (!folder.startsWith(root + sep)) throw new Error('非法文档 id')
  const target = resolve(folder, file)
  if (target !== folder && !target.startsWith(folder + sep)) throw new Error('非法文件路径')
  return target
}

export async function readMeta(id: string): Promise<Meta | null> {
  try {
    return JSON.parse(await readFile(join(await docPath(id), 'document.json'), 'utf8'))
  } catch {
    return null
  }
}

export async function writeMeta(id: string, patch: Partial<Meta>, touch = true): Promise<Meta> {
  const folder = await docPath(id)
  await mkdir(folder, { recursive: true })
  const current = (await readMeta(id)) ?? { title: id, stage: 'imported' as DocStage, updated: '' }
  const next: Meta = { ...current, ...patch, updated: touch ? new Date().toISOString() : current.updated }
  if (patch.error === undefined && 'error' in patch) delete next.error
  await atomicWrite(join(folder, 'document.json'), JSON.stringify(next, null, 2))
  return next
}

export function newFolderName(stem: string): string {
  const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14)
  return `${stamp}_${stem.replace(/[\\/:*?"<>|\x00-\x1f]/g, '_').slice(0, 60)}`
}

export function firstHeading(markdown: string): string | undefined {
  return /^#[ \t]+(.+)$/m.exec(markdown)?.[1].trim()
}

/** 笔记也是 Markdown，但不是稿子：不能列进文档的文件里，更不能被当成正文打开。 */
export const NOTES_FILE = 'yi-notes.md'

const rank = (f: string) => (f.endsWith('_cleaned.md') ? 0 : f.endsWith('_source.md') ? 1 : f.endsWith('.partial.md') ? 4 : f.endsWith('_translated.md') ? 3 : 2) // 译文不能排到导入的稿子前面

export async function listDocs(isActive: (id: string) => boolean, isTranslating: (id: string) => boolean = () => false): Promise<LibraryState> {
  const root = await libraryDir()
  await mkdir(root, { recursive: true })
  const out: DocRecord[] = []
  // 各篇一起读：逐篇等的话，文档一多启动就慢
  await Promise.all((await readdir(root, { withFileTypes: true })).map(async (entry) => {
    if (!entry.isDirectory() || entry.name.startsWith('.')) return
    const id = entry.name
    const folder = join(root, id)
    const names = await readdir(folder)
    const files = names.filter((n) => n.toLowerCase().endsWith('.md') && n !== NOTES_FILE).sort((a, b) => rank(a) - rank(b) || a.localeCompare(b))
    const meta = await readMeta(id)
    if (!meta && !files.length) return
    let stage = meta?.stage ?? 'imported'
    let error = meta?.error
    let reviewing = !!meta?.reviewing
    let reviewIncomplete = meta?.reviewIncomplete
    // 只重新复核时被打断：文档本身是好的，不算转换失败。
    if (reviewing && !isActive(id)) {
      stage = 'ready'
      reviewing = false
      reviewIncomplete = true
    }
    if ((stage === 'converting' || stage === 'queued') && !isActive(id)) {
      stage = 'failed'
      error = error ?? '转换被中断，可以重新识别。'
    }
    const updated = meta?.updated ?? (await stat(folder)).mtime.toISOString()
    out.push({
      id,
      title: meta?.title ?? id,
      stage,
      updated,
      error,
      files,
      primary: files[0],
      hasPdf: names.includes('00_original.pdf'),
      folder: meta?.folder,
      paper: meta?.paper,
      duplicateOf: meta?.duplicateOf,
      reviewIncomplete,
      reviewError: reviewIncomplete ? meta?.reviewError : undefined,
      reviewCount: meta?.reviewCount,
      reviewLeft: meta?.reviewLeft,
      reviewResumable: names.includes('review-pending.json') || names.includes('.pi-review'),
      reviewing,
      translated: !!files[0] && names.includes(pairFiles(files[0]).translated),
      translating: isTranslating(id)
    })
  }))
  const { folders, order } = await readIndex()
  const known = new Set(folders.map((f) => f.id))
  for (const d of out) if (d.folder && !known.has(d.folder)) d.folder = undefined // 文件夹已不存在 → 视为未分类
  out.sort((a, b) => b.updated.localeCompare(a.updated) || a.id.localeCompare(b.id))
  return { docs: out, folders: folders.sort((a, b) => a.name.localeCompare(b.name, 'zh')), order }
}

export const listFolders = async () => (await readIndex()).folders

export const sha256File = async (path: string) => createHash('sha256').update(await readFile(path)).digest('hex')

const docIds = async () => (await readdir(await libraryDir(), { withFileTypes: true })).filter((e) => e.isDirectory() && !e.name.startsWith('.')).map((e) => e.name)

/** 库里是否已有同一份 PDF（旧文档没有记录哈希时现算并补上）。 */
export async function findDocByPdfHash(hash: string, except: string[] = []): Promise<string | undefined> {
  for (const id of await docIds()) {
    if (except.includes(id)) continue
    const meta = await readMeta(id)
    if (!meta) continue
    let h = meta.pdfHash
    if (!h) {
      try {
        h = await sha256File(await docPath(id, '00_original.pdf'))
        await writeMeta(id, { pdfHash: h }, false)
      } catch {
        continue // 没有原始 PDF（导入的 Markdown）
      }
    }
    if (h === hash) return id
  }
}

const normTitle = (t: string) => t.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim()

/** 找库里 DOI 或标题相同的另一篇文献。 */
export async function findDuplicate(self: string, title: string, doi?: string): Promise<string | undefined> {
  const mine = normTitle(title)
  for (const id of await docIds()) {
    if (id === self) continue
    const meta = await readMeta(id)
    if (!meta || meta.stage !== 'ready') continue
    if (doi && meta.paper?.doi === doi) return id
    if (mine.length >= 12 && normTitle(meta.title) === mine) return id
  }
}

// ── 文件夹与手动顺序：逻辑分组，记在文档库根目录的 .yi-library.json，不改动磁盘上的文档路径 ──
const indexFile = async () => join(await libraryDir(), '.yi-library.json')

interface Index { folders: FolderRecord[]; order: string[] }

async function readIndex(): Promise<Index> {
  const path = await indexFile()
  let text: string
  try {
    text = await readFile(path, 'utf8')
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return { folders: [], order: [] }
    throw e // 读不到时不能当作空，否则下次保存会覆盖掉原有文件夹
  }
  try {
    const raw = JSON.parse(text)
    return { folders: sanitize(raw.folders ?? []), order: Array.isArray(raw.order) ? raw.order.filter((x: unknown) => typeof x === 'string') : [] }
  } catch (e) {
    const backup = `${path}.corrupt-${Math.round((await stat(path)).mtimeMs)}`
    await copyFile(path, backup)
    log.error(`文件夹索引损坏，已备份到 ${backup}，按空处理: ${e}`)
    return { folders: [], order: [] }
  }
}

/** 读、改、写排队进行：连着拖几下时后一次不会盖掉前一次。change 抛错则什么都不写。 */
let indexQueue: Promise<unknown> = Promise.resolve()
function updateIndex(change: (index: Index) => Index | Promise<Index>): Promise<void> {
  const run = indexQueue.then(async () => {
    const next = await change(await readIndex())
    await mkdir(await libraryDir(), { recursive: true })
    await atomicWrite(await indexFile(), JSON.stringify(next, null, 2))
  })
  indexQueue = run.catch(() => {})
  return run
}

const cleanName = (name: string) => {
  const n = name.trim().slice(0, 60)
  if (!n) throw new Error('名称不能为空')
  return n
}

export async function createFolder(name: string, parent?: string): Promise<string> {
  const clean = cleanName(name)
  const id = randomUUID()
  await updateIndex(({ folders, order }) => {
    if (parent && !folders.some((f) => f.id === parent)) throw new Error('上级文件夹不存在')
    if (nameTaken(folders, parent, clean)) throw new Error('同一位置已有同名文件夹')
    return { folders: [...folders, { id, name: clean, ...(parent ? { parent } : {}) }], order }
  })
  log.info(`新建文件夹 ${id} 「${clean}」 parent=${parent ?? '-'}`)
  return id
}

export async function renameFolder(id: string, name: string) {
  const clean = cleanName(name)
  await updateIndex(({ folders, order }) => {
    const target = folders.find((f) => f.id === id)
    if (!target) throw new Error('文件夹不存在')
    if (nameTaken(folders, target.parent, clean, id)) throw new Error('同一位置已有同名文件夹')
    return { folders: folders.map((f) => (f.id === id ? { ...f, name: clean } : f)), order }
  })
  log.info(`重命名文件夹 ${id} → 「${clean}」`)
}

/** 移动文件夹（连同其内容）；不能移入自身或自己的子孙。parent 为 null 表示移到顶层。 */
export async function moveFolder(id: string, parent: string | null, level?: string[]) {
  await updateIndex(({ folders, order }) => {
    const target = folders.find((f) => f.id === id)
    if (!target) throw new Error('文件夹不存在')
    if (parent) {
      if (!folders.some((f) => f.id === parent)) throw new Error('目标文件夹不存在')
      if (subtreeIds(folders, id).has(parent)) throw new Error('不能把文件夹移到它自己的子文件夹里')
    }
    if (nameTaken(folders, parent ?? undefined, target.name, id)) throw new Error('目标位置已有同名文件夹')
    return { folders: folders.map((f) => (f.id === id ? { id: f.id, name: f.name, ...(parent ? { parent } : {}) } : f)), order: reorder(order, [id], level) }
  })
  log.info(`移动文件夹 ${id} → ${parent ?? '根目录'}`)
}

/** 删除文件夹：其中的文档与子文件夹上移一级，不会删除任何文档。 */
export async function removeFolder(id: string) {
  await updateIndex(async ({ folders, order }) => {
    const target = folders.find((f) => f.id === id)
    if (!target) return { folders, order }
    const up = target.parent
    log.info(`删除文件夹 ${id} 「${target.name}」，内容上移到 ${up ?? '根目录'}`)
    const moved = [id, ...folders.filter((f) => f.parent === id).map((f) => f.id)]
    for (const entry of await readdir(await libraryDir(), { withFileTypes: true })) {
      if (!entry.isDirectory() || (await readMeta(entry.name))?.folder !== id) continue
      await writeMeta(entry.name, { folder: up }, false)
      moved.push(entry.name)
    }
    return {
      folders: folders.filter((f) => f.id !== id).map((f) => (f.parent === id ? { id: f.id, name: f.name, ...(up ? { parent: up } : {}) } : f)),
      order: reorder(order, moved)
    }
  })
}

/** 移动一篇或多篇文档，或只在原位置换顺序。 */
export async function moveDoc(id: string | string[], folder: string | null, level?: string[]) {
  const ids = [id].flat()
  await updateIndex(async ({ folders, order }) => {
    if (folder && !folders.some((f) => f.id === folder)) throw new Error('文件夹不存在')
    for (const d of ids) if (((await readMeta(d))?.folder ?? null) !== folder) await writeMeta(d, { folder: folder ?? undefined }, false)
    return { folders, order: reorder(order, ids, level) }
  })
  log.info(`移动文档 ${ids.join('、')} → ${folder ?? '根目录'}`)
}

export async function renameDoc(id: string, title: string) {
  const clean = title.trim()
  if (!clean) throw new Error('标题不能为空')
  await writeMeta(id, { title: clean, titleLocked: true })
  log.info(`重命名文档 ${id} → ${clean}`)
}

export async function trashDoc(id: string) {
  await shell.trashItem(await docPath(id))
  log.info(`文档移到废纸篓 ${id}`)
}

/** 导入已有 Markdown（连同同级 assets 目录）。 */
export async function importMarkdownFile(path: string): Promise<string> {
  const stem = basename(path, extname(path))
  const id = newFolderName(stem)
  const folder = await docPath(id)
  await mkdir(folder, { recursive: true })
  await copyFile(path, join(folder, basename(path)))
  const assets = join(path, '..', 'assets')
  try {
    if ((await stat(assets)).isDirectory()) await cp(assets, join(folder, 'assets'), { recursive: true })
  } catch {
    /* 无 assets */
  }
  const text = await readFile(path, 'utf8')
  await writeMeta(id, { title: firstHeading(text) ?? stem, stage: 'imported' })
  log.info(`导入 Markdown ${path} → ${id}（${text.length} 字符）`)
  return id
}

export async function atomicWrite(path: string, content: string) {
  const tmp = `${path}.${randomUUID()}.tmp` // 唯一临时名：同一文件并发写入时互不踩踏
  await writeFile(tmp, content, 'utf8')
  await rename(tmp, path)
}
