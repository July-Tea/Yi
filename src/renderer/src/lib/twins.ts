/** 批注同步到另一种语言，界面这边：对准了的给准确位置，没对准的先给那一句，同时在后台问。排队与重试在 shared/twin-queue.ts。 */
import { useSyncExternalStore } from 'react'
import { twinKey, twinLocal, twinNear, type Span, type TwinJob } from '@shared/twin'
import { TwinQueue } from '@shared/twin-queue'

const keys = new WeakMap<TwinJob, string>()
const keyOf = (j: TwinJob) => { let k = keys.get(j); if (!k) keys.set(j, k = twinKey(j)); return k }
let version = 0
let frame = 0
const listeners = new Set<() => void>()
const notify = () => { frame ||= requestAnimationFrame(() => { frame = 0; version++; listeners.forEach((l) => l()) }) }
export const useTwins = () => useSyncExternalStore((l) => (listeners.add(l), () => void listeners.delete(l)), () => version)

// 用 warn：打包后的应用只把警告以上记进日志
const queue = new TwinQueue((id, job, cachedOnly) => window.yi.marks.twin(id, job, cachedOnly), notify, (line) => console.warn(line))
window.addEventListener('online', () => queue.resume())

export function twinSpans(job: TwinJob): { spans: Span[]; exact: boolean } {
  const sure = twinLocal(job) ?? queue.known.get(keyOf(job))
  return sure?.length ? { spans: sure, exact: true } : { spans: [twinNear(job)], exact: false }
}
export const wantTwins = (id: string, scope: string, jobs: TwinJob[]) => queue.want(id, scope, jobs)
export const dropTwins = (id: string) => queue.drop(id)
/** 打开了一篇文档：停下的重试再来一轮 */
export const reopenTwins = () => queue.resume()
/** 改了设置：没问成的可以重新问 */
export function forgetMisses() {
  queue.retryAll()
  notify()
}
