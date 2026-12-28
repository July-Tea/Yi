/** 划一处就地问的几句：跟着文档存，重开应用还在；删掉、留成评论、转到侧栏后才没有。 */
import { useEffect, useSyncExternalStore } from 'react'
import type { Ask, AskTurn, QuickRequest } from '@shared/types'
import { errorText, type Draft } from '@/lib/marks'

export type { Ask }
export type Anchor = Ask['anchor']

const NONE: Ask[] = []
const asks = new Map<string, Ask[]>()
const listeners = new Set<() => void>()
const show = (id: string, list: Ask[]) => { asks.set(id, list); listeners.forEach((l) => l()) }

/** 每篇只读一次；读到之前不写，免得把存着的盖掉 */
const loading = new Map<string, Promise<boolean>>()
function load(id: string): Promise<boolean> {
  let done = loading.get(id)
  if (!done) loading.set(id, (done = window.yi.marks.asks(id).then(
    (saved) => { const now = asks.get(id) ?? NONE; show(id, [...saved.filter((s) => !now.some((a) => a.key === s.key)), ...now]); return true },
    () => { loading.delete(id); return false }
  )))
  return done
}
const waiting = new Map<string, number>()
function save(id: string) {
  window.clearTimeout(waiting.get(id))
  waiting.delete(id)
  void load(id).then((ok) => { if (ok) return window.yi.marks.saveAsks(id, (asks.get(id) ?? NONE).filter((a) => a.turns.length)) }).catch(() => {}) // 文档删了之类
}
const put = (id: string, list: Ask[]) => {
  show(id, list)
  // 正在答：一秒存一次；其余马上存
  if (!list.some((a) => a.turns.at(-1)?.state === 'busy')) save(id)
  else if (!waiting.has(id)) waiting.set(id, window.setTimeout(() => save(id), 1000))
}
const patch = (id: string, key: string, fn: (a: Ask) => Ask) => put(id, (asks.get(id) ?? NONE).map((a) => (a.key === key ? fn(a) : a)))
export function useAsks(id: string): Ask[] {
  useEffect(() => void load(id), [id])
  return useSyncExternalStore((l) => (listeners.add(l), () => void listeners.delete(l)), () => asks.get(id) ?? NONE)
}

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
  put(id, [...(asks.get(id) ?? NONE), { key, anchor, turns: [] }])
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
  const last = (part: Partial<AskTurn>) => patch(id, key, (a) => ({ ...a, turns: a.turns.map((t, i) => (i === a.turns.length - 1 ? { ...t, ...part } : t)) }))
  // 没答成的那句换掉，不留两遍
  patch(id, key, (a) => ({ ...a, turns: [...a.turns.filter((t) => t.a.trim()), { q, prompt, a: '', state: 'busy' }] }))
  try {
    const { side: _, ...anchor } = now.anchor
    const a = await quick(id, { key, anchor, turns: before, message: q, ...draft }, (a) => last({ a }))
    last(a ? { a, state: 'done' } : { state: 'stopped' })
  } catch (e) { last({ state: 'failed', error: errorText(e) }) }
}
