/** 划一处就地问的几句：只在内存里，换页签、换文档都还在，关窗口就没了；要留就记进笔记、留成评论。 */
import { useSyncExternalStore } from 'react'
import type { Mark } from '@shared/marks'
import type { QuickRequest } from '@shared/types'
import { errorText, type Draft } from '@/lib/marks'

export type Anchor = Pick<Mark, 'side' | 'quote' | 'prefix' | 'suffix' | 'pos'>
export interface Turn { q: string; /** 用提示词问的：它的名字 */ prompt?: string; a: string; state: 'busy' | 'done' | 'stopped' | 'failed'; error?: string }
export interface Ask { key: string; anchor: Anchor; turns: Turn[] }

/** 每篇只留最近几处，免得页边攒满图标 */
const KEEP = 5
const NONE: Ask[] = []
const asks = new Map<string, Ask[]>()
const listeners = new Set<() => void>()
const put = (id: string, list: Ask[]) => { asks.set(id, list); listeners.forEach((l) => l()) }
const patch = (id: string, key: string, fn: (a: Ask) => Ask) => put(id, (asks.get(id) ?? NONE).map((a) => (a.key === key ? fn(a) : a)))
export const useAsks = (id: string) => useSyncExternalStore((l) => (listeners.add(l), () => void listeners.delete(l)), () => asks.get(id) ?? NONE)

/** 正在写的：key → 收到一截怎么办，空的一截是清掉重来 */
const hearing = new Map<string, (delta: string) => void>()
let wired = false
/** 发一次；onText 给的是到目前为止的全文。停下了返回空的 */
export async function quick(id: string, req: QuickRequest, onText: (text: string) => void): Promise<string> {
  if (!wired) { wired = true; window.yi.marks.onEvent((e) => { if (e.type === 'reply') hearing.get(e.mark)?.(e.delta) }) }
  let text = ''
  hearing.set(req.key, (delta) => { text = delta ? text + delta : ''; onText(text) })
  try { return await window.yi.marks.quick(id, req) } finally { hearing.delete(req.key) }
}
export const stopQuick = (id: string, key: string) => void window.yi.marks.stop(id, key)

export function startAsk(id: string, anchor: Anchor): string {
  const key = 'quick-' + crypto.randomUUID()
  const old = asks.get(id) ?? NONE
  const idle = old.filter((a) => a.turns.at(-1)?.state !== 'busy')
  const drop = new Set(idle.slice(0, Math.max(0, old.length - KEEP + 1)))
  put(id, [...old.filter((a) => !drop.has(a)), { key, anchor, turns: [] }])
  return key
}
export const dropAsk = (id: string, key: string) => { const old = asks.get(id) ?? NONE; if (old.some((a) => a.key === key)) put(id, old.filter((a) => a.key !== key)) }
/** 没问就关掉的不留 */
export const dropEmpty = (id: string) => { const old = asks.get(id) ?? NONE; if (old.some((a) => !a.turns.length)) put(id, old.filter((a) => a.turns.length)) }

/** 答出来的那几句 */
export const answered = (a: Ask) => a.turns.filter((t) => t.a.trim() && t.state !== 'busy')

export async function ask(id: string, key: string, q: string, draft: Draft, prompt?: string) {
  const now = (asks.get(id) ?? NONE).find((a) => a.key === key)
  if (!now || now.turns.at(-1)?.state === 'busy') return
  const before = answered(now).map(({ q, a }) => ({ q, a }))
  const last = (part: Partial<Turn>) => patch(id, key, (a) => ({ ...a, turns: a.turns.map((t, i) => (i === a.turns.length - 1 ? { ...t, ...part } : t)) }))
  // 没答成的那句换掉，不留两遍
  patch(id, key, (a) => ({ ...a, turns: [...a.turns.filter((t) => t.a.trim()), { q, prompt, a: '', state: 'busy' }] }))
  try {
    const { side: _, ...anchor } = now.anchor
    const a = await quick(id, { key, anchor, turns: before, message: q, ...draft }, (a) => last({ a }))
    last(a ? { a, state: 'done' } : { state: 'stopped' })
  } catch (e) { last({ state: 'failed', error: errorText(e) }) }
}
