/**
 * 所有 Agent 都跑在 pi-durable 上：对话、工具调用、扩展状态先落盘再往下走，断在哪就从哪接。
 * pi-goal、pi-tasks 这类 Pi 扩展由 ExtensionHost 接进来，它们存的东西也在同一个库里。
 */
import { BACKGROUND_CONTEXT, type Context } from '@earendil-works/chord/context'
import type { ExtensionFactory } from '@earendil-works/pi-coding-agent'
import type { AgentTool } from '@earendil-works/pi-agent-core'
import { createModels, createProvider } from '@earendil-works/pi-ai/models'
import { createAssistantMessageEventStream } from '@earendil-works/pi-ai/utils/event-stream'
import { normalizeContext } from '@earendil-works/pi-ai/utils/transcript'
import type { AssistantMessage, AssistantMessageEvent, Context as PiContext, ProviderStreams } from '@earendil-works/pi-ai'
import { CompactionTask, createRegistry, defineExtension, defineTask, GenerationTask, Harness, hook, hookTask, InboxDoc, LiveDoc, MemoryStorage, section, type Conversation, type JsonObject, type ToolRegistration } from '@earendil-works/pi-durable'
import { openNodeSqliteStorage } from '@earendil-works/pi-durable/storage/sqlite/node'
import { EventEmitter } from 'node:events'
import { rm } from 'node:fs/promises'
import { setTimeout as sleep } from 'node:timers/promises'
import type { ModelConf } from '../llm'
import { logger } from '../log'
import { canRetry, modelError, reasonOf } from '../reason'
import { modelOf, RETRY, streamFor } from './model'

const log = logger('durable')
const context: Context = BACKGROUND_CONTEXT
const AGAIN = '接续上次已保存的工作，检查现有稿子和任务状态后继续。'
const CUSTOM = 'yi.extension-entry'
/** 总是做成一步又出错，也算没好，不然会没完没了地重发：没有接连做成 STEADY 步之前，一共最多再要 ROUGH 次 */
const STEADY = 3
const ROUGH = 10
/** 压缩对话接连失败这么多次，这一趟就不再试 */
const GIVE_UP = 3
/** 断在半路也能放心重跑的工具：只看不改 */
const READS = new Set(['read', 'view_page', 'zoom_page', 'view_original', 'view_render', 'compare_page', 'find_page', 'find_figure', 'find_breaks', 'list_images', 'view_image', 'read_marks', 'read_notes', 'read_html', 'preview_html', 'web_search', 'fetch_content', 'get_search_content', 'check', 'get_goal'])

export type RunEvent =
  | { type: 'turn_start'; /** 这次请求里有没有这句话 */ has?(text: string): boolean }
  | { type: 'delta'; event: AssistantMessageEvent }
  | { type: 'turn_end'; failed: boolean }
  /** 接口出错，等 wait 毫秒后从断的地方接着要 */
  | { type: 'retry'; attempt: number; max: number; wait: number; reason: string }
  | { type: 'tool_start'; id: string; name: string; args: unknown }
  | { type: 'tool_end'; id: string; name: string; failed: boolean }

export interface ExtensionError { event: string; error: string; stack?: string }
export interface CustomEntry { type: 'custom'; customType: string; data: any }

export interface DurableInput {
  conf: ModelConf
  /** 接口出错后隔多久再要，几个数就是最多几次；做成一步后重新数 */
  retry?: number[]
  /** 存在哪个文件；不给就只在内存里（一次性的活） */
  store?: string
  system: string
  tools: AgentTool[]
  prompt: string
  /** 接着上次断的地方做，是要先告诉它的话，可以是空的。上次还没来得及开始，就从 prompt 做起 */
  resume?: string
  /** 接着做时带着用户的新话：没答完的那一次作废，连话一起重新要，免得它先照旧答一遍 */
  restate?: boolean
  signal: AbortSignal
  /** 停下时留着没做完的，之后能原样接上；不给就是真的停掉 */
  keep?: boolean
  maxTurns?: number
  /** 看过的图只留最近几次的（复核一页页往下看，不用全带着） */
  lean?: boolean
  extensions?: ExtensionFactory[]
  /** 一开始不给模型看的工具 */
  inactive?: string[]
  /** 扩展说停就停：这一轮工具做完就不再往下 */
  stopped?(): boolean
  /** 开始跑了：之后可以用 steer 插话，它做完手头这一步就会看到。这时没在跑（比如正等着重连）会抛错，由调用的人留着再送 */
  onLive?(steer: (text: string) => Promise<void>): void
  onExtensionError?(error: ExtensionError): void
  onEvent?(event: RunEvent): void
  /** 扩展存过的东西读好了、还没开始跑；返回 false 是已经做完了，没有剩下的就不跑 */
  ready?(branch: CustomEntry[], append: (type: string, data?: unknown) => void): Promise<boolean>
}
export interface DurableResult { turns: number; toolCalls: Record<string, number>; reply: string; stopped?: string }

