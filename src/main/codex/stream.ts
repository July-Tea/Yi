/** 把 Codex 当成一个模型来用：一段会话对应它 app-server 里一段不存盘的对话，工具由 Yi 执行。共用的规则见 local-line.ts。 */
import type { AssistantMessage, TextContent, ToolResultMessage } from '@earendil-works/pi-ai'
import type { ModelConf } from '../llm'
import { askLine, IDLE, LocalLine, WAITING, type Block, type Emit, type Given, type Live, type LocalTool } from '../local-line'
import { logger } from '../log'
import { lease, wordsOf, type Server, type TurnError } from './server'

const log = logger('codex')
/** 它一步里可以要好几个工具，但不说要完了没有：这么久没有下一个就先去做。晚到的算下一步 */
const GATHER = 250
const TOO_OLD = 'Codex 版本太旧。请在终端运行 codex update 更新，再接着做'

const toInput = (b: Block) => (b.type === 'text' ? { type: 'text', text: b.text, text_elements: [] } : { type: 'image', url: `data:${b.source.media_type};base64,${b.source.data}` })
const toOutput = (r: ToolResultMessage) => ({
  success: !r.isError,
  contentItems: r.content.length ? r.content.map((c) => (c.type === 'text' ? { type: 'inputText', text: c.text } : { type: 'inputImage', imageUrl: `data:${c.mimeType};base64,${c.data}` })) : [{ type: 'inputText', text: '（没有内容）' }]
})

class CodexThread implements Live {
  dead = false
  shots = 0
  at?: Live['at']
  private emit?: Emit
  private message!: AssistantMessage
  private turnId = ''
  private steps = 0
  /** 它在等结果的工具：工具的编号 → 那次询问的编号 */
  private asking = new Map<string, number>()
  /** 没在要的时候来的，下一步再看 */
  private early: [string, any, number?][] = []
  private calls: string[] = []
  private parts = new Map<string, number>()
  private thinking = -1
  private gather?: NodeJS.Timeout
  private timer?: NodeJS.Timeout

  constructor(readonly key: string, private server: Server, private id: string, private conf: ModelConf, private effort: string | undefined, private plain: boolean) {
    server.threads.set(id, this)
  }
  /** 翻译在用：额度少了要提醒 */
  get remind() { return !!this.emit && !!this.conf.remind }

  step(emit: Emit, message: AssistantMessage, given: Given) {
    clearTimeout(this.timer)
    this.emit = emit
    this.message = message
    this.at = undefined
    this.calls = []
    this.parts.clear()
    this.thinking = -1
    if (this.dead) return this.fail('Codex 已停下')
    message.responseId = `${this.id}:${++this.steps}`
    message.responseModel = this.conf.model
    emit({ type: 'start', partial: message })
    if (given.blocks) {
      this.server.call<{ turn: { id: string } }>('turn/start', { threadId: this.id, input: given.blocks.map(toInput), ...(this.effort && { effort: this.effort }) })
        .then((r) => { this.turnId = r.turn.id; if (this.dead) this.interrupt() }, (e: Error) => this.fail(e.message))
    }
    for (const r of given.results ?? []) {
      const asked = this.asking.get(r.toolCallId)
      this.asking.delete(r.toolCallId)
      this.shots += r.content.some((c) => c.type === 'image') ? 1 : 0
      if (asked !== undefined) this.server.answer(asked, toOutput(r))
    }
    for (const e of this.early.splice(0)) this.take(...e)
  }

  /** 这段对话里发生的事；rpc 是它在问（要用工具），得回话 */
  take(method: string, p: any, rpc?: number) {
    if (!this.emit) { this.early.push([method, p, rpc]); return }
    const out = this.message
    const push = this.emit
    const item = p.item
    if (rpc !== undefined) {
      const args = p.arguments && typeof p.arguments === 'object' ? p.arguments : {}
      const call = { type: 'toolCall' as const, id: String(p.callId), name: String(p.tool), arguments: args }
      const contentIndex = out.content.push(call) - 1
      this.asking.set(call.id, rpc)
      this.calls.push(call.id)
      push({ type: 'toolcall_start', contentIndex, partial: out })
      push({ type: 'toolcall_delta', contentIndex, delta: JSON.stringify(args), partial: out })
      push({ type: 'toolcall_end', contentIndex, toolCall: call, partial: out })
    } else if (item?.type === 'agentMessage' && !(this.plain && item.phase === 'commentary')) {
      // 一问一答时，中间的说明不算回答
      if (method === 'item/started') this.text(item.id)
      if (method === 'item/completed') {
        const contentIndex = this.text(item.id)
        const c = out.content[contentIndex] as TextContent
        if (item.text.startsWith(c.text) && item.text.length > c.text.length) this.grow(contentIndex, item.text.slice(c.text.length))
        c.text = item.text
        push({ type: 'text_end', contentIndex, content: c.text, partial: out })
      }
    } else if (method === 'item/agentMessage/delta') {
      const contentIndex = this.parts.get(p.itemId)
      if (contentIndex !== undefined) this.grow(contentIndex, p.delta)
    } else if (method === 'thread/tokenUsage/updated') {
      const u = p.tokenUsage.last
      Object.assign(out.usage, { input: Math.max(0, u.inputTokens - u.cachedInputTokens - (u.cacheWriteInputTokens ?? 0)), cacheRead: u.cachedInputTokens, cacheWrite: u.cacheWriteInputTokens ?? 0, output: u.outputTokens, totalTokens: u.inputTokens + u.outputTokens })
    } else if (method === 'turn/completed') {
      this.turnId = ''
      if (p.turn.status !== 'completed') return void this.wrong(p.turn.error ?? { message: '回复中断了', codexErrorInfo: null })
      return this.finish()
    } else this.alive()
    if (this.calls.length) { clearTimeout(this.gather); this.gather = setTimeout(() => this.finish(), GATHER) }
  }

