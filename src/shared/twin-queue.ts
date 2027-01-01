/**
 * 批注对位的排队与重试。界面那边只管说「眼下要哪几处」，这里决定什么时候发、发几条、还试不试。
 * 每一次发出去都可能计费，所以：同一处同时只发一次；没确认连得上时只发一条探路；
 * 每一处隔够时间才重问，一次运行内的总次数有上限。查缓存不花钱，单独走，不受这些限制。
 * 不落盘：批注本身存着，缓存里还没有的就是欠着的，下次打开那篇自然会再要。
 */
import { twinKey, twinLocal, type Span, type TwinJob } from './twin'

/** 连不上时隔多久再试；试完这几次就停，等网络恢复、重新打开文档、划新的高亮或改设置 */
export const RETRY_AFTER = [60_000, 180_000, 600_000]
/** 每一处最多问几次（一次加上几次重试）。超时的请求可能已经计费，所以只有改设置和重开应用才重新数 */
export const MAX_TRIES = RETRY_AFTER.length + 1

/** lanes：连得上时可以同时发几条。miss 缓存里没有；later 过会儿再试；stop 要用户处理（登录、额度）；skip 这一处怎么问都不行 */
export type TwinReply = { lanes: number } & (
  | { spans: Span[] | null; /** 这次真的问了模型，不是读的缓存 */ asked?: boolean }
  | { miss: true }
  | { fail: 'later' | 'stop' | 'skip' })

const ACCOUNT = /api.?key|unauthori|insufficient|quota|balance|billing|余额|欠费|model.{0,40}(not|exist|found)|invalid.{0,10}model/i
const SPENT = /insufficient|billing|余额|欠费/i
/** 没问成算哪一种。先认状态码：报错文字里碰巧带着数字、api key 字样的，不能当成账号问题 */
export function twinFailure(status: number | undefined, reason: string, retryable: boolean): 'later' | 'stop' | 'skip' {
  if (status === undefined) return retryable ? 'later' : 'stop'
  if (status === 429) return SPENT.test(reason) ? 'stop' : 'later'
  if (status === 408 || status === 409 || status >= 500) return 'later'
  if (status === 400 || status === 413 || status === 422) return ACCOUNT.test(reason) ? 'stop' : 'skip'
  return 'stop'
}

type Item = { id: string; key: string; job: TwinJob }

export class TwinQueue {
  readonly known = new Map<string, Span[]>()
  private scopes = new Map<string, { id: string; jobs: Map<string, TwinJob> }>()
  /** 查过缓存、确实没有的 */
  private missed = new Set<string>()
  private looking = new Set<string>()
  private going = new Set<string>()
  private skipped = new Set<string>()
  private seen = new Set<string>()
  /** 问过没成的：问了几次、第几个失败的（排到后面）、最早何时可再问 */
  private failed = new Map<string, { tries: number; turn: number; due: number }>()
  private turns = 0
  private lanes = 1
  /** 最近一次真的问到了：可以并发 */
  private healthy = false
  private round = 0
  private stopped = false
  /** 断网后的等待 */
  private timer?: ReturnType<typeof setTimeout>
  /** 单处还没到时间：到了再看 */
  private wake?: ReturnType<typeof setTimeout>

  constructor(
    private send: (id: string, job: Omit<TwinJob, 'row'>, cachedOnly: boolean) => Promise<TwinReply>,
    private changed: () => void,
    private log: (line: string) => void = () => {}
  ) {}

  /** 这篇的这一处来源眼下要哪几处；整份替换，删掉或改过的批注就不再问了 */
  want(id: string, scope: string, jobs: TwinJob[]) {
    let fresh = false
    const list = new Map<string, TwinJob>()
    for (const job of jobs) {
      if (twinLocal(job)) continue
      const key = twinKey(job)
      list.set(key, job)
      if (!this.seen.has(key)) { this.seen.add(key); fresh = true }
    }
    this.scopes.set(`${id}\n${scope}`, { id, jobs: list })
    // 停着或在等的时候划了新的：再来一轮
    if (fresh && (this.stopped || this.timer)) this.restart()
    this.pump()
  }
  /** 离开这篇的预览：欠着的先不问 */
  drop(id: string) {
    for (const [name, s] of this.scopes) if (s.id === id) this.scopes.delete(name)
  }
  /** 重新打开了文档、网络恢复：再来一轮。各处问过几次的账不抹 */
  resume() {
    this.restart()
    for (const f of this.failed.values()) f.due = 0
    this.pump()
  }
  /** 改了设置：从头算，之前跳过的、次数用完的都可以再问（已经缓存的结果不会重新问模型） */
  retryAll() {
    this.failed.clear()
    this.skipped.clear()
    this.missed.clear()
    for (const [k, v] of this.known) if (!v.length) this.known.delete(k)
    this.resume()
  }

