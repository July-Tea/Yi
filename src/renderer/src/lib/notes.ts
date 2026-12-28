/** 笔记在界面这边的状态：打字停下就存；AI 写的从主进程推过来，撞上没存完的改动时在本地再改一遍。 */
import { useEffect, useSyncExternalStore } from 'react'
import { toast } from 'sonner'
import { citesToText } from '@shared/cite'
import { matcher, type LibraryQuery } from '@shared/library-search'
import { noteBlocks } from '@shared/note-blocks'
import { editNote, findPatch, flipPatch, insertBlock, insertUnder, type NoteDraft, type NotePatch } from '@shared/notes'
import type { Wrote } from '@shared/types'
import { notesOpen, openNotes } from '@/lib/note-page'
import { chatShown } from '@/lib/panel'

const SAVE_MS = 400
export interface Note {
  text: string
  dirty: boolean
  timer: number
  /** AI 这一轮动笔之前的内容；还没被用户接着改、也没点过「留下」时才有 */
  base?: string
  /** AI 写过几次：编辑器据此给新写的部分上色 */
  ai: number
  /** AI 正在写、还没写完的 */
  draft?: NoteDraft
  /** 刚从别处放进来、从别处点过来的一段：编辑器滚到这里；给了 to 就让这一段亮一下 */
  reveal?: { at: number; to?: number; n: number; when: number }
}
const notes = new Map<string, Note>()
/** 光标停在笔记的哪个字；没点进来过就没有，放进来的内容接在末尾 */
const cursors = new Map<string, number>()
const loading = new Map<string, Promise<void>>()
const listeners = new Set<() => void>()
const notify = () => listeners.forEach((l) => l())
const subscribe = (l: () => void) => (listeners.add(l), () => void listeners.delete(l))
const patch = (id: string, part: Partial<Note>) => { const n = notes.get(id); if (n) { notes.set(id, { ...n, ...part }); notify() } }

export const hasCursor = (id: string) => cursors.has(id)
export const rememberCursor = (id: string, at: number) => void cursors.set(id, at)

export function flushNotes(id: string) {
  const n = notes.get(id)
  if (!n?.dirty) return
  window.clearTimeout(n.timer)
  notes.set(id, { ...n, dirty: false })
  void save(id, n.text)
}
const save = (id: string, text: string, fresh = false) => window.yi.notes.write(id, text, fresh).catch(() => {
  const now = notes.get(id)
  if (now) notes.set(id, { ...now, dirty: true }) // 留着，下次改动或离开时再存
  toast.error('笔记没有保存成功', { id: 'note-save' })
})
export function setNotes(id: string, text: string) {
  const old = notes.get(id)
  if (old?.text === text) return
  window.clearTimeout(old?.timer)
  // 用户接着改了：AI 写的就算收下了
  notes.set(id, { ...old, ai: old?.ai ?? 0, base: undefined, text, dirty: true, timer: window.setTimeout(() => flushNotes(id), SAVE_MS) })
  notify()
}
/** 整篇换成旧的一版；现在的内容会留在历史里。 */
export async function restoreNotes(id: string, text: string) {
  flushNotes(id)
  const old = notes.get(id)
  if (!old || old.text === text) return
  notes.set(id, { ...old, base: undefined, text, dirty: false })
  notify()
  await save(id, text, true)
}
export const keepAi = (id: string) => { if (notes.get(id)?.base !== undefined) patch(id, { base: undefined }) }
export const undoAi = (id: string) => { const n = notes.get(id); if (n?.base !== undefined) setNotes(id, n.base) }

let wired = false
function wire() {
  if (wired) return
  wired = true
  window.addEventListener('pagehide', () => notes.forEach((_, id) => flushNotes(id)))
  window.addEventListener('blur', () => notes.forEach((_, id) => flushNotes(id)))
  window.yi.marks.onEvent((e) => {
    if (e.type === 'note-draft') return patch(e.id, { draft: e.draft ?? undefined })
    if (e.type !== 'notes') return
    const now = notes.get(e.id)
    if (now) {
      window.clearTimeout(now.timer)
      const mine = now.text === e.before ? { text: e.after } : editNote(now.text, e.edit)
      // 要换的那段刚被用户改掉了：以用户的为准，不覆盖
      if ('error' in mine) { notes.set(e.id, { ...now, dirty: true, draft: undefined }); flushNotes(e.id); notify(); return }
      const dirty = mine.text !== e.after
      notes.set(e.id, { ...now, text: mine.text, dirty, timer: 0, base: now.base ?? now.text, ai: now.ai + 1, draft: undefined })
      if (dirty) flushNotes(e.id)
      notify()
    }
    // 笔记开着看得到，那份对话开着有回执，都不再弹
    if (!notesOpen() && !chatShown(e.id, e.mode)) toast(`AI ${wroteTitle(e.wrote)}`, { id: 'note-ai', duration: 6000, action: { label: '打开', onClick: () => void showWrote(e.id, e.wrote.patch) } })
  })
}
export function loadNotes(id: string): Promise<void> {
  wire()
  if (notes.has(id)) return Promise.resolve()
  let job = loading.get(id)
  if (!job) {
    job = window.yi.notes.read(id).then((text) => { if (!notes.has(id)) notes.set(id, { text, dirty: false, timer: 0, ai: 0 }); notify() }).finally(() => loading.delete(id))
    loading.set(id, job)
    job.catch(() => toast.error('读不出这篇的笔记', { id: 'note-load' }))
  }
  return job
}
export function useNote(id: string): Note | null {
  useEffect(() => { void loadNotes(id).catch(() => {}); return () => flushNotes(id) }, [id])
  return useSyncExternalStore(subscribe, () => notes.get(id) ?? null)
}
const reveal = (id: string, at: number, to?: number) => patch(id, { reveal: { at, to, n: (notes.get(id)?.reveal?.n ?? 0) + 1, when: Date.now() } })

