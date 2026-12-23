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

export const streamFor = (conf: ModelConf) => (m: unknown, context: Parameters<typeof streamSimple>[1], options?: Parameters<typeof streamSimple>[2]) =>
  streamSimple(m as ReturnType<typeof modelOf>, context, { ...options, apiKey: conf.apiKey, maxRetries: 4, timeoutMs: 240_000 })
