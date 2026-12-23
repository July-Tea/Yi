/** Pi Agent 的最小接入：只有循环和模型接口，工具由调用方给定。没有 bash，读写限定在工作目录。 */
import { Agent, type AgentTool } from '@earendil-works/pi-agent-core'
import { streamSimple } from '@earendil-works/pi-ai/api/openai-completions'
import { createEditTool } from 'pi-tools/edit.js'
import { createReadTool } from 'pi-tools/read.js'
import { isAbsolute, join } from 'node:path'
import type { ModelConf } from '../llm'
import { modelError } from '../reason'
import { layoutTools } from './layout-tools'

export type { AgentTool }

export interface RunInput {
  conf: ModelConf
  system: string
  prompt: string
  /** 工作目录；read 只能读这里的 readable，edit 只能改 editable */
  cwd: string
  readable: string[]
  editable: string
  tools: AgentTool[]
  /** 带上排版面的工具，改的是 editable 那一份 */
  layout?: boolean
  maxTurns: number
  timeoutMs: number
  signal: AbortSignal
  /** 模型开始思考（无参数）或开始调用某个工具 */
  onStep?: (tool?: string, args?: unknown) => void
}

export interface RunResult {
  turns: number
  toolCalls: Record<string, number>
  /** 模型接口出错、超时或超轮数时给出原因 */
  stopped?: string
}

export type Runner = (input: RunInput) => Promise<RunResult>

const allowedPath = (cwd: string, path: unknown, names: string[]) =>
  typeof path === 'string' && names.some((n) => path === n || path === `./${n}` || (isAbsolute(path) && path === join(cwd, n)))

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

/** read 只能读 readable，edit 只能改 editable。 */
export const pathGuard = (cwd: string, readable: string[], editable: string): NonNullable<Agent['beforeToolCall']> => async ({ toolCall, args }) => {
  const path = (args as { path?: unknown }).path
  if (toolCall.name === 'read' && !allowedPath(cwd, path, readable)) return { block: true, reason: `只能读取：${readable.join('、')}` }
  if (toolCall.name === 'edit' && !allowedPath(cwd, path, [editable])) return { block: true, reason: `只能修改 ${editable}` }
  return undefined
}

export const fileTools = (cwd: string) => [createReadTool(cwd) as AgentTool, createEditTool(cwd) as AgentTool]

export const runAgent: Runner = async (input) => {
  const { conf, cwd, signal } = input
  const result: RunResult = { turns: 0, toolCalls: {} }
  const model = modelOf(conf)
  const agent = new Agent({
    initialState: { systemPrompt: input.system, model, tools: [...fileTools(cwd), ...(input.layout ? layoutTools(join(cwd, input.editable)) : []), ...input.tools] },
    streamFn: streamFor(conf),
    finishTurn: () => {
      if (result.turns + 1 < input.maxTurns) return undefined
      result.stopped = `超过 ${input.maxTurns} 轮`
      return { action: 'end' }
    }
  })
  agent.beforeToolCall = pathGuard(cwd, input.readable, input.editable)
  agent.subscribe((event) => {
    if (event.type === 'turn_start') input.onStep?.()
    if (event.type === 'tool_execution_start') input.onStep?.(event.toolName, event.args)
    if (event.type === 'tool_execution_end') result.toolCalls[event.toolName] = (result.toolCalls[event.toolName] ?? 0) + 1
    if (event.type !== 'turn_end') return
    result.turns++
    const message = event.message as { stopReason?: string; errorMessage?: string }
    if (message.stopReason === 'error') result.stopped = modelError(message.errorMessage ?? '')
  })
  const abort = () => agent.abort()
  const timer = setTimeout(() => {
    result.stopped = '超时'
    agent.abort()
  }, input.timeoutMs)
  signal.addEventListener('abort', abort)
  try {
    signal.throwIfAborted()
    await agent.prompt(input.prompt)
  } finally {
    clearTimeout(timer)
    signal.removeEventListener('abort', abort)
  }
  signal.throwIfAborted()
  return result
}
