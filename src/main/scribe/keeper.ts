/** 看着一篇论文的沙箱进程：用到才开，闲下来就关，它意外退出了下次再开。 */
import { fork, type ChildProcess } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import type { SandboxRuntimeConfig } from '@anthropic-ai/sandbox-runtime'
import type { FromBox, ToBox } from './sandbox'

/** 这么久没有命令、也没有等着回答的询问，就关掉 */
const IDLE = 60_000
const built = join(__dirname, 'sandbox.js')
const file = existsSync(built) ? built : join(__dirname, 'sandbox.ts')
const all = new Set<Keeper>()

interface Live { child: ChildProcess; ready: Promise<void>; waiting: Map<string, { resolve(command: string): void; reject(e: Error): void }> }

export class Keeper {
  /** 要访问一个网站：问谁由这篇论文自己定，没人答就是不行 */
  onAsk?: (host: string) => Promise<boolean>
  private live?: Live
  private busy = 0
  private timer?: NodeJS.Timeout
  constructor(private config: SandboxRuntimeConfig) {}

  /** 把命令包好再交给 run 执行；执行完之前沙箱不会关 */
  async use<T>(command: string, policy: Partial<SandboxRuntimeConfig>, run: (wrapped: string) => Promise<T>): Promise<T> {
    return this.hold(async () => {
      const live = (this.live ??= this.open())
      await live.ready
      const id = randomUUID()
      const wrapped = await new Promise<string>((resolve, reject) => {
        live.waiting.set(id, { resolve, reject })
        this.send(live, { type: 'wrap', id, command, policy })
      })
      return run(wrapped)
    })
  }

  close() {
    clearTimeout(this.timer)
    const live = this.live
    this.live = undefined
    all.delete(this)
    if (live?.child.connected) live.child.disconnect()
  }

  private async hold<T>(job: () => Promise<T>): Promise<T> {
    this.busy++
    clearTimeout(this.timer)
    try { return await job() } finally {
      if (!--this.busy) { this.timer = setTimeout(() => this.close(), IDLE); this.timer.unref() }
    }
  }
  private send(live: Live, message: ToBox) { if (live.child.connected) live.child.send(message, () => {}) }

  private open(): Live {
    // Yi 自己的环境变量不带进去，里面可能有密钥
    const env = { PATH: '/usr/bin:/bin:/usr/sbin:/sbin', HOME: process.env.HOME, TMPDIR: process.env.TMPDIR, ELECTRON_RUN_AS_NODE: '1' }
    const child = fork(file, [], { env, execArgv: [], stdio: ['ignore', 'ignore', 'ignore', 'ipc'] })
    let opened!: () => void
    let failed!: (e: Error) => void
    const ready = new Promise<void>((resolve, reject) => { opened = resolve; failed = reject })
    ready.catch(() => {})
    const live: Live = { child, ready, waiting: new Map() }
    const gone = () => {
      const e = new Error('沙箱意外退出了，再试一次')
      failed(e)
      for (const { reject } of live.waiting.values()) reject(e)
      live.waiting.clear()
      if (this.live === live) { this.live = undefined; all.delete(this) }
    }
    child.on('error', gone)
    child.on('exit', gone)
    child.on('message', (message: FromBox) => {
      if (message.type === 'opened') {
        if (!message.error) return opened()
        failed(new Error(`沙箱没有启动：${message.error}`))
        if (this.live === live) this.close()
      } else if (message.type === 'wrapped') {
        const wait = live.waiting.get(message.id)
        live.waiting.delete(message.id)
        if (message.command !== undefined) wait?.resolve(message.command)
        else wait?.reject(new Error(message.error))
      } else void this.hold(async () => {
        const allow = await Promise.resolve(this.onAsk?.(message.host)).catch(() => false)
        this.send(live, { type: 'answer', id: message.id, allow: allow === true })
      })
    })
    all.add(this)
    this.send(live, { type: 'open', config: this.config })
    return live
  }
}

export const closeAll = () => { for (const keeper of [...all]) keeper.close() }
