import { describe, expect, it } from 'vitest'
import { Pipeline, type Job, type Limits, type Stage } from '../src/main/pipeline'

/** 等一下，让已就绪的 Promise 回调都跑完。 */
const tick = () => new Promise<void>((r) => setTimeout(r, 0))

/** 可手动放行的假「一段活」：run 被调用后一直挂着，直到 finish / fail 被调用。 */
function harness(limits: Partial<Limits> = {}, extra: { limitsFn?: () => Promise<Limits> | Limits } = {}) {
  const lim: Limits = { extract: 1, clean: 1, review: 1, ...limits }
  const started: string[] = [] // `${stage}:${id}`，按开始顺序
  const waits: string[] = []
  const cancelled: string[] = []
  const errors: unknown[] = []
  const gates = new Map<string, (ok: boolean | Error) => void>()
  const signals = new Map<string, AbortSignal>()
  const pipeline = new Pipeline<{ n: number }>({
    limits: extra.limitsFn ?? (() => lim),
    run: (stage: Stage, job: Job<{ n: number }>) => {
      started.push(`${stage}:${job.id}`)
      signals.set(`${stage}:${job.id}`, job.controller.signal)
      return new Promise<boolean>((resolve, reject) => {
        gates.set(`${stage}:${job.id}`, (v) => (v instanceof Error ? reject(v) : resolve(v)))
      })
    },
    onWait: (job) => void waits.push(`${job.stage}:${job.id}`),
    onCancelWaiting: (job) => void cancelled.push(`${job.stage}:${job.id}`),
    onError: (_job, e) => void errors.push(e)
  })
  const finish = async (key: string, ok: boolean | Error = true) => {
    const gate = gates.get(key)
    if (!gate) throw new Error('这一段还没开始：' + key + '；已开始：' + started.join(','))
    gates.delete(key)
    gate(ok)
    await tick()
  }
  const add = (id: string, stage?: Stage) => pipeline.add(id, { n: 0 }, stage)
  return { pipeline, lim, started, waits, cancelled, errors, finish, add, signals }
}

describe('流水线：一段做完立刻让位', () => {
  it('第一篇提取完，第二篇马上开始提取，不必等第一篇整理、复核完', async () => {
    const h = harness()
    h.add('A')
    h.add('B')
    await h.pipeline.kick()
    expect(h.started).toEqual(['extract:A'])
    await h.finish('extract:A')
    // A 去整理，B 同时开始提取
    expect(h.started).toEqual(['extract:A', 'clean:A', 'extract:B'])
  })

  it('整理完让出整理名额，下一篇接上；复核同理', async () => {
    const h = harness({ extract: 3 })
    for (const id of ['A', 'B', 'C']) h.add(id)
    await h.pipeline.kick()
    expect(h.started).toEqual(['extract:A', 'extract:B', 'extract:C'])
    await h.finish('extract:A')
    expect(h.started).toContain('clean:A')
    await h.finish('extract:B')
    expect(h.started).not.toContain('clean:B') // 整理名额只有 1，B 要等
    await h.finish('clean:A')
    // A 进入复核；整理名额空出来，B 立刻接上整理，不等 A 复核完
    expect(h.started.slice(-2)).toEqual(['review:A', 'clean:B'])
    await h.finish('clean:B')
    expect(h.waits).toContain('review:B') // 复核名额被 A 占着，B 排队
    await h.finish('review:A')
    expect(h.started).toContain('review:B')
  })

  it('每段的名额各算各的：整理满了不挡提取，复核满了不挡整理', async () => {
    const h = harness({ extract: 2, clean: 2, review: 1 })
    for (const id of ['A', 'B', 'C', 'D']) h.add(id)
    await h.pipeline.kick()
    await h.finish('extract:A')
    await h.finish('extract:B')
    expect(h.started).toEqual(expect.arrayContaining(['clean:A', 'clean:B']))
    await h.finish('clean:A') // A 进复核（占满复核的 1 个名额）
    await h.finish('clean:B') // B 去复核排队
    // 整理名额都空了，提取名额也在流转，C、D 都应已经开始
    expect(h.started).toEqual(expect.arrayContaining(['extract:C', 'extract:D']))
    expect(h.started.filter((s) => s.startsWith('review:'))).toEqual(['review:A'])
  })

  it('各段同时在跑的数量不超过名额', async () => {
    const h = harness({ extract: 2, clean: 2, review: 2 })
    const ids = Array.from({ length: 8 }, (_, i) => 'D' + i)
    ids.forEach((id) => h.add(id))
    await h.pipeline.kick()
    const peak = { extract: 0, clean: 0, review: 0 }
    const sample = () => {
      for (const stage of ['extract', 'clean', 'review'] as const) {
        peak[stage] = Math.max(peak[stage], h.pipeline.snapshot().filter((j) => j.stage === stage && j.state === 'running').length)
      }
    }
    for (let round = 0; round < 200 && h.pipeline.size; round++) {
      sample()
      const running = h.pipeline.snapshot().filter((j) => j.state === 'running')
      if (!running.length) break
      const j = running[0]
      await h.finish(`${j.stage}:${j.id}`)
    }
    expect(h.pipeline.size).toBe(0)
    expect(peak.extract).toBeLessThanOrEqual(2)
    expect(peak.clean).toBeLessThanOrEqual(2)
    expect(peak.review).toBeLessThanOrEqual(2)
    expect(peak.extract).toBe(2)
  })
})

