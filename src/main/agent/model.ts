/** 模型接口：设置里的地址、密钥和模型名，变成 Pi 认得的样子。 */
import { streamSimple } from '@earendil-works/pi-ai/api/openai-completions'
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

export const streamFor = (conf: ModelConf) => (m: unknown, context: Transcript, options?: Parameters<typeof streamSimple>[2]) =>
  streamSimple(m as ReturnType<typeof modelOf>, shedImages(context), { ...options, apiKey: conf.apiKey, maxRetries: 4, timeoutMs: 240_000 })