const plain = <T>(value: T): T => JSON.parse(JSON.stringify(value ?? null))
/** 只有数字 */
const spent = ({ usage: u }: AssistantMessage) => `新 ${u.input + u.cacheWrite} 缓存 ${u.cacheRead} 输出 ${u.output}`
const wordsOf = (message: AssistantMessage) => message.content.map((part) => part.type === 'text' ? part.text : '').join('').trim()

const StopTask = defineTask<null, { phase: 'stop' }, { terminate: true }>({
  name: 'yi.stop', version: 1, initial: () => ({ phase: 'stop' }),
  phases: { stop: async (_task, runtime, ctx) => { await runtime.commit(() => ({ status: 'terminal', outcome: { status: 'completed', result: { terminate: true } } }), ctx) } },
  abort: async (_task, runtime, ctx) => { await runtime.commit(() => ({ status: 'terminal', outcome: { status: 'aborted' } }), ctx) }
})

/** Pi 扩展要用到的那部分接口，背后是 durable 的对话 */
class ExtensionHost {
  readonly tools = new Map<string, AgentTool>()
  readonly branch: CustomEntry[] = []
  private handlers = new Map<string, ((event: any, ctx: unknown) => unknown)[]>()
  private active = new Set<string>()
  private writes: Promise<unknown> = Promise.resolve()
  private conversation!: Conversation
  /** 里面还没有说过话 */
  blank = true
  private registered = new Map<string, ToolRegistration>()
  private readonly ctx: unknown

  constructor(private input: DurableInput) {
    const model = modelOf(input.conf)
    const nothing = () => {}
    const stream = streamFor(input.conf)
    this.ctx = {
      sessionManager: { getBranch: () => this.branch, getEntries: () => this.branch },
      ui: { notify: nothing, setStatus: nothing, setWidget: nothing },
      model, modelRegistry: { streamSimple: (m: unknown, asked: PiContext, options?: Parameters<typeof stream>[2]) => stream(m, normalizeContext(asked), options) }, signal: input.signal
    }
    const bus = new EventEmitter()
    const api = {
      events: { emit: (name: string, data: unknown) => bus.emit(name, data), on: (name: string, fn: (data: unknown) => void) => { bus.on(name, fn); return () => bus.off(name, fn) } },
      on: (name: string, fn: (event: any, ctx: unknown) => unknown) => { this.handlers.set(name, [...(this.handlers.get(name) ?? []), fn]) },
      registerCommand: nothing,
      registerTool: (tool: any) => this.tools.set(tool.name, { ...tool, execute: (id: string, args: unknown, signal?: AbortSignal, update?: unknown) => tool.execute(id, args, signal, update, this.ctx) }),
      appendEntry: (type: string, data?: unknown) => this.append(type, data),
      sendMessage: (message: { customType: string; content: string }) => this.write(() => this.conversation.submit({ type: 'write', entry: { kind: 'yi.extension-message', data: { customType: message.customType }, model: [{ role: 'user', content: message.content, timestamp: Date.now() }] } }, context)),
      getActiveTools: () => [...this.active],
      getAllTools: () => [...this.tools.values()],
      setActiveTools: (names: string[]) => { this.active = new Set(names); this.offer() }
    }
    for (const tool of input.tools) this.tools.set(tool.name, tool)
    for (const extension of input.extensions ?? []) void extension(api as never)
    this.active = new Set([...this.tools.keys()].filter((name) => !input.inactive?.includes(name)))
  }

