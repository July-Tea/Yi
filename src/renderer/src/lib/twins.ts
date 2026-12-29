/** 批注同步到另一种语言，界面这边：对准了的给准确位置，没对准的先给那一句，同时在后台问。 */
import { useSyncExternalStore } from 'react'
import { twinKey, twinLocal, twinNear, type Span, type TwinJob } from '@shared/twin'

const LANES = 6
/** 连不上或关着：过这么久才再试，不一条条去碰 */
const REST = 60_000
const known = new Map<string, Span[]>()
const keys = new WeakMap<TwinJob, string>()
const keyOf = (j: TwinJob) => { let k = keys.get(j); if (!k) keys.set(j, k = twinKey(j)); return k }
let queue: { id: string; key: string; job: TwinJob }[] = []
const going = new Set<string>()
let rest = 0
let version = 0
let frame = 0
const listeners = new Set<() => void>()
const notify = () => { frame ||= requestAnimationFrame(() => { frame = 0; version++; listeners.forEach((l) => l()) }) }
export const useTwins = () => useSyncExternalStore((l) => (listeners.add(l), () => void listeners.delete(l)), () => version)

export function twinSpans(job: TwinJob): { spans: Span[]; exact: boolean } {
  const sure = twinLocal(job) ?? known.get(keyOf(job))
  return sure?.length ? { spans: sure, exact: true } : { spans: [twinNear(job)], exact: false }
}

function pump() {
  while (going.size < LANES && queue.length) {
    const { id, key, job } = queue.shift()!
    going.add(key)
    const { from, start, end, to } = job
    window.yi.marks.twin(id, { from, start, end, to }).then(
      (spans) => { if (spans) { known.set(key, spans); notify() } else known.set(key, []) },
      () => { queue = []; rest = Date.now() + REST } // 主进程记了日志；标记先停在句子上，不打扰
    ).finally(() => { going.delete(key); pump() })
  }
}
export function wantTwin(id: string, job: TwinJob) {
  const key = keyOf(job)
  if (Date.now() < rest || known.has(key) || going.has(key) || queue.some((q) => q.key === key) || twinLocal(job)) return
  queue.push({ id, key, job })
  pump()
}
/** 改了设置：没问成的可以重新问 */
export function forgetMisses() {
  rest = 0
  for (const [k, v] of known) if (!v.length) known.delete(k)
  notify()
}