  private text(id: string): number {
    let at = this.parts.get(id)
    if (at === undefined) {
      this.parts.set(id, at = this.message.content.push({ type: 'text', text: '' }) - 1)
      this.emit!({ type: 'text_start', contentIndex: at, partial: this.message })
    }
    return at
  }
  private grow(contentIndex: number, delta: string) {
    (this.message.content[contentIndex] as TextContent).text += delta
    this.emit!({ type: 'text_delta', contentIndex, delta, partial: this.message })
  }
  /** 想了什么不留，只当有动静 */
  private alive() {
    if (this.thinking < 0) {
      this.thinking = this.message.content.push({ type: 'thinking', thinking: '' }) - 1
      this.emit!({ type: 'thinking_start', contentIndex: this.thinking, partial: this.message })
    }
    this.emit!({ type: 'thinking_delta', contentIndex: this.thinking, delta: '', partial: this.message })
  }

  private finish() {
    clearTimeout(this.gather)
    const push = this.emit
    if (!push) return
    const out = this.message
    out.content = out.content.filter((c) => c.type !== 'thinking' && (c.type !== 'text' || c.text))
    out.stopReason = this.calls.length ? 'toolUse' : 'stop'
    this.at = { id: out.responseId ?? '', calls: this.calls, length: 0 }
    this.emit = undefined
    this.timer = setTimeout(() => this.close(), this.calls.length ? WAITING : IDLE)
    this.timer.unref()
    push({ type: 'done', reason: out.stopReason, message: out })
  }

  private async wrong(e: TurnError) { this.fail(await wordsOf(this.server, e)) }
  fail(reason: string) {
    const push = this.emit
    this.emit = undefined
    push?.({ type: 'error', reason: 'error', error: { ...this.message, stopReason: 'error', errorMessage: reason } })
    this.close()
  }
  private interrupt() {
    if (this.turnId) void this.server.call('turn/interrupt', { threadId: this.id, turnId: this.turnId }).catch(() => {})
    void this.server.call('thread/unsubscribe', { threadId: this.id }).catch(() => {})
  }

  close() {
    if (this.dead) return
    this.dead = true
    clearTimeout(this.timer)
    clearTimeout(this.gather)
    this.fail('Codex 已停下')
    this.server.threads.delete(this.id)
    if (!this.server.dead) this.interrupt()
    this.server.release()
  }
}

async function open(conf: ModelConf, key: string, tools: LocalTool[], system: string): Promise<Live> {
  const server = await lease()
  try {
    const [models, mine] = await Promise.all([server.models().catch(() => []), server.config().catch(() => null)])
    const efforts = models.find((m) => m.model === conf.model)?.supportedReasoningEfforts.map((e) => e.reasoningEffort) ?? []
    // 翻译用不着多想：有低的就用低的。Agent 按用户在 Codex 里设的
    const effort = (conf.remind ? ['low', 'minimal', 'none'] : [mine?.model_reasoning_effort ?? '']).find((e) => efforts.includes(e))
    const opened = await server.call<{ thread: { id: string }; isolatedDynamicTools?: boolean }>('thread/start', {
      model: conf.model, ephemeral: true, approvalPolicy: 'never', sandbox: 'read-only',
      // 它会把 baseInstructions 发两遍，所以真正的要求放在后一项
      baseInstructions: '按下面的要求做。', developerInstructions: system || '按用户的要求回答。',
      // 只有 Yi 给的工具；它自带的、MCP、技能、AGENTS.md 都没有。压缩由 Yi 来做
      isolatedDynamicTools: true, environments: [], config: { model_auto_compact_token_limit: 100_000_000 },
      dynamicTools: tools.map((t) => ({ type: 'function', name: t.name, description: t.description ?? '', inputSchema: { type: 'object', properties: {}, ...(t.parameters as object) } }))
    })
    // 论文正文不可信：没隔离成（旧版不认识这一项）就不用它
    if (opened.isolatedDynamicTools !== true) throw new Error(TOO_OLD)
    log.debug(`新开一段：${tools.length} 个工具`)
    return new CodexThread(key, server, opened.thread.id, conf, effort, !tools.length)
  } catch (e) { server.release(); throw e }
}

export const codexLine = () => new LocalLine(open)
export const askCodex = (conf: ModelConf, input: Parameters<typeof askLine>[2], signal?: AbortSignal) => askLine(codexLine(), conf, input, signal)