/** AI 写的一处叫什么：对话里的回执和弹出的提示用同一句 */
export const wroteTitle = (w: Wrote) => (w.layout ? '调整了笔记的排版' : !w.text.trim() ? `${w.under ? `从笔记「${w.under}」` : '从笔记'}删去一段` : w.under ? `写进笔记「${w.under}」` : '写进笔记')
/** 打开笔记，停在 AI 写的那一处 */
export async function showWrote(id: string, change?: NotePatch) {
  openNotes()
  try { await loadNotes(id) } catch { return }
  const text = notes.get(id)!.text
  const spot = change && findPatch(text, change)
  if (!spot) { if (change) toast.info('笔记里这一段后来改过了', { id: 'note-moved' }); return }
  const said = text.slice(spot.from, spot.to)
  const from = spot.from + /^\s*/.exec(said)![0].length
  reveal(id, Math.min(from, spot.to), Math.max(from, spot.from + said.trimEnd().length))
}
/** 撤销 AI 写的一处或几处；undone 时是恢复。那几个字又被改过就不动，返回 false */
export async function flipWrote(id: string, changes: NotePatch[], undone: boolean): Promise<boolean> {
  try { await loadNotes(id) } catch { return false }
  let text: string | null = notes.get(id)!.text
  for (const c of undone ? changes : [...changes].reverse()) if (text !== null) text = flipPatch(text, c, undone)
  if (text === null) { toast.info(undone ? '笔记里那一处后来改过了，放不回去' : '笔记里这一段后来改过了，可以在「历史版本」里找回原来的', { id: 'note-moved' }); return false }
  await restoreNotes(id, text)
  return true
}

/** 从全局查找点过来：滚到笔记的第几段 */
export async function revealInNotes(id: string, row: number, query: LibraryQuery) {
  try { await loadNotes(id) } catch { return }
  const text = notes.get(id)!.text
  const spans = noteBlocks(text)
  const found = matcher(query)
  const ok = (i: number) => !!spans[i] && found(text.slice(spans[i].from, spans[i].to)).length > 0
  // 笔记在查过之后又改过：找离原来最近的那一处
  const near = spans.map((_, i) => i).filter(ok).sort((a, b) => Math.abs(a - row) - Math.abs(b - row))[0]
  if (near === undefined) toast.info('笔记里这一处已经改动过', { id: 'note-moved' })
  else reveal(id, spans[near].from, spans[near].to)
}

/** 放在哪：光标所在那一段后面（没有光标就是末尾）、笔记末尾，或某个标题下面 */
export type NotePlace = 'cursor' | 'end' | { under: string; nth: number }
export async function putInNotes(id: string, text: string, place: NotePlace = 'cursor'): Promise<boolean> {
  try { await loadNotes(id) } catch { return false }
  if (!text.trim()) return false
  const now = notes.get(id)!.text
  const r = typeof place === 'object' ? insertUnder(now, text, place.under, place.nth) : insertBlock(now, text, place === 'cursor' ? cursors.get(id) : undefined)
  setNotes(id, r.text)
  if (cursors.has(id)) cursors.set(id, r.end)
  reveal(id, r.end)
  return true
}
export const placeOf = (sections: { title: string }[], i: number): NotePlace => (sections[i] ? { under: sections[i].title, nth: sections.slice(0, i).filter((s) => s.title === sections[i].title).length } : 'end')
/** 给别的软件看的版本：只在 Yi 里有用的链接去掉。 */
export const cleanNotes = (md: string) => citesToText(md).replace(/ ?\[原文\]\(#mark-[^)]*\)/g, '').replace(/\[([^\]]*)\]\(#(?:quote|page-\d+|mark-[^)]*)\)/g, '$1')
