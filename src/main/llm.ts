/** 模型客户端：OpenAI 兼容接口。统一处理缓存、瞬时错误重试、参数兼容与视觉输入。 */
import OpenAI from 'openai'
import { createHash } from 'node:crypto'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { logger, ms } from './log'
import { canRetry } from './reason'

const log = logger('llm')

export interface ModelConf {
  baseUrl: string
  model: string
  apiKey: string
  /** 清洗、翻译：Claude Code、Codex 的额度剩得不多时提醒用户 */
  remind?: boolean
}

/** 接口地址写成这个，就是用本机的 Claude Code */
export const CLAUDE = 'claude-code'
export const isClaude = (c: ModelConf) => c.baseUrl === CLAUDE
/** 模型名写成这个：不指定，用 Claude Code 自己设的那个（三方接口的模型名五花八门） */
export const OWN_MODEL = 'default'
/** 同样，用本机的 Codex */
export const CODEX = 'codex'
export const isCodex = (c: ModelConf) => c.baseUrl === CODEX
/** 不走接口，由本机的程序来答 */
export const isLocal = (c: ModelConf) => isClaude(c) || isCodex(c)

export type LlmErrorKind = 'length' | 'empty' | 'timeout' | 'http'

export class LlmError extends Error {
  constructor(
    message: string,
    readonly kind: LlmErrorKind,
    readonly status?: number
  ) {
    super(message)
  }
}

export interface ChatInput {
  system: string
  user: string
  /** data: URL 形式的图片，随用户消息一起发送（视觉复核用） */
  images?: string[]
  maxTokens?: number
  /** 只用于日志，标明这次调用在做什么 */
  tag?: string
}

export interface LlmOptions {
  cacheDir?: string
  signal?: AbortSignal
  timeoutMs?: number
  /** 瞬时错误的重试间隔（测试里调小） */
  backoffMs?: number[]
  /** 这些模型以前答过同样的问题，也直接用（中途换了模型，不用重来） */
  also?: ModelConf[]
}

const sleep = (t: number, signal?: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason)
    const timer = setTimeout(resolve, t)
    signal?.addEventListener('abort', () => (clearTimeout(timer), reject(signal.reason)), { once: true })
  })

const transient = (e: unknown) => {
  const status = (e as { status?: number }).status
  if (status === undefined) return !(e instanceof LlmError) // 网络错误、超时
  return status === 408 || status === 409 || status === 429 || status >= 500
}

export const configured = (c: Partial<ModelConf> | undefined): c is ModelConf => !!(c && c.apiKey && c.baseUrl && c.model)

/** 用 Claude Code 或 Codex 答一次，包成和接口一样的回复 */
export async function viaLocal(conf: ModelConf, input: Pick<ChatInput, 'system' | 'user' | 'images'>, signal?: AbortSignal, timeoutMs = 300_000): Promise<OpenAI.ChatCompletion> {
  const ask = isClaude(conf) ? (await import('./claude/stream')).askClaude : (await import('./codex/stream')).askCodex
  const timeout = AbortSignal.timeout(timeoutMs)
  try {
    const r = await ask(conf, input, signal ? AbortSignal.any([signal, timeout]) : timeout)
    return { choices: [{ index: 0, finish_reason: r.stop, message: { role: 'assistant', content: r.text } }], usage: { prompt_tokens: r.input, completion_tokens: r.output, total_tokens: r.input + r.output } } as unknown as OpenAI.ChatCompletion
  } catch (e) {
    signal?.throwIfAborted()
    // 没登录、额度用完，再试也没用
    const reason = timeout.aborted ? '模型太久没有回应' : e instanceof Error ? e.message : String(e)
    throw Object.assign(new Error(reason), { status: canRetry(reason) ? 503 : 401 })
  }
}

export class Llm {
  private clients = new Map<string, OpenAI>()
  /** 接口拒绝过的可选参数，之后的请求不再带 */
  private dropped = new Set<string>()
  /** 最近一次成功回复实际用掉的输出 token（含思考）；接口没给就是 undefined */
  outputTokens?: number

  constructor(
    readonly conf: ModelConf,
    private opt: LlmOptions = {}
  ) {}
  private client({ apiKey, baseUrl }: ModelConf): OpenAI {
    const key = baseUrl + '\0' + apiKey
    let client = this.clients.get(key)
    if (!client) this.clients.set(key, client = new OpenAI({ apiKey, baseURL: baseUrl, maxRetries: 0, timeout: this.opt.timeoutMs ?? 180_000 }))
    return client
  }

  private extra(conf: ModelConf): Record<string, unknown> {
    try {
      if (new URL(conf.baseUrl).hostname === 'api.deepseek.com') return { thinking: { type: 'disabled' } }
    } catch {
      /* 非法地址交给请求报错 */
    }
    return {}
  }

