/**
 * 用户自己装好的 Codex：找到它、开着它的 app-server、问状态和额度。拿它当模型用的部分在 stream.ts。
 *
 * 只启动它，不读、不存登录凭证，也不提供登录。用户在 Codex 里配的模型服务照用。
 * 走标准输入输出，一行一个 JSON：说明和内容不出现在命令行上，几段活共用一个进程。
 */
import { execFile, spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, dirname, join } from 'node:path'
import { promisify } from 'node:util'
import type { ClaudeLimit, CodexStatus } from '@shared/types'
import { finder, shellEnv } from '../local-bin'
import { logger } from '../log'
import { Quota } from '../quota'

const log = logger('codex')
const spot = finder('codex', 'YI_CODEX_BIN')
export const codexBin = spot.get
const quota = new Quota('codex')
/** 没人用了留多久 */
const IDLE = 60_000

/** 不让它以为自己跑在另一个 Codex 里。别的都留着：用户配的模型服务可能要从环境里取密钥（它登录了 ChatGPT 时不会去用） */
export function codexEnv(bin: string, from: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const env = Object.fromEntries(Object.entries(from).filter(([k]) => !/^CODEX_(?!HOME$)/.test(k)))
  return { ...env, PATH: [dirname(bin), from.PATH, '/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/bin'].filter(Boolean).join(delimiter) }
}

type Window = { usedPercent: number; windowDurationMins: number | null; resetsAt: number | null } | null
type Snapshot = { limitId?: string | null; primary?: Window; secondary?: Window }
export type TurnError = { message: string; codexErrorInfo: unknown }
type Model = { model: string; displayName: string; hidden: boolean; isDefault: boolean; supportedReasoningEfforts: { reasoningEffort: string }[] }

const spanOf = (mins: number | null) => (mins === 10_080 ? '每周' : !mins ? '本期' : mins < 1440 ? `${Math.round(mins / 60)} 小时` : `${Math.round(mins / 1440)} 天`)
const limitsOf = (s?: Snapshot | null): ClaudeLimit[] => (!s || (s.limitId && s.limitId !== 'codex') ? [] : [s.primary, s.secondary].flatMap((w) => (w ? [{ name: spanOf(w.windowDurationMins), percent: Math.round(w.usedPercent), resets: w.resetsAt ? w.resetsAt * 1000 : null }] : [])))

type Config = { model?: string | null; model_reasoning_effort?: string | null; openai_base_url?: string | null }

/** 一段对话：发生了什么都转给它 */
interface Thread { remind: boolean; take(method: string, params: unknown, rpc?: number): void; fail(reason: string): void }

const alive = new Set<Server>()
/** 退出应用时一个都不留下 */
process.once('exit', () => { for (const s of [...alive]) s.close() })

export class Server {
  private child: ChildProcessWithoutNullStreams
  private dir = mkdtempSync(join(tmpdir(), 'yi-codex-'))
  private asked = new Map<number, { done(v: any): void; fail(e: Error): void }>()
  private ids = 0
  private timer?: NodeJS.Timeout
  private list?: Promise<Model[]>
  private mine?: Promise<Config>
  private who?: Promise<{ signedIn: boolean; own: boolean; plan?: string }>
  readonly threads = new Map<string, Thread>()
  busy = 0
  dead = false

  constructor(bin: string, env: NodeJS.ProcessEnv) {
    alive.add(this)
    // 它自己的日志也放在临时文件夹里，用完一起删
    this.child = spawn(bin, ['app-server', '--log-dir', this.dir], { cwd: this.dir, env, stdio: ['pipe', 'pipe', 'pipe'] })
    let buffer = ''
    this.child.stdout.setEncoding('utf8').on('data', (d: string) => {
      buffer += d
      for (let i; (i = buffer.indexOf('\n')) >= 0; buffer = buffer.slice(i + 1)) {
        let m
        try { m = JSON.parse(buffer.slice(0, i)) } catch { continue }
        this.read(m)
      }
    })
    this.child.stderr.resume() // 可能带着内容，不记
    this.child.stdin.on('error', () => {})
    this.child.on('error', (e) => this.close(`Codex 没能启动：${e.message}`))
    // 退出码 2：不认识启动参数
    this.child.on('exit', (code) => this.close(code === 2 ? 'Codex 版本太旧。请在终端运行 codex update 更新，再接着做' : `Codex 中途退出了（${code ?? '被结束'}）`))
  }

