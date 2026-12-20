/**
 * 转换流水线的调度器：把一篇文档的处理拆成「提取 → 整理 → 复核」三段，每段有自己的名额。
 * 一篇文档做完某一段就立刻让出那一段的名额，下一篇马上接上；它自己带着成果去下一段排队。
 *
 * 规则：
 * - 每段同时最多 limits[段] 篇在跑。
 * - 同一段内按文档进入流水线的先后顺序，所以先导入的先完成。
 * - 背压：下一段排队的文档已经够多（≥ 下一段的名额数）时，这一段不再开新活，免得提前消耗额度。
 * - 取消：排队中的立刻移除；正在跑的发出中止信号，由那一段自己收尾。
 *
 * 本模块不依赖 Electron 与文件系统，便于单独测试。
 */
export const STAGES = ['extract', 'clean', 'review'] as const
export type Stage = (typeof STAGES)[number]
export type Limits = Record<Stage, number>

export interface Job<C = unknown> {
  readonly id: string
  /** 传给各段的上下文（前一段的成果放这里） */
  readonly ctx: C
  readonly controller: AbortController
  stage: Stage
  state: 'waiting' | 'running'
  /** 进入流水线的先后，用来保持同一段内的次序 */
  readonly seq: number
  /** 进入当前这段的排队时刻 */
  waitingSince: number
}

export interface PipelineOptions<C> {
  /** 各段的名额；每次调度前读取一次，所以设置改动会很快生效 */
  limits(): Promise<Limits> | Limits
  /** 跑一段。返回 true 表示成功、可以进入下一段；返回 false 表示这篇到此为止（失败或已取消，自己已善后）。抛出的错误按 false 处理。 */
  run(stage: Stage, job: Job<C>): Promise<boolean>
  /** 一段跑完、等下一段名额时 */
  onWait?(job: Job<C>): void
  /** 一段开始跑时；waitedMs 是它在这段排队等了多久 */
  onStart?(job: Job<C>, waitedMs: number): void
  /** 排队中被取消（包括两段之间等待时）。 */
  onCancelWaiting?(job: Job<C>): void | Promise<void>
  /** run 抛出错误时（通常是代码缺陷），仅用来记录 */
  onError?(job: Job<C>, error: unknown): void
  now?(): number
}

export const DEFAULT_LIMITS: Limits = { extract: 2, clean: 2, review: 2 }

export class Pipeline<C = unknown> {
  private jobs: Job<C>[] = []
  private seq = 0
  private kicking = false
  private again = false

  constructor(private readonly opts: PipelineOptions<C>) {}

  private now = () => (this.opts.now ?? Date.now)()

  /** 加入流水线，从 stage 这一段开始。 */
  add(id: string, ctx: C, stage: Stage = 'extract'): Job<C> {
    const job: Job<C> = { id, ctx, controller: new AbortController(), stage, state: 'waiting', seq: this.seq++, waitingSince: this.now() }
    this.jobs.push(job)
    return job
  }

  has = (id: string) => this.jobs.some((j) => j.id === id)
  get size() {
    return this.jobs.length
  }
  /** 各段此刻的情况，用于测试与排查。 */
  snapshot() {
    return this.jobs.map((j) => ({ id: j.id, stage: j.stage, state: j.state }))
  }

  /** 取消一篇：排队中的立刻移除并善后；正在跑的发出中止信号。返回是否找到。 */
  async cancel(id: string): Promise<boolean> {
    const job = this.jobs.find((j) => j.id === id)
    if (!job) return false
    if (job.state === 'running') {
      job.controller.abort()
      return true
    }
    this.remove(job)
    job.controller.abort()
    await this.opts.onCancelWaiting?.(job)
    return true
  }

  async cancelAll() {
    for (const job of [...this.jobs]) await this.cancel(job.id)
  }

  /** 看一眼有没有空位可以开新活。可随时调用；并发调用会合并。 */
  async kick(): Promise<void> {
    if (this.kicking) {
      this.again = true
      return
    }
    this.kicking = true
    try {
      do {
        this.again = false
        let limits: Limits
        try {
          limits = await this.opts.limits()
        } catch {
          limits = DEFAULT_LIMITS
        }
        this.fill(limits)
      } while (this.again)
    } finally {
      this.kicking = false
    }
  }

  private remove(job: Job<C>) {
    const at = this.jobs.indexOf(job)
    if (at >= 0) this.jobs.splice(at, 1)
  }

  private count(stage: Stage, state: Job['state']) {
    return this.jobs.filter((j) => j.stage === stage && j.state === state).length
  }

  /** 同步地把所有能开的活都开起来。 */
  private fill(limits: Limits) {
    for (;;) {
      const next = this.pick(limits)
      if (!next) return
      this.start(next)
    }
  }

  private pick(limits: Limits): Job<C> | undefined {
    for (let i = STAGES.length - 1; i >= 0; i--) {
      const stage = STAGES[i]
      if (this.count(stage, 'running') >= limits[stage]) continue
      const after = STAGES[i + 1]
      if (after && this.count(after, 'waiting') >= limits[after]) continue
      const waiting = this.jobs.filter((j) => j.stage === stage && j.state === 'waiting')
      if (!waiting.length) continue
      return waiting.reduce((a, b) => (b.seq < a.seq ? b : a))
    }
    return undefined
  }

  private start(job: Job<C>) {
    job.state = 'running'
    try {
      this.opts.onStart?.(job, this.now() - job.waitingSince)
    } catch {
      /* 记录失败不应影响处理 */
    }
    void this.opts
      .run(job.stage, job)
      .catch((e) => {
        try {
          this.opts.onError?.(job, e)
        } catch {
          /* 同上 */
        }
        return false
      })
      .then(async (ok) => {
        const at = STAGES.indexOf(job.stage)
        if (!ok || at === STAGES.length - 1) return this.remove(job)
        if (job.controller.signal.aborted) {
          // 刚好在两段之间被取消
          this.remove(job)
          await this.opts.onCancelWaiting?.(job)
          return
        }
        job.stage = STAGES[at + 1]
        job.state = 'waiting'
        job.waitingSince = this.now()
        try {
          this.opts.onWait?.(job)
        } catch {
          /* 同上 */
        }
      })
      .catch(() => this.remove(job))
      .finally(() => void this.kick())
  }
}