describe('流水线：次序与背压', () => {
  it('同一段内按进入流水线的先后', async () => {
    const h = harness({ extract: 3, clean: 1, review: 3 })
    for (const id of ['A', 'B', 'C']) h.add(id)
    await h.pipeline.kick()
    // 故意倒着完成提取
    await h.finish('extract:C')
    await h.finish('extract:B')
    await h.finish('extract:A')
    await h.pipeline.kick()
    const cleans = h.started.filter((s) => s.startsWith('clean:'))
    // C 先到、先占了整理名额；A、B 排队，空出来后按 A、B 的顺序
    expect(cleans).toEqual(['clean:C'])
    await h.finish('clean:C')
    await h.finish('clean:A')
    expect(h.started.filter((s) => s.startsWith('clean:'))).toEqual(['clean:C', 'clean:A', 'clean:B'])
  })

  it('背压：下一段排队的已经够多时，这一段不再开新活', async () => {
    // 整理名额 1 且被占着；提取名额 5。提取完的文档在整理前排队，排满 1 个后不再提取新的。
    const h = harness({ extract: 5, clean: 1 })
    for (const id of ['A', 'B', 'C', 'D']) h.add(id)
    await h.pipeline.kick()
    // 一开始 extract 并不受限（整理那边没人排队），A–D 全开
    expect(h.started.filter((s) => s.startsWith('extract:')).length).toBe(4)
    const h2 = harness({ extract: 1, clean: 1 })
    for (const id of ['A', 'B', 'C']) h2.add(id)
    await h2.pipeline.kick()
    await h2.finish('extract:A') // A 开始整理
    await h2.finish('extract:B') // B 排在整理前（等 A）
    // 整理前已有 1 篇在排队（= 整理名额数），不再提取 C
    expect(h2.started).not.toContain('extract:C')
    await h2.finish('clean:A') // 整理名额空出：B 开始整理，排队的清零，C 才开始提取
    expect(h2.started).toEqual(expect.arrayContaining(['clean:B', 'extract:C']))
  })

  it('只重新复核的文档直接进复核段，不占提取和整理的名额', async () => {
    const h = harness()
    h.add('A') // 占着提取
    h.add('R', 'review')
    await h.pipeline.kick()
    expect(h.started).toEqual(expect.arrayContaining(['extract:A', 'review:R']))
    await h.finish('review:R')
    expect(h.pipeline.has('R')).toBe(false)
    expect(h.waits).not.toContain('clean:R')
  })
})

describe('流水线：失败与取消', () => {
  it('一篇失败（返回 false）后释放名额，其他篇继续', async () => {
    const h = harness()
    h.add('A')
    h.add('B')
    await h.pipeline.kick()
    await h.finish('extract:A', false)
    expect(h.pipeline.has('A')).toBe(false)
    expect(h.started).toContain('extract:B')
    expect(h.waits).toEqual([])
  })

  it('run 抛出意外错误：按失败处理、记录错误、不卡住别的文档', async () => {
    const h = harness()
    h.add('A')
    h.add('B')
    await h.pipeline.kick()
    await h.finish('extract:A', new Error('boom'))
    expect(h.errors).toHaveLength(1)
    expect(h.pipeline.has('A')).toBe(false)
    expect(h.started).toContain('extract:B')
  })

  it('取消排队中的文档：立刻移除并通知善后，不会再开始', async () => {
    const h = harness()
    h.add('A')
    h.add('B')
    await h.pipeline.kick()
    expect(await h.pipeline.cancel('B')).toBe(true)
    expect(h.cancelled).toEqual(['extract:B'])
    expect(h.pipeline.has('B')).toBe(false)
    await h.finish('extract:A')
    expect(h.started.some((s) => s.endsWith(':B'))).toBe(false)
  })

  it('取消两段之间等待的文档：记为被取消，并释放对下一段的占位', async () => {
    const h = harness({ extract: 2, clean: 1 })
    h.add('A')
    h.add('B')
    await h.pipeline.kick()
    await h.finish('extract:A') // A 在整理
    await h.finish('extract:B') // B 在整理前排队
    expect(h.waits).toEqual(['clean:A', 'clean:B'])
    expect(await h.pipeline.cancel('B')).toBe(true)
    expect(h.cancelled).toEqual(['clean:B'])
    await h.finish('clean:A')
    expect(h.started.some((s) => s === 'clean:B')).toBe(false)
  })

  it('取消正在跑的文档：发出中止信号，由那一段自己收尾后释放名额', async () => {
    const h = harness()
    h.add('A')
    h.add('B')
    await h.pipeline.kick()
    await h.pipeline.cancel('A')
    expect(h.signals.get('extract:A')!.aborted).toBe(true)
    expect(h.pipeline.has('A')).toBe(true) // 还没收尾，名额未释放
    expect(h.started).not.toContain('extract:B')
    await h.finish('extract:A', false) // 收尾
    expect(h.pipeline.has('A')).toBe(false)
    expect(h.started).toContain('extract:B')
  })

  it('一段刚做完、尚未交接时被取消：不再进入下一段', async () => {
    const h = harness()
    h.add('A')
    await h.pipeline.kick()
    const gate = h.finish('extract:A', true) // 先放行（异步交接尚未发生）
    await h.pipeline.cancel('A') // 同一时刻到来的取消
    await gate
    expect(h.started).toEqual(['extract:A'])
    expect(h.cancelled).toEqual(['extract:A']) // 仍记在原来那一段上
    expect(h.pipeline.has('A')).toBe(false)
  })

  it('取消不存在的文档：返回 false', async () => {
    const h = harness()
    expect(await h.pipeline.cancel('nope')).toBe(false)
  })

  it('全部取消：排队的移除，在跑的中止', async () => {
    const h = harness()
    for (const id of ['A', 'B', 'C']) h.add(id)
    await h.pipeline.kick()
    await h.pipeline.cancelAll()
    expect(h.cancelled.sort()).toEqual(['extract:B', 'extract:C'])
    expect(h.signals.get('extract:A')!.aborted).toBe(true)
    await h.finish('extract:A', false)
    expect(h.pipeline.size).toBe(0)
  })
})

