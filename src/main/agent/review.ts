/**
 * 复核阶段：几个 Agent 并行各管一段，再由一个终审 Agent 看全篇。
 * 每个 Agent 只改自己那份文件；改完过不了护栏就退回改前版本，所以复核最坏的结果是“没改”。
 */
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { AgentActivity } from '@shared/types'
import type { ModelConf } from '../llm'
import { logger } from '../log'
import { formatProblems, gate, splitParts } from './check'
import { FINAL_SYSTEM, PART_SYSTEM } from './prompt'
import type { AgentTool, Runner } from './run'

const log = logger('agent')

export interface PageSource {
  pages: number
  text(n: number): Promise<string>
  /** data:image/...;base64,… */
  image(n: number, width?: number): Promise<string>
}

export interface ReviewOptions {
  conf: ModelConf
  run: Runner
  pdf: PageSource
  /** 原始提取稿：补回内容的依据 */
  raw: string
  workdir: string
  signal: AbortSignal
  concurrency?: number
  onProgress?: (done: number, total: number, agents: AgentActivity[]) => void
}

export interface AgentStat {
  name: string
  turns: number
  toolCalls: Record<string, number>
  accepted: boolean
  stopped?: string
  /** 被退回的原因条数 */
  rejected?: number
}

const text = (t: string) => ({ content: [{ type: 'text' as const, text: t }], details: {} })

function pageTools(pdf: PageSource, cache: Map<number, Promise<string>>): AgentTool[] {
  const pageText = (n: number) => cache.get(n) ?? cache.set(n, pdf.text(n)).get(n)!
  const squash = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '')
  return [
    {
      name: 'find_page',
      label: '查页码',
      description: '按原文里的一小段文字查它在 PDF 第几页',
      parameters: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] },
      execute: async (_id, params) => {
        const needle = squash(String((params as { text: string }).text)).slice(0, 60)
        const hits: number[] = []
        if (needle.length >= 8) for (let n = 1; n <= pdf.pages; n++) if (squash(await pageText(n)).includes(needle)) hits.push(n)
        return text(hits.length ? `第 ${hits.join('、')} 页` : `没找到（全文共 ${pdf.pages} 页，扫描件没有文本层）`)
      }
    },
    {
      name: 'view_page',
      label: '看页面',
      description: `查看 PDF 某一页的图片（1–${pdf.pages}）`,
      parameters: { type: 'object', properties: { n: { type: 'integer' } }, required: ['n'] },
      execute: async (_id, params) => {
        const n = Number((params as { n: number }).n)
        if (!Number.isInteger(n) || n < 1 || n > pdf.pages) throw new Error(`页码应在 1–${pdf.pages}`)
        const m = /^data:([^;]+);base64,(.*)$/s.exec(await pdf.image(n))
        if (!m) throw new Error('页面图片渲染失败')
        return { content: [{ type: 'image' as const, data: m[2], mimeType: m[1] }], details: {} }
      }
    }
  ]
}

/** 给界面看的一句话；只带页码和次数。 */
export function describeStep(tool?: string, args?: unknown): string {
  const a = (args ?? {}) as { n?: number; edits?: unknown[] }
  if (tool === 'read') return '阅读稿子'
  if (tool === 'edit') return `修改 ${a.edits?.length ?? 1} 处`
  if (tool === 'find_page') return '查找对应页码'
  if (tool === 'view_page') return `查看第 ${a.n} 页`
  if (tool === 'check') return '自检'
  return '思考中'
}

function checkTool(file: string, problems: (current: string) => string[]): AgentTool {
  return {
    name: 'check',
    label: '校验',
    description: '检查当前文件还有哪些问题',
    parameters: { type: 'object', properties: {} },
    execute: async () => {
      const list = problems(await readFile(file, 'utf8'))
      return text(list.length ? `未通过：\n- ${list.join('\n- ')}` : '通过')
    }
  }
}

export async function reviewWithAgents(markdown: string, opt: ReviewOptions): Promise<{ markdown: string; agents: AgentStat[] }> {
  const { raw, workdir, signal } = opt
  const parts = splitParts(markdown)
  await rm(workdir, { recursive: true, force: true })
  await mkdir(workdir, { recursive: true })
  await writeFile(join(workdir, 'raw.md'), raw, 'utf8')
  const tools = pageTools(opt.pdf, new Map())
  const agents: AgentStat[] = []
  const total = parts.length + 1
  let done = 0
  const activity: AgentActivity[] = []
  const report = () => opt.onProgress?.(done, total, activity.map((a) => ({ ...a })))
  report()

  const work = async (name: string, system: string, before: string, problems: (current: string) => string[], extra: { readable: string[]; maxTurns: number }): Promise<string> => {
    const file = join(workdir, name)
    await writeFile(file, before, 'utf8')
    const live: AgentActivity = { name: name === 'full.md' ? '终审' : `第 ${Number(/\d+/.exec(name)![0])} 部分`, doing: '思考中' }
    activity.push(live)
    report()
    const t = Date.now()
    let stat: AgentStat
    let out = before
    try {
      const r = await opt.run({
        conf: opt.conf,
        system,
        prompt: `请复核 ${name}。`,
        cwd: workdir,
        readable: [name, ...extra.readable],
        editable: name,
        tools: [...tools, checkTool(file, problems)],
        maxTurns: extra.maxTurns,
        timeoutMs: 15 * 60_000,
        signal,
        onStep: (tool, args) => {
          live.doing = describeStep(tool, args)
          report()
        }
      })
      let after = await readFile(file, 'utf8')
      // 分段文件末尾的空行是拼接需要的。
      const tail = /\n*$/.exec(before)![0]
      after = after.replace(/\n*$/, '') + tail
      const lost = gate(before, after, raw)
      const worse = formatProblems(after, raw).length > formatProblems(before, raw).length
      const accepted = !lost.length && !(name === 'full.md' && worse)
      if (accepted) out = after
      stat = { name, turns: r.turns, toolCalls: r.toolCalls, accepted, stopped: r.stopped, ...(accepted ? {} : { rejected: lost.length || 1 }) }
    } catch (e) {
      if (signal.aborted) throw e
      stat = { name, turns: 0, toolCalls: {}, accepted: false, stopped: e instanceof Error ? e.message.slice(0, 120) : String(e) }
    }
    agents.push(stat)
    log.info(`${name}：${stat.turns} 轮，工具 ${JSON.stringify(stat.toolCalls)}，${stat.accepted ? '采纳' : '退回'}${stat.stopped ? '，' + stat.stopped : ''}，${Date.now() - t}ms`)
    done++
    Object.assign(live, { done: true, doing: !stat.accepted ? '未采纳，保留原稿' : stat.toolCalls.edit ? `完成，改了 ${stat.toolCalls.edit} 次` : '完成，无需修改' })
    report()
    return out
  }

  const results = parts.slice()
  let next = 0
  const lane = async () => {
    while (next < parts.length) {
      const i = next++
      results[i] = await work(`part-${String(i + 1).padStart(2, '0')}.md`, PART_SYSTEM, parts[i], (current) => gate(parts[i], current, raw), { readable: [], maxTurns: 20 })
    }
  }
  await Promise.all(Array.from({ length: Math.min(opt.concurrency ?? 3, parts.length) }, lane))

  const joined = results.join('')
  const final = await work('full.md', FINAL_SYSTEM, joined, (current) => [...gate(joined, current, raw), ...formatProblems(current, raw)], { readable: ['raw.md'], maxTurns: 30 })
  await rm(workdir, { recursive: true, force: true })
  return { markdown: final, agents }
}
