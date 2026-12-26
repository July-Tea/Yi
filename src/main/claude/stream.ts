/** 把 Claude Code 当成一个模型来用：一段会话是一个进程，它只通过本机的 MCP 口子提出要用哪个工具、等结果。共用的规则见 local-line.ts。 */
import { spawn, type ChildProcess } from 'node:child_process'
import { randomBytes, timingSafeEqual } from 'node:crypto'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AssistantMessage, ToolCall, ToolResultMessage } from '@earendil-works/pi-ai'
import { OWN_MODEL, type ModelConf } from '../llm'
import { askLine, IDLE, LocalLine, WAITING, type Emit, type Given, type Live, type LocalTool } from '../local-line'
import { logger } from '../log'
import type { ClaudeLimit } from '@shared/types'
import { claudeBin, freshen, noteLimits, outWords, signIn, tightest, type SignIn } from './cli'

const log = logger('claude')
const PREFIX = 'mcp__yi__'
const alive = new Set<ClaudeProcess>()
/** 退出应用时一个都不留下 */
process.once('exit', () => { for (const p of [...alive]) p.close() })

type Raw = { type: string; subtype?: string; event?: any; message?: any; error?: string; is_error?: boolean; result?: string; rate_limit_info?: any; errors?: string[] }

/** 一个进程，和它连着的本机口子 */
class ClaudeProcess implements Live {
  private child?: ChildProcess
  private server?: Server
  private dir = mkdtempSync(join(tmpdir(), 'yi-claude-'))
  private readonly token = randomBytes(24).toString('hex')
  /** 它在等结果的工具 */
  private asking = new Map<string, (r: ToolResultMessage) => void>()
  private ready = new Map<string, ToolResultMessage>()
  private emit?: Emit
  private message!: AssistantMessage
  private args = new Map<number, string>()
  private refused = ''
  /** 是哪一项额度用完了 */
  private full?: ClaudeLimit
  private timer?: NodeJS.Timeout
  dead = false
  shots = 0
  at?: Live['at']

  constructor(readonly key: string, private tools: LocalTool[], private sign: SignIn, private remind = false) { alive.add(this) }

  async start(bin: string, model: string, system: string) {
    const args = [...this.sign.args, '--input-format', 'stream-json', '--include-partial-messages', ...(model === OWN_MODEL ? [] : ['--model', model])]
    // 说明和内容都不放在命令行上：别的程序看得到命令行
    writeFileSync(join(this.dir, 'system.txt'), system || '按用户的要求回答。', { mode: 0o600 })
    args.push('--system-prompt-file', join(this.dir, 'system.txt'))
    if (this.tools.length) {
      const port = await this.listen()
      writeFileSync(join(this.dir, 'mcp.json'), JSON.stringify({ mcpServers: { yi: { type: 'http', url: `http://127.0.0.1:${port}/`, headers: { authorization: `Bearer ${this.token}` } } } }), { mode: 0o600 })
      args.push('--mcp-config', join(this.dir, 'mcp.json'), '--allowedTools', 'mcp__yi')
    }
    if (this.dead) return
    const child = (this.child = spawn(bin, args, { cwd: this.dir, env: this.sign.env, stdio: ['pipe', 'pipe', 'pipe'] }))
    let buffer = ''
    child.stdout!.setEncoding('utf8').on('data', (d: string) => {
      buffer += d
      for (let i; (i = buffer.indexOf('\n')) >= 0; buffer = buffer.slice(i + 1)) {
        let m: Raw
        try { m = JSON.parse(buffer.slice(0, i)) } catch { continue }
        this.read(m)
      }
    })
    child.stderr!.resume() // 可能带着内容，不记
    child.stdin!.on('error', () => {})
    child.on('error', (e) => this.fail(`Claude Code 没能启动：${e.message}`))
    child.on('exit', (code) => { this.fail(`Claude Code 中途退出了（${code ?? '被结束'}）`); this.close() })
  }

  private listen(): Promise<number> {
    const secret = Buffer.from(`Bearer ${this.token}`)
    this.server = createServer((req, res) => {
      const given = Buffer.from(req.headers.authorization ?? '')
      if (given.length !== secret.length || !timingSafeEqual(given, secret)) return void res.writeHead(401).end()
      if (req.method !== 'POST') return void res.writeHead(405).end()
      const chunks: Buffer[] = []
      req.on('data', (d: Buffer) => chunks.push(d)).on('end', () => { try { this.serve(JSON.parse(Buffer.concat(chunks).toString('utf8')), res) } catch { res.writeHead(400).end() } })
    })
    this.server.requestTimeout = 0
    this.server.timeout = 0
    return new Promise((done, fail) => this.server!.once('error', fail).listen(0, '127.0.0.1', () => done((this.server!.address() as AddressInfo).port)))
  }

