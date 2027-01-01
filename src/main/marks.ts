/** 批注（annotations.json）、书签（bookmarks.json）、就地问答（yi-asks.json）与笔记（yi-notes.md）的存取。内容只留在文档文件夹里，不进日志。 */
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { applyMark, readMarks, type Mark, type MarkOp } from '@shared/marks'
import { readAsks } from '@shared/quick'
import { readBookmarks, type Bookmark } from '@shared/bookmarks'
import type { Ask } from '@shared/types'
import { editNote, nextVersions, type NoteEdit, type NoteVersion } from '@shared/notes'
import { NOTES_FILE, atomicWrite, docPath } from './library'
import { logger } from './log'

const log = logger('notes')

const marksFile = (id: string) => docPath(id, 'annotations.json')
const notesFile = (id: string) => docPath(id, NOTES_FILE)
const versionsFile = (id: string) => docPath(id, NOTES_FILE.replace(/\.md$/, '.history.json'))
const missing = (e: unknown) => (e as NodeJS.ErrnoException).code === 'ENOENT'

/** 同一篇文档的读改写排着队来，界面和 AI 同时写也不会互相盖掉。 */
const queues = new Map<string, Promise<unknown>>()
function inTurn<T>(id: string, job: () => Promise<T>): Promise<T> {
  const run = (queues.get(id) ?? Promise.resolve()).catch(() => {}).then(job)
  queues.set(id, run)
  void run.catch(() => {}).finally(() => { if (queues.get(id) === run) queues.delete(id) })
  return run
}

async function load(id: string): Promise<Mark[]> {
  const path = await marksFile(id)
  let text: string
  try { text = await readFile(path, 'utf8') } catch (e) { if (missing(e)) return []; throw e }
  try {
    return readMarks(JSON.parse(text))
  } catch {
    await rename(path, path + '.broken') // 文件坏了：留一份原样的，不直接覆盖
    return []
  }
}

export const listMarks = (id: string) => inTurn(id, () => load(id))
export const changeMarks = (id: string, op: MarkOp) => inTurn(id, async () => {
  const next = applyMark(await load(id), op)
  if (next.length) await atomicWrite(await marksFile(id), JSON.stringify(next, null, 1))
  else await rm(await marksFile(id), { force: true })
  return next
})

const bookmarksFile = (id: string) => docPath(id, 'bookmarks.json')
export const listBookmarks = (id: string) => inTurn(id, async () => {
  const path = await bookmarksFile(id)
  let text: string
  try { text = await readFile(path, 'utf8') } catch (e) { if (missing(e)) return []; throw e }
  try {
    return readBookmarks(JSON.parse(text))
  } catch {
    await rename(path, path + '.broken')
    return []
  }
})
export const saveBookmarks = (id: string, list: Bookmark[]) => inTurn(id, async () => {
  if (list.length) await atomicWrite(await bookmarksFile(id), JSON.stringify(list, null, 1))
  else await rm(await bookmarksFile(id), { force: true })
})

const asksFile = (id: string) => docPath(id, 'yi-asks.json')
export const listAsks = (id: string) => inTurn(id, async () => {
  const path = await asksFile(id)
  let text: string
  try { text = await readFile(path, 'utf8') } catch (e) { if (missing(e)) return []; throw e }
  try {
    return readAsks(JSON.parse(text))
  } catch {
    await rename(path, path + '.broken')
    return []
  }
})
export const saveAsks = (id: string, asks: Ask[]) => inTurn(id, async () => {
  if (asks.length) await atomicWrite(await asksFile(id), JSON.stringify(asks, null, 1))
  else await rm(await asksFile(id), { force: true })
})

const loadNotes = async (id: string) => readFile(await notesFile(id), 'utf8').catch((e) => { if (missing(e)) return ''; throw e })
export const readNotes = (id: string) => inTurn(id, () => loadNotes(id))
async function loadVersions(id: string): Promise<NoteVersion[]> {
  try {
    const list = JSON.parse(await readFile(await versionsFile(id), 'utf8'))
    return Array.isArray(list) ? list.filter((v) => typeof v?.text === 'string' && typeof v.at === 'string' && (v.by === 'me' || v.by === 'ai')) : []
  } catch { return [] }
}
/** 历史没记成不影响笔记本身保存。 */
async function remember(id: string, before: string, next: string, by: NoteVersion['by'], fresh?: boolean) {
  try {
    const list = nextVersions(await loadVersions(id), before, next, by, Date.now(), fresh)
    if (list) await atomicWrite(await versionsFile(id), JSON.stringify(list))
  } catch { log.warn('笔记的历史版本没有保存成功') }
}
/** 从旧到新；最后一版就是现在的内容。 */
export const noteVersions = (id: string) => inTurn(id, async () => {
  const [list, now] = [await loadVersions(id), await loadNotes(id)]
  const last = list.at(-1)
  if (!last) return now.trim() ? [{ at: new Date().toISOString(), by: 'me' as const, text: now }] : []
  return [...list.slice(0, -1), { ...last, text: now }]
})
/** fresh：恢复旧版本这类整篇替换，单独记一版 */
export const writeNotes = (id: string, text: string, fresh = false) => inTurn(id, async () => {
  await remember(id, await loadNotes(id), text, 'me', fresh)
  if (text.trim()) await atomicWrite(await notesFile(id), text)
  else await rm(await notesFile(id), { force: true })
})
/** 看文件开头认格式，不信扩展名和剪贴板说的类型 */
function imageKind(b: Buffer): string | null {
  const head = b.toString('latin1', 0, 12)
  return head.startsWith('\x89PNG') ? 'png' : head.startsWith('\xff\xd8\xff') ? 'jpg' : head.startsWith('GIF8') ? 'gif' : head.startsWith('RIFF') && head.endsWith('WEBP') ? 'webp' : head.startsWith('BM') ? 'bmp' : null
}
const MAX_IMAGE = 50 * 1024 * 1024
/** 贴进、拖进笔记的图：存成 assets/ 下的新文件，不覆盖已有的。返回稿子里写的路径。 */
export async function addNoteImage(id: string, data: Uint8Array): Promise<string> {
  const bytes = Buffer.from(data)
  const kind = imageKind(bytes)
  if (!kind) throw new Error('只支持 PNG、JPEG、WebP、GIF、BMP 图片')
  if (bytes.length > MAX_IMAGE) throw new Error('图片超过 50 MB')
  await mkdir(await docPath(id, 'assets'), { recursive: true })
  for (let n = 1; ; n++) {
    const file = `assets/note-${n}.${kind}`
    try { await writeFile(await docPath(id, file), bytes, { flag: 'wx' }); return file } catch (e) { if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e }
  }
}
/** AI 改笔记；改不成时抛出原因。返回改前改后的全文。 */
export const applyNote = (id: string, edit: NoteEdit) => inTurn(id, async () => {
  const before = await loadNotes(id)
  const r = editNote(before, edit)
  if ('error' in r) throw new Error(r.error)
  await remember(id, before, r.text, 'ai')
  await atomicWrite(await notesFile(id), r.text)
  return { before, after: r.text }
})
/** AI 排版：整份交给 change 改；没变就不写。 */
export const changeNote = (id: string, change: (text: string) => string) => inTurn(id, async () => {
  const before = await loadNotes(id)
  const after = change(before)
  if (after !== before) {
    await remember(id, before, after, 'ai')
    await atomicWrite(await notesFile(id), after)
  }
  return { before, after }
})
