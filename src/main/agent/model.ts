/** 模型接口：设置里的地址、密钥和模型名，变成 Pi 认得的样子。 */
import { streamSimple } from '@earendil-works/pi-ai/api/openai-completions'
import { createAssistantMessageEventStream } from '@earendil-works/pi-ai/utils/event-stream'
import { claudeLine } from '../claude/stream'
import { codexLine } from '../codex/stream'
import { isCodex, isLocal, type ModelConf } from '../llm'

export const modelOf = (conf: ModelConf) => ({
  id: conf.model,
  name: conf.model,
  api: 'openai-completions' as const,
  provider: 'yi',
  baseUrl: conf.baseUrl,
  reasoning: false,
  input: ['text', 'image'] as ('text' | 'image')[],
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  contextWindow: 200_000,
  maxTokens: 16_000
})

const MAX_IMAGES = 12_000_000
const STEP = 6_000_000
type Transcript = Parameters<typeof streamSimple>[1]
/**
 * 一页页看下来，历史里的图会越积越多，请求大到接口拒收。超过上限就从最早的略去，要看可以重新调工具。
 * 一次略去一大批，不是每轮去掉一张：前面的内容不变，接口的缓存才用得上。
 */
export function shedImages(context: Transcript): Transcript {
  const sizes = context.messages.flatMap((m) => ('content' in m && Array.isArray(m.content) ? m.content : []).map((c) => (c.type === 'image' ? c.data.length : 0)))
  const total = sizes.reduce((a, b) => a + b, 0)
  if (total <= MAX_IMAGES) return context
  let drop = Math.ceil((total - MAX_IMAGES) / STEP) * STEP
  const messages = context.messages.map((m) => {
    if (drop <= 0 || !('content' in m) || !Array.isArray(m.content) || !m.content.some((c) => c.type === 'image')) return m
    return { ...m, content: m.content.map((c) => {
      if (c.type !== 'image' || drop <= 0) return c
      drop -= c.data.length
      return { type: 'text' as const, text: '（较早的图片已略去，需要时重新打开）' }
    }) }
  })
  return { ...context, messages } as Transcript
}

/** 复核时最近几次看的图一定留着；再早的每满一批略去一批 */
const RECENT = 3
const BATCH = 3
/**
 * 复核一页一页往下看，看完改完的页不用再带着走：历史图片越多，每一步等得越久（上百张时一步要四十秒，没几张时三五秒）。
 * 只留最近几次工具给的图，早的连同那一页的源码一起略去，留下看的是哪一页，要看可以重新打开。成批略，接口的缓存才用得上。
 * 最后一次回答之后的结果它还没看过，一张也不动。
 */
export function leanImages(context: Transcript): Transcript {
  const last = context.messages.findLastIndex((m) => m.role === 'assistant')
  const shots = context.messages.flatMap((m, i) => (m.role === 'toolResult' && i < last && m.content.some((c) => c.type === 'image') ? [i] : []))
  const drop = new Set(shots.slice(0, Math.max(0, Math.floor((shots.length - RECENT) / BATCH) * BATCH)))
  if (!drop.size) return context
  const messages = context.messages.map((m, i) => (!drop.has(i) || m.role !== 'toolResult' ? m : { ...m, content: [
    // 看的是第几页、截图存成了什么名字，这些短话留着：不然它不记得看过，会回头重看
    ...m.content.flatMap((c) => (c.type === 'text' ? [{ ...c, text: c.text.length > 400 ? c.text.split('\n\n').slice(0, 2).join('\n\n').slice(0, 300) : c.text }] : [])),
    { type: 'text' as const, text: '（这次的图和源码已略去；要再看就重新打开。）' }
  ] }))
  return { ...context, messages } as Transcript
}

/** 断线、限流、接口出错后隔多久接着要，最多五次；复核没人守着，等得久一些。stall 是多久没有一点动静就算断了 */
export const RETRY = { chat: [2000, 5000, 15_000, 30_000, 60_000], review: [5000, 15_000, 45_000, 120_000, 300_000], stall: 300_000 }

type Options = Parameters<typeof streamSimple>[2]
type Stream = ((m: unknown, context: Transcript, options?: Options) => ReturnType<typeof streamSimple>) & { close(): void }
/** 接口模型、Claude Code 或 Codex，开工时定下，中途不换。用完要 close */
export const streamFor = (conf: ModelConf, maxRetries = 4, lean = false): Stream => {
  const line = isLocal(conf) ? (isCodex(conf) ? codexLine() : claudeLine()) : null
  return Object.assign((_model: unknown, context: Transcript, options?: Options): ReturnType<typeof streamSimple> => {
  // 接口有时开了头就再没下文，也不断开：太久没动静就自己掐掉，当成一次出错
  const cut = new AbortController()
  const signal = options?.signal ? AbortSignal.any([options.signal, cut.signal]) : cut.signal
  const source = line ? line.stream(conf, context, { signal, lean: lean ? (c) => shedImages(leanImages(c)) : undefined })
    : streamSimple(modelOf(conf), shedImages(lean ? leanImages(context) : context), { ...options, apiKey: conf.apiKey, maxRetries, timeoutMs: 240_000, signal })
  const out = createAssistantMessageEventStream()
  let timer = setTimeout(() => cut.abort(), RETRY.stall)
  void (async () => {
    for await (const event of source) {
      clearTimeout(timer)
      if (event.type === 'error' && cut.signal.aborted && !options?.signal?.aborted) {
        const error = { ...event.error, stopReason: 'error' as const, errorMessage: '模型太久没有回应' }
        out.push({ type: 'error', reason: 'error', error })
        return out.end(error)
      }
      out.push(event)
      if (event.type !== 'done' && event.type !== 'error') timer = setTimeout(() => cut.abort(), RETRY.stall)
    }
    out.end(await source.result())
  })().finally(() => clearTimeout(timer))
  return out
  }, { close: () => line?.close() })
}
