/** 一次性 Agent 的接入，工具由调用方给定。没有 bash，读写限定在工作目录。 */
import type { AgentTool } from '@earendil-works/pi-agent-core'
import { createEditTool } from 'pi-tools/edit.js'
import { createReadTool } from 'pi-tools/read.js'
import { isAbsolute, join } from 'node:path'
import type { ModelConf } from '../llm'
import { retryWords } from '../reason'
import { runDurable } from './durable'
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
  /** 要知道工作副本在哪才能做的工具（渲染、派工、校验）：实际改的是哪一份，由运行器告诉它 */
  toolsFor?: (file: string) => AgentTool[]
  /** 一开始就定下 Goal，宣布完成才收工；不给就由模型自己决定要不要用 */
  goal?: boolean
  /** 同一份稿子上还可能有别的活（派工的要求不同）：放进来，免得当成同一件 */
  identity?: string
  /** 以前已经对照过的页：换人、补跑时不用再看 */
  seen?: number[]
  /** 它记下的疑问（工具往里加）；能接着做的运行器要一起存，接上时补回来 */
  asked?: { where: string; question: string }[]
  maxTurns: number
  timeoutMs: number
  signal: AbortSignal
  /** 模型开始思考（无参数）或开始调用某个工具 */
  onStep?: (tool?: string, args?: unknown) => void
  /** 接口断了，等一会儿接着做 */
  onRetry?: (said: string) => void
}

export interface RunResult {
  turns: number
  toolCalls: Record<string, number>
  /** 模型接口出错、超时或超轮数时给出原因 */
  stopped?: string
  /** 最后说的话 */
  reply?: string
}

export type Runner = (input: RunInput) => Promise<RunResult>

const allowedPath = (cwd: string, path: unknown, names: string[]) =>
  typeof path === 'string' && names.some((n) => path === n || path === `./${n}` || (isAbsolute(path) && path === join(cwd, n)))

/** read 只能读 readable，edit 只能改 editable。 */
export const guardPaths = (tools: AgentTool[], cwd: string, readable: string[], editable: string): AgentTool[] => tools.map((tool) => {
  if (tool.name !== 'read' && tool.name !== 'edit') return tool
  const names = tool.name === 'read' ? readable : [editable]
  return { ...tool, execute: async (id, args, signal, update) => {
    if (!allowedPath(cwd, (args as { path?: unknown }).path, names)) throw new Error(tool.name === 'read' ? `只能读取：${readable.join('、')}` : `只能修改 ${editable}`)
    return tool.execute(id, args, signal, update)
  } }
})

export const fileTools = (cwd: string) => [createReadTool(cwd) as AgentTool, createEditTool(cwd) as AgentTool]

/** 一次性的活：不落盘，做完就算 */
export const runAgent: Runner = async (input) => {
  const { cwd, signal } = input
  const timeout = AbortSignal.timeout(Math.min(input.timeoutMs, 2 ** 31 - 1))
  const counted: RunResult = { turns: 0, toolCalls: {} }
  try {
    const { turns, toolCalls, stopped, reply } = await runDurable({
      conf: input.conf, system: input.system, prompt: input.prompt, signal: AbortSignal.any([signal, timeout]),
      tools: guardPaths([...fileTools(cwd), ...(input.layout ? layoutTools(join(cwd, input.editable)) : []), ...input.tools, ...(input.toolsFor?.(join(cwd, input.editable)) ?? [])], cwd, input.readable, input.editable),
      maxTurns: Number.isSafeInteger(input.maxTurns) && input.maxTurns < Number.MAX_SAFE_INTEGER ? input.maxTurns : undefined,
      onEvent: (event) => {
        if (event.type === 'turn_start') { counted.turns++; input.onStep?.() }
        if (event.type === 'tool_start') input.onStep?.(event.name, event.args)
        if (event.type === 'retry') input.onRetry?.(retryWords(event.reason, event.wait, event.attempt, event.max))
        if (event.type === 'tool_end') counted.toolCalls[event.name] = (counted.toolCalls[event.name] ?? 0) + 1
      }
    })
    return { turns, toolCalls, reply, ...(stopped ? { stopped } : {}) }
  } catch (e) {
    signal.throwIfAborted()
    if (timeout.aborted) return { ...counted, stopped: '超时' }
    throw e
  }
}