  append(customType: string, data?: unknown) {
    const entry = { type: 'custom' as const, customType, data: plain(data) }
    this.branch.push(entry)
    this.write(() => this.conversation.submit({ type: 'write', entry: { kind: CUSTOM, data: { customType, data: entry.data } as JsonObject } }, context))
  }

  private write(job: () => Promise<unknown>) { this.writes = this.writes.then(job) }
  private offer() { this.write(() => this.conversation.configure({ modelTools: [...this.active].flatMap((name) => this.registered.get(name) ?? []) }, context)) }
  /** 扩展要存的都存好了才往下走 */
  flush() { const pending = this.writes; this.writes = pending.catch(() => {}); return pending }

  async attach(conversation: Conversation, registered: ToolRegistration[]) {
    this.conversation = conversation
    this.registered = new Map(registered.map((tool) => [tool.name, tool]))
    for (let cursor; ;) {
      const page = await conversation.entries({ order: 'ascending' }, 200, cursor, context)
      for (const entry of page.items) if (entry.kind !== CUSTOM) this.blank = false
      else this.branch.push({ type: 'custom', ...(entry.data as unknown as { customType: string; data: unknown }) })
      if ((cursor = page.next) === undefined) break
    }
  }
  async start() {
    this.offer()
    await this.emit('session_start', { reason: 'startup' })
  }

  /** 逐个叫扩展处理；一个出错不影响别的。返回它们给的结果 */
  async emit(event: string, payload: object): Promise<any[]> {
    const results: unknown[] = []
    for (const handler of this.handlers.get(event) ?? []) {
      try { results.push(await handler({ type: event, ...payload }, this.ctx)) } catch (e) { this.failed(event, e) }
    }
    try { await this.flush() } catch (e) { if (!this.input.signal.aborted) this.failed(event, e) }
    return results.filter((result) => result !== undefined)
  }
  private failed(event: string, e: unknown) {
    this.input.onExtensionError?.({ event, error: e instanceof Error ? e.message : String(e), stack: e instanceof Error ? e.stack : undefined })
  }
}

/** 把工具接到 durable 上：做之前记下打算做什么，做完记下结果 */
function wrapTool(tool: AgentTool, host: ExtensionHost, input: DurableInput, toolCalls: Record<string, number>): ToolRegistration {
  const { name, description, parameters, prepareArguments } = tool
  return {
    name, description, parameters: plain(parameters) as object,
    ...(prepareArguments ? { prepareArguments: prepareArguments as never } : {}),
    replay: READS.has(name) ? 'safe' : 'unsafe',
    outputLimits: { maxBytes: 1_000_000, maxLines: 100_000 }, // 该截多长由工具自己定
    async execute(args: unknown, api, ctx) {
      input.onEvent?.({ type: 'tool_start', id: api.callId, name, args })
      let failed = true
      try {
        const refused = (await host.emit('tool_call', { toolName: name, input: args, toolCallId: api.callId })).find((r) => r.block)
        if (refused) throw new Error(refused.reason)
        const result = await tool.execute(api.callId, args as never, ctx.abortSignal) as Awaited<ReturnType<AgentTool['execute']>> & { isError?: boolean }
        failed = !!result.isError
        await host.emit('tool_result', { toolName: name, input: args, isError: failed })
        return { output: result.content as never, isError: failed, ...(result.details === undefined ? {} : { details: plain(result.details) }) }
      } finally {
        toolCalls[name] = (toolCalls[name] ?? 0) + 1
        input.onEvent?.({ type: 'tool_end', id: api.callId, name, failed })
      }
    }
  }
}