  async chat(input: ChatInput): Promise<string> {
    const conf = this.conf
    const { model, baseUrl } = conf
    const { cacheDir, signal } = this.opt
    const maxTokens = input.maxTokens ?? 8000
    const extra = this.extra(conf)
    const imageHashes = (input.images ?? []).map((i) => createHash('sha256').update(i).digest('hex').slice(0, 16))
    const keyOf = (c: ModelConf) => createHash('sha256').update(JSON.stringify([c.baseUrl, c.model, maxTokens, 0, this.extra(c), input.system, input.user, imageHashes])).digest('hex')
    const key = keyOf(conf)
    let cachePath: string | undefined
    if (cacheDir) {
      cachePath = join(cacheDir, key + '.md')
      await mkdir(cacheDir, { recursive: true })
      for (const k of [key, ...(this.opt.also ?? []).map(keyOf)]) try {
        const file = join(cacheDir, k + '.md')
        const hit = await readFile(file, 'utf8') // 复用已完成请求
        // 用量也要还原：分块大小依赖它，断点续跑时才能切出同样的块、继续命中缓存
        this.outputTokens = await readFile(file.replace(/\.md$/, '.response.json'), 'utf8').then((t) => JSON.parse(t).usage?.completion_tokens, () => undefined)
        log.debug(`缓存命中 ${k.slice(0, 8)}${input.tag ? ' ' + input.tag : ''}（${hit.length} 字符）`)
        return hit
      } catch {
        /* 未命中 */
      }
    }

    const content: OpenAI.ChatCompletionContentPart[] | string = input.images?.length
      ? [{ type: 'text', text: input.user }, ...input.images.map((url) => ({ type: 'image_url' as const, image_url: { url } }))]
      : input.user
    const build = () => {
      const body: Record<string, unknown> = {
        model,
        messages: [
          { role: 'system', content: input.system },
          { role: 'user', content }
        ],
        ...extra
      }
      if (!this.dropped.has('temperature')) body.temperature = 0
      body[this.dropped.has('max_tokens') ? 'max_completion_tokens' : 'max_tokens'] = maxTokens
      return body as unknown as OpenAI.ChatCompletionCreateParamsNonStreaming
    }
    if (cachePath) {
      // 请求体里的图片只记哈希，避免缓存目录被 base64 撑大。
      const shown = { ...build(), messages: [{ role: 'system', content: input.system }, { role: 'user', content: input.user }], images: imageHashes }
      await writeFile(cachePath.replace(/\.md$/, '.request.json'), JSON.stringify(shown, null, 2), 'utf8')
    }

    const backoff = this.opt.backoffMs ?? [2000, 5000, 15_000, 30_000, 60_000]
    let response: OpenAI.ChatCompletion | undefined
    for (let attempt = 0; ; attempt++) {
      const t = performance.now()
      try {
        response = isLocal(conf) ? await viaLocal(conf, input, signal, this.opt.timeoutMs) : await this.client(conf).chat.completions.create(build(), { signal })
        log.info(`模型响应 ${ms(t)}ms ${input.tag ?? ''} finish=${response.choices[0]?.finish_reason} tokens=${response.usage?.prompt_tokens ?? '?'}+${response.usage?.completion_tokens ?? '?'} 输入${input.user.length}字符${input.images?.length ? ` 图${input.images.length}` : ''}`)
        break
      } catch (e) {
        if (signal?.aborted) throw e
        const status = (e as { status?: number }).status
        const message = e instanceof Error ? e.message : String(e)
        // 个别模型不接受 temperature / max_tokens：去掉或改名后原地重发，不计重试次数。
        if (status === 400) {
          if (/temperature/i.test(message) && !this.dropped.has('temperature')) {
            this.dropped.add('temperature')
            log.warn('接口不接受 temperature，之后不再发送')
            attempt--
            continue
          }
          if (/max_tokens|max_completion_tokens/i.test(message) && !this.dropped.has('max_tokens')) {
            this.dropped.add('max_tokens')
            log.warn('接口要求 max_completion_tokens，已切换')
            attempt--
            continue
          }
        }
        // 网关代理超时（Cloudflare 524/504）：同一个请求再发一次多半还是超时，只补一次就交给调用方把请求拆小。
        if ((status === 524 || status === 504) && attempt >= 1) {
          log.error(`模型请求超时 ${ms(t)}ms status=${status} ${input.tag ?? ''}`)
          throw new LlmError('模型响应超时：' + message.slice(0, 120), 'timeout', status)
        }
        if (!transient(e) || attempt >= backoff.length) {
          log.error(`模型请求失败 ${ms(t)}ms status=${status ?? '-'} ${input.tag ?? ''}: ${message}`)
          throw e
        }
        log.warn(`模型请求失败（第 ${attempt + 1} 次，status=${status ?? '网络'}），${backoff[attempt]}ms 后重试: ${message}`)
        await sleep(backoff[attempt], signal)
      }
    }
    if (cachePath) await writeFile(cachePath.replace(/\.md$/, '.response.json'), JSON.stringify(response, null, 2), 'utf8')
    const choice = response.choices[0]
    if (choice.finish_reason !== 'stop') {
      log.error(`输出未完整结束 finish_reason=${choice.finish_reason} ${input.tag ?? ''}`)
      throw new LlmError(`模型未完整结束输出（finish_reason=${choice.finish_reason}）`, 'length')
    }
    const result = choice.message.content?.trim()
    if (!result) throw new LlmError('模型返回空内容', 'empty')
    this.outputTokens = response.usage?.completion_tokens
    if (cachePath) {
      await writeFile(cachePath + '.tmp', result, 'utf8')
      await rename(cachePath + '.tmp', cachePath)
    }
    return result
  }
}

/** 从模型回复里取出 JSON（容忍代码围栏与前后说明文字）。 */
export function parseJson<T>(text: string): T {
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(text)
  const body = (fenced ? fenced[1] : text).trim()
  const start = body.search(/[[{]/)
  if (start < 0) throw new Error('回复中没有 JSON')
  const open = body[start]
  const end = body.lastIndexOf(open === '{' ? '}' : ']')
  if (end <= start) throw new Error('JSON 不完整')
  return JSON.parse(body.slice(start, end + 1)) as T
}