  private send(m: object) { this.child.stdin.write(JSON.stringify(m) + '\n') }
  call<T = any>(method: string, params?: object): Promise<T> {
    if (this.dead) return Promise.reject(new Error('Codex 已停下'))
    const id = ++this.ids
    return new Promise<T>((done, fail) => {
      // 都是马上就回的事（回答本身另等 turn/completed），久了就是卡住了
      const timer = setTimeout(() => { this.asked.delete(id); fail(new Error('Codex 太久没有回应')) }, 30_000)
      const over = <A,>(then: (a: A) => void) => (a: A) => { clearTimeout(timer); then(a) }
      this.asked.set(id, { done: over(done), fail: over(fail) })
      this.send({ id, method, params })
    })
  }
  async hello() {
    await this.call('initialize', { clientInfo: { name: 'yi', title: 'Yi', version: '1' }, capabilities: { experimentalApi: true, requestAttestation: false } }).catch((e: Error) => { this.close(e.message); throw e })
    this.send({ method: 'initialized' })
  }
  models(): Promise<Model[]> { return (this.list ??= this.call<{ data: Model[] }>('model/list', { limit: 200 }).then((r) => r.data)) }
  config(): Promise<Config> { return (this.mine ??= this.call<{ config: Config }>('config/read', {}).then((r) => r.config)) }
  /** 用谁的账：own 是用户自己配的模型服务或 API Key，没有 ChatGPT 的额度可言 */
  account() {
    return (this.who ??= Promise.all([this.call<{ account: { type: string; planType?: string } | null; requiresOpenaiAuth: boolean }>('account/read', { refreshToken: false }), this.config().catch((): Config => ({}))]).then(([r, c]) => {
      const signedIn = !!r.account || !r.requiresOpenaiAuth
      const own = signedIn && (r.account?.type !== 'chatgpt' || !r.requiresOpenaiAuth || (!!c.openai_base_url && !/^https:\/\/([\w-]+\.)*(openai|chatgpt)\.com(\/|$)/.test(c.openai_base_url)))
      return { signedIn, own, plan: own ? undefined : r.account?.planType }
    }))
  }
  answer(id: number, result: object) { this.send({ id, result }) }

  private read(m: { id?: number; method?: string; params?: any; result?: unknown; error?: { message: string } }) {
    const p = m.params ?? {}
    const thread = this.threads.get(p.threadId)
    if (m.method && m.id !== undefined) {
      // 要用 Yi 给的工具就转过去；别的（要权限、要运行命令）一律不给
      if (m.method === 'item/tool/call' && thread) return thread.take(m.method, p, m.id)
      return this.send({ id: m.id, error: { code: -32601, message: 'Not supported' } })
    }
    if (!m.method) {
      const waiting = this.asked.get(m.id!)
      this.asked.delete(m.id!)
      return m.error ? waiting?.fail(new Error(`Codex 出错：${m.error.message}`)) : waiting?.done(m.result)
    }
    if (m.method === 'account/rateLimits/updated') {
      const remind = [...this.threads.values()].some((t) => t.remind) // 现在就看：等账号信息回来，这一段可能已经做完了
      return void this.account().then((a) => { if (!a.own) quota.take(limitsOf(p.rateLimits), remind) }, () => {})
    }
    thread?.take(m.method, p)
  }

  hold() { this.busy++; clearTimeout(this.timer) }
  release() {
    if (--this.busy || this.dead) return
    this.timer = setTimeout(() => this.close(), IDLE)
    this.timer.unref()
  }

  close(why = 'Codex 已停下') {
    if (this.dead) return
    this.dead = true
    alive.delete(this)
    clearTimeout(this.timer)
    for (const a of this.asked.values()) a.fail(new Error(why))
    for (const t of [...this.threads.values()]) t.fail(why)
    this.asked.clear()
    this.child.kill()
    rmSync(this.dir, { recursive: true, force: true, maxRetries: 3 })
  }
}

