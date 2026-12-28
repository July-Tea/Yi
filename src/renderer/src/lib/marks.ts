/** 批注在界面这边的状态：按文档存一份，先改界面再落盘；AI 加的由主进程推过来。 */
import { useEffect, useSyncExternalStore } from 'react'
import { toast } from 'sonner'
import { applyMark, haystack, locateMark, type Haystack, type Mark, type MarkComment, type MarkOp } from '@shared/marks'

export const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e)).replace(/^Error invoking remote method '[^']+': (Error: )?/, '')

type Anchor = Pick<Mark, 'quote' | 'prefix' | 'suffix' | 'pos'>
let hay: Haystack | null = null
const hits = new WeakMap<Anchor, { hay: Haystack; hit: ReturnType<typeof locateMark> }>()
/** 批注在这篇正文里的位置。正文和批注都没变就用上次的结果：来回切换页签时不必整篇重找。 */
export function located(text: string, mark: Anchor) {
  if (hay?.raw !== text) hay = haystack(text)
  const known = hits.get(mark)
  if (known?.hay === hay) return known.hit
  const hit = locateMark(hay, mark)
  hits.set(mark, { hay, hit })
  return hit
}

const EMPTY: Mark[] = []
const lists = new Map<string, Mark[]>()
/** AI 正在哪条评论里回复，已经写了多少 */
const typing = new Map<string, string>()
const listeners = new Set<() => void>()
const notify = () => listeners.forEach((l) => l())
const subscribe = (l: () => void) => (listeners.add(l), () => void listeners.delete(l))

let wired = false
function wire() {
  if (wired) return
  wired = true
  window.yi.marks.onEvent((e) => {
    if (e.type === 'marks' && lists.has(e.id)) {
      lists.set(e.id, applyMark(lists.get(e.id)!, e.op))
      // 回复存好了，正在写的那份同时撤掉，免得同一段话出现两遍
      if (e.op.type === 'comment' && e.op.comment.by === 'ai') typing.delete(e.op.id)
    }
    else if (e.type === 'reply' && typing.has(e.mark)) typing.set(e.mark, e.delta ? typing.get(e.mark)! + e.delta : '')
    else return
    notify()
  })
}
const loading = new Set<string>()
/** 批注读回来时叫一声：笔记里指着批注的出处才知道原话 */
export const loaded = new Set<() => void>()
export const markOf = (id: string, mark: string) => lists.get(id)?.find((m) => m.id === mark)
export function loadMarks(id: string) { load(id) }
function load(id: string) {
  wire()
  if (lists.has(id) || loading.has(id)) return
  loading.add(id)
  void window.yi.marks.list(id).then((list) => { lists.set(id, list); notify(); loaded.forEach((l) => l()) }, () => toast.error('读不出这篇的批注')).finally(() => loading.delete(id))
}

export function useMarks(id: string): Mark[] {
  useEffect(() => load(id), [id])
  return useSyncExternalStore(subscribe, () => lists.get(id) ?? EMPTY)
}
/** 预览页上一次没找到原处的批注（稿子改动过大），按原文 / 译文分开记 */
const lost = new Map<string, Set<string>>()
const NONE = new Set<string>()
export function setLost(id: string, side: Mark['side'], ids: string[]) {
  const key = id + '|' + side
  const now = lost.get(key) ?? NONE
  if (now.size === ids.length && ids.every((i) => now.has(i))) return
  lost.set(key, new Set(ids))
  queueMicrotask(notify)
}
export const useLost = (id: string, side: Mark['side']) => useSyncExternalStore(subscribe, () => lost.get(id + '|' + side) ?? NONE)
export const useTyping = (mark: string) => useSyncExternalStore(subscribe, () => typing.get(mark))

const now = () => new Date().toISOString()
export function changeMark(id: string, op: MarkOp): Promise<void> {
  lists.set(id, applyMark(lists.get(id) ?? EMPTY, op))
  notify()
  return window.yi.marks.change(id, op).catch(() => { toast.error('批注没有保存成功'); lists.delete(id); load(id) })
}
export const newMark = (anchor: Pick<Mark, 'side' | 'quote' | 'prefix' | 'suffix' | 'pos'>, color?: Mark['color']): Mark => ({ ...anchor, id: crypto.randomUUID(), color, by: 'me', at: now(), comments: [] })
export const newComment = (text: string): MarkComment => ({ id: crypto.randomUUID(), by: 'me', text, at: now() })

/** 删掉一条；能反悔。 */
export function removeMark(id: string, mark: Mark) {
  void changeMark(id, { type: 'remove', id: mark.id })
  toast(mark.comments.length ? '已删除高亮和评论' : '已取消高亮', { id: 'mark-removed', duration: 5000, action: { label: '撤销', onClick: () => void changeMark(id, { type: 'add', mark }) } })
}

/** 只去掉颜色：有评论的留着评论。 */
export function clearColor(id: string, mark: Mark) {
  if (!mark.comments.length) return removeMark(id, mark)
  void changeMark(id, { type: 'patch', id: mark.id, patch: { color: undefined } })
  toast('已取消高亮，评论还在', { id: 'mark-removed', duration: 5000, action: { label: '撤销', onClick: () => void changeMark(id, { type: 'patch', id: mark.id, patch: { color: mark.color } }) } })
}

/** 看着哪份稿子回复：批注划在译文上，就连译文一起给 */
export interface Draft { text: string; translated?: string }
export async function askReply(id: string, mark: string, { text, translated }: Draft) {
  if (typing.has(mark)) return
  typing.set(mark, '')
  notify()
  try { await window.yi.marks.ask(id, mark, text, translated) } catch (e) { toast.error('AI 没有回复成功', { description: errorText(e) }) }
  typing.delete(mark)
  notify()
}

const COLOR_KEY = 'yi.mark.color'
export const lastColor = () => (localStorage.getItem(COLOR_KEY) as Mark['color']) || 'yellow'
export const rememberColor = (c: NonNullable<Mark['color']>) => localStorage.setItem(COLOR_KEY, c)

export const timeText = (iso: string) => {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  const minutes = (Date.now() - d.getTime()) / 60000
  if (minutes < 1) return '刚刚'
  if (minutes < 60) return `${Math.floor(minutes)} 分钟前`
  const time = `${d.getHours()}:${String(d.getMinutes()).padStart(2, '0')}`
  if (d.toDateString() === new Date().toDateString()) return time
  return `${d.getFullYear() === new Date().getFullYear() ? '' : d.getFullYear() + ' 年 '}${d.getMonth() + 1} 月 ${d.getDate()} 日`
}

/** 从别处点过来的那条批注：批注页把它展开 */
let focused: { id: string; n: number } | null = null
const watchers = new Set<() => void>()
export function focusMark(id: string) {
  focused = { id, n: (focused?.n ?? 0) + 1 }
  watchers.forEach((l) => l())
}
export const useFocusedMark = () => useSyncExternalStore((l) => (watchers.add(l), () => void watchers.delete(l)), () => focused)