export async function runDurable(input: DurableInput): Promise<DurableResult> {
  const { conf, signal } = input
  signal.throwIfAborted()
  const result: DurableResult = { turns: 0, toolCalls: {}, reply: '' }
  // 存进库里的名字固定：中途换了模型、退出后再打开，没答完的那一次仍认得。真正用哪个由 streamFor 定
  const model = { ...modelOf(conf), id: 'yi' }
  const stream = streamFor(conf, 0, input.lean) // 重试统一在下面做：次数算得清，界面也看得到
  // 压缩对话出错不走下面的重试，让接口客户端自己多试几次
  const side = streamFor(conf)
  let squeezes = 0
  let answered = 0
  // 边生成边转给界面。压缩对话时也会请求模型，那种请求用的是它自己的提示词，不显示
  const streamSimple: ProviderStreams['streamSimple'] = (_model, transcript, options) => {
    if (options?.cacheRetention === 'none') { // 只有压缩这样要
      const squeezed = side(model, transcript, options)
      void squeezed.result().then((m) => {
        squeezes = m.stopReason === 'error' ? squeezes + 1 : 0
        log.info(`压缩对话${m.stopReason === 'error' ? `没成（第 ${squeezes} 次）：${reasonOf(m.errorMessage ?? '').slice(0, 120)}` : `完成 ${spent(m)}`}`)
      }, () => {})
      return squeezed
    }
    const source = stream(model, transcript, options)
    const out = createAssistantMessageEventStream()
    result.turns++
    input.onEvent?.({ type: 'turn_start', has: (text) => transcript.messages.some((m) => m.role === 'user' && (typeof m.content === 'string' ? m.content : m.content.map((c) => (c.type === 'text' ? c.text : '')).join('')).includes(text)) })
    void host.emit('turn_start', {}).then(async () => {
      for await (const event of source) {
        if (event.type === 'text_delta' || event.type === 'toolcall_delta') input.onEvent?.({ type: 'delta', event })
        if (event.type === 'done') { answered++; log.debug(`第 ${result.turns} 步 ${spent(event.message)}`) }
        if (event.type === 'done') result.reply = wordsOf(event.message) || result.reply
        if (event.type === 'done' || event.type === 'error') input.onEvent?.({ type: 'turn_end', failed: event.type === 'error' && event.reason !== 'aborted' })
        out.push(event)
      }
      out.end(await source.result())
    })
    return out
  }
  const models = createModels()
  models.setProvider(createProvider({
    id: model.provider, baseUrl: conf.baseUrl, models: [model], api: { stream: streamSimple as ProviderStreams['stream'], streamSimple },
    auth: { apiKey: { name: 'Yi', resolve: async () => ({ auth: { apiKey: conf.apiKey } }) } }
  }))

  const host = new ExtensionHost(input)
  const tools = [...host.tools.values()].map((tool) => wrapTool(tool, host, input, result.toolCalls))
  const registry = createRegistry()
  registry.install(defineExtension({
    name: 'yi', tools, tasks: [StopTask],
    sections: [section('yi', () => input.system, { tag: false })],
    hooks: [
      hook(GenerationTask, {
        afterTools: async (assistant, _results, api, ctx) => {
          const message = (await api.entry(assistant, ctx))?.model?.[0]
          await host.emit('turn_end', { message, outcome: 'completed' })
          return input.stopped?.() ? { tasks: [hookTask(StopTask, null)] } : undefined
        },
        onYield: async (message) => {
          await host.emit('turn_end', { message, outcome: 'completed' })
          const wanted = (await host.emit('agent_before_settle', { outcome: 'completed', entries: [] })).filter((r) => r.continue)
          const words = wanted.flatMap((r) => r.entries.map((entry: { content?: string }) => entry.content)).filter(Boolean).join('\n\n')
          return words && !input.stopped?.() ? { kind: 'continue', continue: words } : undefined
        }
      }),
      hook(CompactionTask, { beforeCompact: async () => { await host.emit('session_before_compact', {}); return squeezes >= GIVE_UP ? { kind: 'decline' as const } : undefined } })
    ]
  }))

  const harness = await Harness.open(input.store ? await openNodeSqliteStorage(input.store) : new MemoryStorage(), {
    models, registry, identity: { attribution: null },
    settings: { retry: { enabled: false, maxRetries: 0 }, stream: {}, steeringMode: 'all' }, // 重试在这个文件的末尾：由 Yi 自己来
    // 报错原文可能带着论文内容，只记是哪一类
    onReport: (report) => log.warn(`${report.kind}${'reason' in report && report.reason ? '（' + String(report.reason) + '）' : ''}`)
  }, context)
  let halted: (() => void) | undefined
  const halt = new Promise<void>((done) => { halted = done })
  let conversation: Conversation | undefined
  const abort = () => void (input.keep ? harness.close(context) : conversation?.abort(context) ?? Promise.resolve()).catch(() => {}).finally(() => halted?.())
  try {
    const root = conversation = await harness.root(context)
    await root.configure({ model: { provider: model.provider, modelId: model.id }, maxTurns: input.maxTurns ?? null, compaction: null }, context)
    await host.attach(root, tools)
    const live = () => harness.snapshot(LiveDoc, root.id, context)
    const pending = !!(await live())?.run || !!(await harness.snapshot(InboxDoc, root.id, context))?.items.length
    const wanted = !input.ready || await input.ready(host.branch, (type, data) => host.append(type, data))
    if (!wanted && !pending) return result
    await host.start()
    signal.throwIfAborted()
    signal.addEventListener('abort', abort, { once: true })
    const say = (content: string, steer = false) => root.submit({ type: 'input', content, ...(steer ? { whenBusy: 'steer' as const } : {}) }, context)
    const idle = async () => { await Promise.race([root.waitForIdle(context), halt]); signal.throwIfAborted() }

    const { resume } = input
    if (resume === undefined || (host.blank && !pending)) {
      if (pending) await root.abort(context) // 上次没答完又问了别的：那条不要了
      signal.throwIfAborted()
      await say(input.prompt + (resume ?? ''))
    } else if (pending && !input.restate) {
      if (resume) await say(resume, true)
      harness.resume()
    } else if (pending) {
      await root.abort(context)
      signal.throwIfAborted()
      await say(AGAIN + resume)
    } else if (!resume && (await live())?.runFailure) await root.submit({ type: 'continue' }, context)
    else await say(AGAIN + resume)
    // 正等着重连时插话：不等了，带着这句话马上再要
    let waiting: AbortController | undefined
    let nudge: Promise<unknown> | undefined
    input.onLive?.(async (text) => {
      if (!waiting) return void await root.submit({ type: 'input', content: text, whenBusy: 'steer', whenIdle: 'reject' }, context)
      const told = nudge = say(text, true)
      await told
      waiting?.abort()
    })
    await idle()

    let failure = (await live())?.runFailure
    // 上次是被强行关掉的：那次请求算失败一次，从原来的地方再要一次
    // no_model：旧版存的是当时那个模型的名字，换过模型就认不得；名字已经在上面改好，接着要就行
    if (resume !== undefined && ['interrupted', 'restart_limit', 'no_model'].includes(failure?.reason ?? '')) {
      await root.submit({ type: 'continue' }, context)
      await idle()
      failure = (await live())?.runFailure
    }
    if (failure?.reason === 'nothing_to_answer') {
      await say(AGAIN)
      await idle()
      failure = (await live())?.runFailure
    }
    // 接口出错：前面做过的都在库里，从断的地方接着要，不从头来
    const waits = input.retry ?? RETRY.chat
    for (let tries = 0, rough = 0, since = answered; failure?.reason === 'model_error' && canRetry(reasonOf(failure.detail ?? '')) && !input.stopped?.();) {
      if (answered - since >= STEADY) rough = 0
      if (answered > since) [tries, since] = [0, answered]
      if (tries >= waits.length || rough++ >= ROUGH) break
      const wait = waits[tries++]
      const reason = reasonOf(failure.detail ?? '')
      log.warn(`模型接口出错：${reason.slice(0, 120)}，${wait}ms 后接着要（第 ${tries}/${waits.length} 次）`)
      input.onEvent?.({ type: 'retry', attempt: tries, max: waits.length, wait, reason })
      waiting = new AbortController()
      await sleep(wait, undefined, { signal: AbortSignal.any([signal, waiting.signal]) }).catch(() => signal.throwIfAborted())
      const told = nudge
      waiting = nudge = undefined
      if (told) await told
      else await root.submit({ type: 'continue' }, context)
      await idle()
      failure = (await live())?.runFailure
    }
    if (failure) result.stopped = failure.reason === 'model_error' ? modelError(failure.detail ?? '') : failure.reason === 'turn_limit' ? `超过 ${input.maxTurns} 轮` : `Pi 运行中断（${failure.reason}）`
    return result
  } finally {
    signal.removeEventListener('abort', abort)
    await harness.close(context).catch(() => {})
  }
}

/** SQLite 连同它的旁文件一起删 */
export const dropStore = (file: string) => Promise.all(['', '-wal', '-shm'].map((tail) => rm(file + tail, { force: true })))
