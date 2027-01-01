import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { TwinJob } from '../src/shared/twin'
import { MAX_TRIES, RETRY_AFTER, TwinQueue, twinFailure, type TwinReply } from '../src/shared/twin-queue'

const job = (n: number): TwinJob => ({ row: n, from: `sentence ${n} here`, start: 0, end: 8, to: `第 ${n} 句` })
const ok: TwinReply = { spans: [[0, 1]], asked: true, lanes: 2 }
const later: TwinReply = { fail: 'later', lanes: 2 }
const name = (from: string) => Number(/\d+/.exec(from)![0])

let sent: number[]
let cache: Set<number>
let answer: (n: number) => TwinReply
let queue: TwinQueue
const settle = () => vi.advanceTimersByTimeAsync(0)
const pass = async (round: number) => { await vi.advanceTimersByTimeAsync(RETRY_AFTER[round]) }

beforeEach(() => {
  vi.useFakeTimers()
  sent = []
  cache = new Set()
  answer = () => ok
  queue = new TwinQueue(async (_id, j, cachedOnly) => {
    const n = name(j.from)
    if (cachedOnly) return cache.has(n) ? { spans: [[0, 1]], lanes: 2 } : { miss: true, lanes: 2 }
    sent.push(n)
    return answer(n)
  }, () => {})
})
afterEach(() => vi.useRealTimers())

describe('批注对位的重试', () => {
  it('成功的每处只问一次，反复要也不再发', async () => {
    const jobs = [1, 2, 3, 4].map(job)
    queue.want('a', 'marks', jobs)
    queue.want('a', 'marks', jobs)
    queue.want('a', 'asked', jobs)
    await settle()
    expect(sent.sort()).toEqual([1, 2, 3, 4])
  })
  it('连不上：一次只发一条，重试三次就停，过多久也不再发', async () => {
    answer = () => later
    queue.want('a', 'marks', [1, 2, 3, 4, 5, 6].map(job))
    await settle()
    expect(sent).toHaveLength(1)
    for (const round of [0, 1, 2]) await pass(round)
    expect(sent).toHaveLength(1 + RETRY_AFTER.length)
    await vi.advanceTimersByTimeAsync(24 * 3600_000)
    queue.want('a', 'marks', [1, 2, 3, 4, 5, 6].map(job))
    await settle()
    expect(sent).toHaveLength(1 + RETRY_AFTER.length)
  })
  it('中途连上了：欠着的全部补上', async () => {
    answer = () => later
    queue.want('a', 'marks', [1, 2, 3].map(job))
    await settle()
    answer = () => ok
    await pass(0)
    expect(queue.known.size).toBe(3)
    expect(sent).toHaveLength(4)
  })
  it('停下以后：划新的、网络恢复或重开文档都能再来一轮', async () => {
    answer = () => later
    queue.want('a', 'marks', [job(1), job(2), job(3), job(4), job(5)])
    await settle()
    for (const round of [0, 1, 2]) await pass(round)
    const stopped = sent.length
    queue.want('a', 'marks', [1, 2, 3, 4, 5, 6].map(job))
    await settle()
    expect(sent.length).toBe(stopped + 1)
    expect(sent.at(-1)).toBe(5) // 没问过的先来
    answer = () => ok
    queue.resume()
    await settle()
    expect(queue.known.size).toBe(6)
  })
  it('删掉的批注、离开的文档，不再重试', async () => {
    answer = () => later
    queue.want('a', 'marks', [job(1), job(2)])
    await settle()
    queue.want('a', 'marks', [])
    await pass(0)
    expect(sent).toEqual([1])
    queue.want('b', 'marks', [job(3)])
    await settle()
    queue.drop('b')
    await pass(0)
    expect(sent).toEqual([1, 3])
  })
  it('单单一处总失败：别的照常，反复划新的、网络反复恢复，也只问它这么多次', async () => {
    answer = (n) => (n === 1 ? later : ok)
    queue.want('a', 'marks', [job(1), job(2)])
    await settle()
    for (let i = 3; i < 12; i++) {
      await vi.advanceTimersByTimeAsync(RETRY_AFTER[2])
      queue.resume()
      queue.want('a', 'marks', [job(1), job(i)])
      await settle()
    }
    expect(sent.filter((n) => n === 1)).toHaveLength(MAX_TRIES)
    expect(queue.known.size).toBe(10)
  })
  it('并发时部分失败：别的成功了，失败的也要等够时间才重发', async () => {
    const bad = new Set([3])
    answer = (n) => (bad.has(n) ? later : ok)
    queue.want('a', 'marks', [1, 2, 3, 4, 5, 6, 7, 8].map(job))
    await settle()
    expect(queue.known.size).toBe(7)
    expect(sent.filter((n) => n === 3)).toHaveLength(1)
    bad.clear()
    await pass(0)
    expect(queue.known.size).toBe(8)
    expect(sent).toHaveLength(9)
  })
  it('缓存里有的不受断网、停下的影响', async () => {
    cache = new Set([2, 3])
    answer = () => ({ fail: 'stop', lanes: 2 })
    queue.want('a', 'marks', [1, 2, 3].map(job))
    await settle()
    expect(queue.known.size).toBe(2)
    expect(sent).toEqual([1])
  })
  it('错误分类先认状态码', () => {
    expect(twinFailure(429, 'Rate limit reached for your API key', false)).toBe('later')
    expect(twinFailure(429, 'You exceeded your current quota, retry in 20s', false)).toBe('later')
    expect(twinFailure(429, 'insufficient_quota', false)).toBe('stop')
    expect(twinFailure(500, '500 upstream returned 403', false)).toBe('later')
    expect(twinFailure(undefined, 'Connection error.', true)).toBe('later')
    expect(twinFailure(401, 'unauthorized', false)).toBe('stop')
    expect(twinFailure(400, 'Invalid API key', false)).toBe('stop')
    expect(twinFailure(400, 'content was filtered', false)).toBe('skip')
  })
  it('要用户处理的错误：马上停，不重试', async () => {
    answer = () => ({ fail: 'stop', lanes: 2 })
    queue.want('a', 'marks', [1, 2, 3].map(job))
    await vi.advanceTimersByTimeAsync(3600_000)
    expect(sent).toHaveLength(1)
  })
  it('读缓存回来的不算连上了', async () => {
    cache = new Set([1])
    answer = () => later
    queue.want('a', 'marks', [1, 2, 3, 4].map(job))
    await settle()
    expect(sent).toEqual([2])
  })
})
