import { shell } from 'electron'
import { cp, mkdir, readFile, readdir, rename, stat, writeFile, copyFile } from 'node:fs/promises'
import { basename, extname, join, resolve, sep } from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import type { DocRecord, DocStage, FolderRecord, LibraryState, PaperCard } from '@shared/types'
import { getSettings } from './settings'
import { nameTaken, sanitize, subtreeIds } from '@shared/tree'
import { pairFiles } from './pairing'
import { logger } from './log'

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
  reviewCount?: string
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

const rank = (f: string) => (f.endsWith('_cleaned.md') ? 0 : f.endsWith('_source.md') ? 1 : f.endsWith('.partial.md') ? 3 : 2)

export async function listDocs(isActive: (id: string) => boolean): Promise<LibraryState> {
  const root = await libraryDir()
  await mkdir(root, { recursive: true })
  const out: DocRecord[] = []
  for (const entry of await readdir(root, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.name.startsWith('.')) continue
    const id = entry.name
    const folder = join(root, id)
    const names = await readdir(folder)
    const files = names.filter((n) => n.toLowerCase().endsWith('.md')).sort((a, b) => rank(a) - rank(b) || a.localeCompare(b))
    const meta = await readMeta(id)
    if (!meta && !files.length) continue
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
      error = error ?? '转换被中断，可重试。'
    }
    let translated: DocRecord['translated']
    const recordName = names.find((n) => n.endsWith('.yi.json'))
    if (recordName) {
      try {
        const rec = JSON.parse(await readFile(join(folder, recordName), 'utf8'))
        const sourceFile = files.find((f) => pairFiles(f).record === recordName)
        const done = (rec.entries as unknown[]).filter(Boolean).length
        if (sourceFile) translated = { done, total: Math.max(done, rec.total ?? rec.entries.length) }
      } catch (e) {
        log.warn(`翻译记录损坏，已忽略 ${id}/${recordName}: ${e}`)
      }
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
      translated,
      folder: meta?.folder,
      paper: meta?.paper,
      duplicateOf: meta?.duplicateOf,
      reviewIncomplete,
      reviewCount: meta?.reviewCount,
      reviewing
    })
  }
  const folders = await readFolders()
  const known = new Set(folders.map((f) => f.id))
  for (const d of out) if (d.folder && !known.has(d.folder)) d.folder = undefined // 文件夹已不存在 → 视为未分类
  out.sort((a, b) => b.updated.localeCompare(a.updated))
  return { docs: out, folders: folders.sort((a, b) => a.name.localeCompare(b.name, 'zh')) }
}

export const listFolders = () => readFolders()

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

// ── 文件夹：逻辑分组，记在文档库根目录的 .yi-library.json，不改动磁盘上的文档路径 ──
const indexFile = async () => join(await libraryDir(), '.yi-library.json')

async function readFolders(): Promise<FolderRecord[]> {
  const path = await indexFile()
  let text: string
  try {
    text = await readFile(path, 'utf8')
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return []
    throw e // 读不到时不能当作空，否则下次保存会覆盖掉原有文件夹
  }
  try {
    return sanitize(JSON.parse(text).folders ?? [])
  } catch (e) {
    const backup = `${path}.corrupt-${Math.round((await stat(path)).mtimeMs)}`
    await copyFile(path, backup)
    log.error(`文件夹索引损坏，已备份到 ${backup}，按空处理: ${e}`)
    return []
  }
}

async function writeFolders(folders: FolderRecord[]) {
  await mkdir(await libraryDir(), { recursive: true })
  await atomicWrite(await indexFile(), JSON.stringify({ folders }, null, 2))
}

const cleanName = (name: string) => {
  const n = name.trim().slice(0, 60)
  if (!n) throw new Error('名称不能为空')
  return n
}

export async function createFolder(name: string, parent?: string): Promise<string> {
  const folders = await readFolders()
  const clean = cleanName(name)
  if (parent && !folders.some((f) => f.id === parent)) throw new Error('上级文件夹不存在')
  if (nameTaken(folders, parent, clean)) throw new Error('同一位置已有同名文件夹')
  const id = randomUUID()
  await writeFolders([...folders, { id, name: clean, ...(parent ? { parent } : {}) }])
  log.info(`新建文件夹 ${id} 「${clean}」 parent=${parent ?? '-'}`)
  return id
}

export async function renameFolder(id: string, name: string) {
  const folders = await readFolders()
  const clean = cleanName(name)
  const target = folders.find((f) => f.id === id)
  if (!target) throw new Error('文件夹不存在')
  if (nameTaken(folders, target.parent, clean, id)) throw new Error('同一位置已有同名文件夹')
  await writeFolders(folders.map((f) => (f.id === id ? { ...f, name: clean } : f)))
  log.info(`重命名文件夹 ${id} → 「${clean}」`)
}

/** 移动文件夹（连同其内容）；不能移入自身或自己的子孙。parent 为 null 表示移到顶层。 */
export async function moveFolder(id: string, parent: string | null) {
  const folders = await readFolders()
  const target = folders.find((f) => f.id === id)
  if (!target) throw new Error('文件夹不存在')
  if (parent) {
    if (!folders.some((f) => f.id === parent)) throw new Error('目标文件夹不存在')
    if (subtreeIds(folders, id).has(parent)) throw new Error('不能把文件夹移到它自己的子文件夹里')
  }
  if (nameTaken(folders, parent ?? undefined, target.name, id)) throw new Error('目标位置已有同名文件夹')
  await writeFolders(folders.map((f) => (f.id === id ? { id: f.id, name: f.name, ...(parent ? { parent } : {}) } : f)))
  log.info(`移动文件夹 ${id} → ${parent ?? '根目录'}`)
}

/** 删除文件夹：其中的文档与子文件夹上移一级，不会删除任何文档。 */
export async function removeFolder(id: string) {
  const folders = await readFolders()
  const target = folders.find((f) => f.id === id)
  if (!target) return
  const up = target.parent
  log.info(`删除文件夹 ${id} 「${target.name}」，内容上移到 ${up ?? '根目录'}`)
  await writeFolders(
    folders.filter((f) => f.id !== id).map((f) => (f.parent === id ? { id: f.id, name: f.name, ...(up ? { parent: up } : {}) } : f))
  )
  for (const entry of await readdir(await libraryDir(), { withFileTypes: true })) {
    if (!entry.isDirectory()) continue
    if ((await readMeta(entry.name))?.folder === id) await writeMeta(entry.name, { folder: up }, false)
  }
}

export async function moveDoc(id: string, folder: string | null) {
  if (folder && !(await readFolders()).some((f) => f.id === folder)) throw new Error('文件夹不存在')
  await writeMeta(id, { folder: folder ?? undefined }, false)
  log.info(`移动文档 ${id} → ${folder ?? '根目录'}`)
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
