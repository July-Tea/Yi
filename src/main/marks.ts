/** 批注（annotations.json）与笔记（yi-notes.md）的存取。内容只留在文档文件夹里，不进日志。 */
import { readFile, rename, rm } from 'node:fs/promises'
import { applyMark, readMarks, type Mark, type MarkOp } from '@shared/marks'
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
/** AI 改笔记；改不成时抛出原因。返回改前改后的全文。 */
export const applyNote = (id: string, edit: NoteEdit) => inTurn(id, async () => {
  const before = await loadNotes(id)
  const r = editNote(before, edit)
  if ('error' in r) throw new Error(r.error)
  await remember(id, before, r.text, 'ai')
  await atomicWrite(await notesFile(id), r.text)
  return { before, after: r.text }
})