  private restart() {
    clearTimeout(this.timer)
    this.timer = undefined
    this.round = 0
    this.stopped = false
    this.healthy = false
  }
  private *wanted(): Generator<Item> {
    for (const { id, jobs } of this.scopes.values()) for (const [key, job] of jobs) if (!this.known.has(key) && !this.skipped.has(key) && !this.going.has(key)) yield { id, key, job }
  }
  private ask({ id, job }: Item, cachedOnly: boolean): Promise<TwinReply> {
    const { from, start, end, to } = job
    return this.send(id, { from, start, end, to }, cachedOnly).catch((): TwinReply => ({ lanes: this.lanes, fail: 'later' }))
  }
  private pump() {
    // 缓存里有的马上拿来，断网、停下都不耽误
    for (const item of this.wanted()) {
      const { key } = item
      if (this.missed.has(key) || this.looking.has(key)) continue
      this.looking.add(key)
      void this.ask(item, true).then((reply) => {
        this.looking.delete(key)
        if ('spans' in reply) this.settle(key, reply.spans)
        else this.missed.add(key)
        this.pump()
      })
    }
    clearTimeout(this.wake)
    while (!this.stopped && !this.timer && this.going.size < (this.healthy ? this.lanes : 1)) {
      const now = Date.now()
      let best: Item | null = null
      let turn = Infinity
      let soonest = Infinity
      for (const item of this.wanted()) {
        if (!this.missed.has(item.key)) continue
        const f = this.failed.get(item.key)
        if (f && f.tries >= MAX_TRIES) continue
        if (f && f.due > now) { soonest = Math.min(soonest, f.due); continue }
        if ((f?.turn ?? 0) < turn) { best = item; turn = f?.turn ?? 0 }
      }
      if (!best) {
        if (soonest < Infinity) this.wake = setTimeout(() => this.pump(), soonest - now)
        return
      }
      const { key } = best
      this.going.add(key)
      void this.ask(best, false).then((reply) => { this.going.delete(key); this.take(key, reply); this.pump() })
    }
  }
  private settle(key: string, spans: Span[] | null) {
    this.failed.delete(key)
    if (spans) { this.known.set(key, spans); this.changed() } else this.skipped.add(key) // 设置里关了，或段落太长
  }
  private take(key: string, reply: TwinReply) {
    this.lanes = reply.lanes
    if ('miss' in reply) return
    if ('spans' in reply) {
      this.settle(key, reply.spans)
      if (reply.asked) { this.restart(); this.healthy = true }
      return
    }
    if (reply.fail === 'skip') { this.skipped.add(key); return }
    const was = this.failed.get(key)
    if (reply.fail === 'stop') {
      // 不算次数，但排到后面：万一只是这一处被拒，下一轮别总是它打头
      this.failed.set(key, { tries: was?.tries ?? 0, turn: ++this.turns, due: 0 })
      if (!this.stopped) this.log('批注对位：需要处理账号或设置，先不再问')
      this.stopped = true
      return
    }
    const tries = (was?.tries ?? 0) + 1
    this.failed.set(key, { tries, turn: ++this.turns, due: Date.now() + (RETRY_AFTER[tries - 1] ?? 0) })
    this.log(`批注对位：${key.slice(0, 8)} 第 ${tries}/${MAX_TRIES} 次没成${tries >= MAX_TRIES ? '，不再问这一处' : ''}`)
    // 同一次断网里几条一起失败，只算一次
    if (this.timer || this.stopped) return
    this.healthy = false
    const wait = RETRY_AFTER[this.round]
    if (wait === undefined) {
      this.stopped = true
      this.log(`批注对位：重试 ${RETRY_AFTER.length} 次都没成，先停下`)
      return
    }
    this.round++
    this.log(`批注对位：没连上，${wait / 60_000} 分钟后重试（第 ${this.round}/${RETRY_AFTER.length} 次）`)
    this.timer = setTimeout(() => { this.timer = undefined; this.pump() }, wait)
  }
}