let current: { server: Server; ready: Promise<void> } | undefined
let opening: Promise<unknown> | undefined
/** 借用那一个进程，没有就开；用完要 release，闲一会儿自己关 */
export async function lease(): Promise<Server> {
  const bin = await spot.get()
  if (!bin) throw new Error('这台电脑上没有找到 Codex')
  await (opening ??= (async () => {
    if (current && !current.server.dead) return
    const server = new Server(bin, codexEnv(bin, await shellEnv()))
    current = { server, ready: server.hello() }
    current.ready.catch(() => {})
  })().finally(() => { opening = undefined }))
  const { server, ready } = current!
  server.hold()
  try { await ready } catch (e) { server.release(); throw e }
  return server
}

export async function wordsOf(s: Server, e: TurnError): Promise<string> {
  const kind = e.codexErrorInfo
  if (kind === 'usageLimitExceeded') {
    if ((await s.account().catch(() => null))?.own) return `Codex 的接口说额度用完了：${e.message}`
    await readLimits(s, false).catch(() => {})
    const full = quota.tightest()
    return quota.outWords(full && full.percent >= 99 ? full : undefined)
  }
  if (typeof kind === 'string' && /SpendLimitExceeded|sessionBudgetExceeded/.test(kind)) return quota.outWords()
  if (kind === 'unauthorized') return 'Codex 没有登录，或登录过期了。请在终端运行 codex login，再接着做'
  // 带上状态码，才分得清该不该重试
  const status = typeof kind === 'string' ? { badRequest: 400, modelNotFound: 404, contextWindowExceeded: 413 }[kind] : Object.values((kind ?? {}) as Record<string, { httpStatusCode?: number | null }>)[0]?.httpStatusCode
  let said = e.message
  try { said = JSON.parse(said).error.message || said } catch { /* 本来就是一句话 */ }
  return `Codex 出错：${status && !said.includes(String(status)) ? status + ' ' : ''}${said}`
}

const readLimits = async (s: Server, remind: boolean) => {
  const list = limitsOf((await s.call<{ rateLimits: Snapshot }>('account/rateLimits/read')).rateLimits)
  quota.take(list, remind)
  return list
}

let last: { at: number; status: CodexStatus } | undefined
/** 装没装、能不能用、有哪些模型、还剩多少额度。不把邮箱、工作区带给界面。都不消耗额度。 */
export async function codexStatus(force = false): Promise<CodexStatus> {
  if (!force && last && Date.now() - last.at < 60_000) return { ...last.status, ...(quota.at > last.at && !last.status.own ? { limits: quota.list } : {}) }
  if (force) {
    spot.forget()
    if (current && !current.server.busy) current.server.close() // 重开才认得刚改的登录和配置
  }
  const bin = await spot.get()
  let status: CodexStatus = { installed: false, signedIn: false, limits: [], models: [] }
  if (bin) {
    const version = await promisify(execFile)(bin, ['--version'], { env: codexEnv(bin, await shellEnv()), timeout: 15_000 }).then((r) => /\d[\d.]*/.exec(r.stdout)?.[0], () => undefined)
    status = { ...status, installed: true, version }
    let s: Server | undefined
    try {
      s = await lease()
      const [who, models, mine] = await Promise.all([s.account(), s.models(), s.config().then((c) => c.model, () => null)])
      Object.assign(status, who)
      status.models = models.filter((m) => !m.hidden).map((m) => ({ id: m.model, name: m.displayName || m.model }))
      status.preferred = (status.models.find((m) => m.id === mine) ?? status.models.find((m) => models.some((x) => x.isDefault && x.model === m.id)) ?? status.models[0])?.id
      if (who.signedIn && !who.own) status.limits = await readLimits(s, false).catch(() => { log.warn('没查到额度'); return [] })
    } catch (e) { log.warn(`检测没做完：${e instanceof Error ? e.message : e}`) } finally { s?.release() }
  }
  log.info(`检测：${status.installed ? `已安装 ${status.version ?? ''}，${status.own ? '用自己配的服务' : status.signedIn ? '已登录' : '没登录'}，${status.models.length} 个模型${status.own ? '' : `，额度 ${status.limits.map((l) => l.percent + '%').join(' / ') || '未知'}`}` : '没有安装'}`)
  last = { at: Date.now(), status }
  return status
}