describe('流水线：设置与并发调用', () => {
  it('名额调大后，下一次调度就用上', async () => {
    const h = harness({ extract: 1 })
    for (const id of ['A', 'B', 'C']) h.add(id)
    await h.pipeline.kick()
    expect(h.started).toEqual(['extract:A'])
    h.lim.extract = 3
    await h.pipeline.kick()
    expect(h.started).toEqual(['extract:A', 'extract:B', 'extract:C'])
  })

  it('读取名额失败时用默认值，流水线照常运转', async () => {
    const h = harness({}, { limitsFn: () => Promise.reject(new Error('读设置失败')) })
    for (const id of ['A', 'B', 'C']) h.add(id)
    await h.pipeline.kick()
    expect(h.started).toEqual(['extract:A', 'extract:B']) // 默认每段 2 个
  })

  it('读名额的过程中又有活完成：不会漏掉这次调度（不卡死）', async () => {
    let release!: () => void
    let slow = false
    const lim: Limits = { extract: 1, clean: 1, review: 1 }
    const h = harness({}, {
      limitsFn: () => (slow ? new Promise<Limits>((r) => (release = () => r(lim))) : lim)
    })
    h.add('A')
    h.add('B')
    await h.pipeline.kick()
    expect(h.started).toEqual(['extract:A'])
    slow = true
    const kicking = h.pipeline.kick() // 卡在读名额上
    await tick()
    // 此时 A 做完（其内部也会 kick），应被合并进正在进行的这轮，而不是丢掉
    await h.finish('extract:A', false)
    slow = false
    release()
    await kicking
    await tick()
    expect(h.started).toContain('extract:B')
  })

  it('反复 kick 不会重复开始同一篇', async () => {
    const h = harness({ extract: 3 })
    h.add('A')
    await Promise.all([h.pipeline.kick(), h.pipeline.kick(), h.pipeline.kick()])
    await h.pipeline.kick()
    expect(h.started).toEqual(['extract:A'])
  })

  it('进入每段时回报排队等了多久', async () => {
    let t = 1000
    const waited: Record<string, number> = {}
    const gates = new Map<string, () => void>()
    const p = new Pipeline({
      limits: () => ({ extract: 1, clean: 1, review: 1 }),
      now: () => t,
      run: (stage, job) => new Promise<boolean>((r) => gates.set(`${stage}:${job.id}`, () => r(true))),
      onStart: (job, ms) => void (waited[`${job.stage}:${job.id}`] = ms)
    })
    p.add('A', null)
    p.add('B', null)
    await p.kick()
    t = 1500
    gates.get('extract:A')!()
    await tick()
    expect(waited['extract:A']).toBe(0)
    expect(waited['extract:B']).toBe(500)
  })

  it('一篇完整走完三段后从流水线中移除', async () => {
    const h = harness()
    h.add('A')
    await h.pipeline.kick()
    for (const stage of ['extract', 'clean', 'review']) await h.finish(`${stage}:A`)
    expect(h.pipeline.size).toBe(0)
    expect(h.started).toEqual(['extract:A', 'clean:A', 'review:A'])
    expect(h.waits).toEqual(['clean:A', 'review:A'])
  })
})
