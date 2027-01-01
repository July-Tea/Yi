/** 模型接口：设置里的地址、密钥和模型名，变成 Pi 认得的样子。 */
import { streamSimple } from '@earendil-works/pi-ai/api/openai-completions'
import { createAssistantMessageEventStream } from '@earendil-works/pi-ai/utils/event-stream'
import type { ModelConf } from '../llm'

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

/**
 * 最近几次看的图一定留着；再早的每满一批略去一批。
 * 略一次，后面的缓存就全作废，要按原价重发，所以一批要大：带着旧图走几步只按缓存价算，便宜得多。
 * 再大就会顶到压缩对话的线。
 */
const RECENT = 6
const BATCH = 18
/** 和略去的图同时期的工具输出，长过这么多就只留开头 */
const LONG = 2000
/**
 * 复核一页一页往下看，看完改完的页不用再带着走：历史图片越多，每一步等得越久（上百张时一步要四十秒，没几张时三五秒）。
 * 只留最近几次工具给的图，早的连同那一页的源码一起略去，留下看的是哪一页，要看可以重新打开。成批略，接口的缓存才用得上。
 * 最后一次回答之后的结果它还没看过，一张也不动。比略去的图更早的长输出（倒出来的全文之类）一起截短，反正缓存已经断在这里。
 */
export function leanImages(context: Transcript): Transcript {
  const last = context.messages.findLastIndex((m) => m.role === 'assistant')
  const shots = context.messages.flatMap((m, i) => (m.role === 'toolResult' && i < last && m.content.some((c) => c.type === 'image') ? [i] : []))
  const drop = new Set(shots.slice(0, Math.max(0, Math.floor((shots.length - RECENT) / BATCH) * BATCH)))
  if (!drop.size) return context
  const edge = Math.max(...drop)
  const brief = (t: string) => (t.length > LONG ? t.slice(0, 600) + '\n（较早的输出，后面的已略去；需要就重新读。）' : t)
  const messages = context.messages.map((m, i) => (m.role !== 'toolResult' || i > edge ? m : !drop.has(i) ? { ...m, content: m.content.map((c) => (c.type === 'text' ? { ...c, text: brief(c.text) } : c)) } : { ...m, content: [
    // 看的是第几页、截图存成了什么名字，这些短话留着：不然它不记得看过，会回头重看
    ...m.content.flatMap((c) => (c.type === 'text' ? [{ ...c, text: c.text.length > 400 ? c.text.split('\n\n').slice(0, 2).join('\n\n').slice(0, 300) : c.text }] : [])),
    { type: 'text' as const, text: '（这次的图和源码已略去；要再看就重新打开。）' }
  ] }))
  return { ...context, messages } as Transcript
}

/** 断线、限流、接口出错后隔多久接着要，最多五次；复核没人守着，等得久一些。stall 是多久没有一点动静就算断了 */
export const RETRY = { chat: [2000, 5000, 15_000, 30_000, 60_000], review: [5000, 15_000, 45_000, 120_000, 300_000], stall: 300_000 }

type Options = Parameters<typeof streamSimple>[2]
/** 开工时定下用哪个模型，中途不换 */
export const streamFor = (conf: ModelConf, maxRetries = 4, lean = false) => (_model: unknown, context: Transcript, options?: Options): ReturnType<typeof streamSimple> => {
  // 接口有时开了头就再没下文，也不断开：太久没动静就自己掐掉，当成一次出错
  const cut = new AbortController()
  const signal = options?.signal ? AbortSignal.any([options.signal, cut.signal]) : cut.signal
  const source = streamSimple(modelOf(conf), shedImages(lean ? leanImages(context) : context), { ...options, apiKey: conf.apiKey, maxRetries, timeoutMs: 240_000, signal })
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
}