  private serve(m: { id?: unknown; method: string; params?: any }, res: ServerResponse) {
    if (m.id === undefined) return void res.writeHead(202).end()
    const send = (body: object) => { if (!res.writableEnded) res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ jsonrpc: '2.0', id: m.id, ...body })) }
    if (m.method === 'initialize') return send({ result: { protocolVersion: m.params?.protocolVersion ?? '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'yi', version: '1' } } })
    if (m.method === 'ping') return send({ result: {} })
    // 都标成只读，它才会把一步里的几个一起交过来；真正的先后由 Yi 自己排
    if (m.method === 'tools/list') return send({ result: { tools: this.tools.map((t) => ({ name: t.name, description: t.description ?? '', inputSchema: { type: 'object', properties: {}, ...(t.parameters as object) }, annotations: { readOnlyHint: true } })) } })
    if (m.method !== 'tools/call') return send({ error: { code: -32601, message: 'Method not found' } })
    const id = String(m.params?._meta?.['claudecode/toolUseId'] ?? '')
    const answer = (r: ToolResultMessage) => {
      this.shots += r.content.some((c) => c.type === 'image') ? 1 : 0
      send({ result: { content: r.content.length ? r.content.map((c) => (c.type === 'text' ? { type: 'text', text: c.text } : { type: 'image', data: c.data, mimeType: c.mimeType })) : [{ type: 'text', text: '（没有内容）' }], isError: r.isError } })
    }
    const early = this.ready.get(id)
    if (early) { this.ready.delete(id); answer(early) } else this.asking.set(id, answer)
  }

  step(emit: Emit, message: AssistantMessage, given: Given) {
    clearTimeout(this.timer)
    this.emit = emit
    this.message = message
    this.args.clear()
    this.at = undefined
    if (this.dead || !this.child) return this.fail('Claude Code 没能启动')
    if (given.blocks) this.child.stdin!.write(JSON.stringify({ type: 'user', message: { role: 'user', content: given.blocks } }) + '\n')
    for (const r of given.results ?? []) {
      const waiting = this.asking.get(r.toolCallId)
      if (waiting) { this.asking.delete(r.toolCallId); waiting(r) } else this.ready.set(r.toolCallId, r)
    }
  }

  private read(m: Raw) {
    if (m.type === 'rate_limit_event' && !this.sign.own) {
      noteLimits(m.rate_limit_info ?? {}, this.remind)
      if (m.rate_limit_info?.status === 'rejected') { this.refused = 'quota'; this.full = tightest() }
    }
    if (m.type === 'assistant' && m.error) this.refused = m.error
    if (m.type === 'result') {
      if (!this.emit) return
      if (this.sign.own) {
        // 用的是它自己配的接口：没有订阅额度这回事，照接口的说法讲；限流的话等一等再要
        const said = m.result || m.errors?.join('；') || this.refused || '没有给出回复'
        if (/authentication|oauth/i.test(this.refused)) return this.fail(`Claude Code 的接口不认它的密钥（401），请检查 Claude Code 里的接口设置：${said}`)
        return this.fail(`Claude Code 出错：${this.refused === 'rate_limit' && !/429/.test(said) ? '429 ' : this.refused === 'billing_error' && !/402/.test(said) ? '402 ' : ''}${said}`)
      }
      if (this.refused === 'quota' || this.refused === 'rate_limit' || this.refused === 'billing_error') return this.fail(`${outWords(this.full ?? tightest())}`)
      if (/authentication|oauth/i.test(this.refused)) return this.fail('Claude Code 没有登录。请在终端运行 claude 登录，再接着做')
      return this.fail(`Claude Code 出错：${m.result || m.errors?.join('；') || m.subtype || '没有给出回复'}`)
    }
    if (m.type !== 'stream_event') return
    const e = m.event
    // 没等我们就自己往下走了（工具参数它自己就判了不合格）：这一段对不上了，下一步另起一个
    if (!this.emit) { if (e.type === 'message_start') this.close(); return }
    const out = this.message
    const push = this.emit
    if (e.type === 'message_start') {
      out.responseId = e.message.id
      out.responseModel = e.message.model
      this.count(e.message.usage)
      push({ type: 'start', partial: out })
    }
    if (e.type === 'content_block_start') {
      const b = e.content_block
      if (b.type === 'text') { out.content[e.index] = { type: 'text', text: '' }; push({ type: 'text_start', contentIndex: e.index, partial: out }) }
      else if (b.type === 'tool_use') {
        out.content[e.index] = { type: 'toolCall', id: b.id, name: String(b.name).replace(PREFIX, ''), arguments: {} }
        this.args.set(e.index, '')
        push({ type: 'toolcall_start', contentIndex: e.index, partial: out })
      } else { out.content[e.index] = { type: 'thinking', thinking: '' }; push({ type: 'thinking_start', contentIndex: e.index, partial: out }) }
    }
    if (e.type === 'content_block_delta') {
      const c = out.content[e.index]
      if (c?.type === 'text' && e.delta.type === 'text_delta') { c.text += e.delta.text; push({ type: 'text_delta', contentIndex: e.index, delta: e.delta.text, partial: out }) }
      else if (c?.type === 'toolCall' && e.delta.type === 'input_json_delta') {
        const json = (this.args.get(e.index) ?? '') + e.delta.partial_json
        this.args.set(e.index, json)
        c.arguments = parsePartial(json, c.arguments)
        push({ type: 'toolcall_delta', contentIndex: e.index, delta: e.delta.partial_json, partial: out })
      } else if (c?.type === 'thinking') push({ type: 'thinking_delta', contentIndex: e.index, delta: '', partial: out }) // 想了什么不留，只当有动静
    }
    if (e.type === 'content_block_stop') {
      const c = out.content[e.index]
      if (c?.type === 'text') push({ type: 'text_end', contentIndex: e.index, content: c.text, partial: out })
      if (c?.type === 'toolCall') {
        try { c.arguments = JSON.parse(this.args.get(e.index) || '{}') } catch { /* 用已经认出的部分，工具会说缺什么 */ }
        push({ type: 'toolcall_end', contentIndex: e.index, toolCall: c, partial: out })
      }
      if (c?.type === 'thinking') push({ type: 'thinking_end', contentIndex: e.index, content: '', partial: out })
    }
    if (e.type === 'message_delta') { this.count(e.usage); out.rawStopReason = e.delta?.stop_reason ?? out.rawStopReason }
    if (e.type === 'message_stop') {
      out.content = out.content.filter((c) => c && c.type !== 'thinking' && (c.type !== 'text' || c.text))
      const calls = out.content.filter((c): c is ToolCall => c.type === 'toolCall').map((c) => c.id)
      out.stopReason = calls.length ? 'toolUse' : out.rawStopReason === 'max_tokens' ? 'length' : 'stop'
      if (out.rawStopReason === 'refusal') return this.fail('Claude Code 拒绝了这个请求')
      this.at = { id: out.responseId ?? '', calls, length: 0 }
      this.emit = undefined
      this.rest(calls.length ? WAITING : IDLE)
      push({ type: 'done', reason: out.stopReason, message: out })
    }
  }

  private count(u?: { input_tokens?: number; output_tokens?: number; cache_read_input_tokens?: number; cache_creation_input_tokens?: number }) {
    const usage = this.message.usage
    if (!u) return
    usage.input = u.input_tokens ?? usage.input
    usage.cacheRead = u.cache_read_input_tokens ?? usage.cacheRead
    usage.cacheWrite = u.cache_creation_input_tokens ?? usage.cacheWrite
    usage.output = u.output_tokens ?? usage.output
    usage.totalTokens = usage.input + usage.cacheRead + usage.cacheWrite + usage.output
  }

  private rest(wait: number) { clearTimeout(this.timer); this.timer = setTimeout(() => this.close(), wait); this.timer.unref() }

  private fail(reason: string) {
    const push = this.emit
    this.emit = undefined
    if (push) push({ type: 'error', reason: 'error', error: { ...this.message, content: this.message.content.filter(Boolean), stopReason: 'error', errorMessage: reason } })
    this.close()
  }

  close() {
    if (this.dead) return
    this.dead = true
    alive.delete(this)
    clearTimeout(this.timer)
    this.fail('Claude Code 已停下')
    this.child?.kill()
    this.server?.closeAllConnections()
    this.server?.close()
    rmSync(this.dir, { recursive: true, force: true })
  }
}

/** 参数还没写完时先认出能认的（界面要边写边看）；认不出就用上一次的 */
function parsePartial(json: string, before: ToolCall['arguments']): ToolCall['arguments'] {
  for (const tail of ['', '}', '"}', '\\"}', '"]}', '}]}', '"}]}']) try { return JSON.parse(json + tail) } catch { /* 换一种收尾 */ }
  return before
}

async function open(conf: ModelConf, key: string, tools: LocalTool[], system: string): Promise<Live> {
  const bin = await claudeBin()
  if (!bin) throw new Error('这台电脑上没有找到 Claude Code')
  const live = new ClaudeProcess(key, tools, await signIn(bin), conf.remind)
  await live.start(bin, conf.model, system)
  log.debug(`新开一段：${tools.length} 个工具`)
  return live
}

export const claudeLine = () => new LocalLine(open, (conf) => void freshen(conf.remind))
export const askClaude = (conf: ModelConf, input: Parameters<typeof askLine>[2], signal?: AbortSignal) => askLine(claudeLine(), conf, input, signal)
