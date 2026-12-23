/**
 * 复核阶段：几个 Agent 并行各管一段，再由一个终审 Agent 看全篇。
 * 每个 Agent 只改自己那份文件；改完过不了护栏就退回改前版本，所以复核最坏的结果是“没改”。
 */
import { MODEL_ERROR, reasonOf } from '../reason'
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { AgentActivity, ReviewQuestion } from '@shared/types'
import type { ModelConf } from '../llm'
import { logger } from '../log'
import { splitParagraphs } from '@shared/paragraphs'
import { mergeQuestions } from '@shared/questions'
import { tokens } from '../verify'
import { formatProblems, gate, splitParts } from './check'
import { FINAL_GOAL, FINAL_SYSTEM, PART_SYSTEM } from './prompt'
import type { AgentTool, Runner } from './run'

const log = logger('agent')

export interface PageSource {
  pages: number
  text(n: number): Promise<string>
  /** data:image/...;base64,… */
  image(n: number, width?: number): Promise<string>
  /** 用到时才打开的 PDF：先等它开好，pages 才有数 */
  ready?(): Promise<unknown>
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
  /** 用户偏好（已拼好的提示词片段），追加在各 Agent 的系统提示词后 */
  preferences?: string
  /** 终审前看一遍版面：哪些图表在原页上是并排的，返回附在任务后面的话 */
  layoutHints?: (markdown: string) => Promise<string>
  /** 上次没跑成的部分；给了就只补跑它们，再终审全篇 */
  resume?: Pending
  /** 临时错误的重试间隔（测试里调小） */
  retryDelays?: number[]
  /** 工作流的挂起原因也属于未完成。 */
  strictCompletion?: boolean
  onProgress?: (done: number, total: number, agents: AgentActivity[]) => void
}

export interface AgentStat {
  name: string
  turns: number
  toolCalls: Record<string, number>
  accepted: boolean
  /** 接口出错或超时：这个 Agent 没有完成复核 */
  failed?: boolean
  stopped?: string
  /** 被退回的原因条数 */
  rejected?: number
}

/** 复核里没跑成的部分，存在文档文件夹里供下次补跑。 */
export interface Pending {
  /** 整次复核的 Agent 总数（分段 + 终审） */
  total: number
  parts: { n: number; text: string }[]
  final: boolean
}


/** 拿不准的地方：保持原样，记下来留给用户。写进 asked，由调用方决定是否采用。 */
export function uncertainTool(asked: ReviewQuestion[]): AgentTool {
  return {
    name: 'uncertain',
    label: '记下疑问',
    description: '拿不准、保持原样的地方，记下来留给用户决定。where 填稿子里相关的一小段原文（原样摘抄，用来定位，不要太长），question 用一句话说清楚你拿不准什么。',
    parameters: { type: 'object', properties: { where: { type: 'string' }, question: { type: 'string' } }, required: ['where', 'question'] },
    execute: async (_id, params) => {
      const { where, question } = params as { where?: unknown; question?: unknown }
      const w = String(where ?? '').replace(/\s+/g, ' ').trim()
      const q = String(question ?? '').replace(/\s+/g, ' ').trim()
      if (!w || !q) return text('where 和 question 都要填。')
      if (asked.some((a) => a.where === w)) return text('这一处已经记过了。')
      asked.push({ where: w, question: q })
      return text('已记下，保持原样即可。')
    }
  }
}

/** 证书、密钥、请求本身不对这类错误，重试也没用。 */
const PERMANENT = /certificate|altnames|self.signed|\b(400|401|403|404)\b|unauthori|forbidden|api.?key|quota|insufficient/i

interface Segment {
  text: string
  /** 要复核的部分编号；空表示原样保留 */
  n?: number
}

/**
 * 在现在的文档里找回上次没跑成的几部分，把全文切成「保留 / 补跑」相间的段。
 * 对不上（那几段后来改动较大）返回 null，由调用方整篇重跑。
 */
export function resumeSegments(markdown: string, failed: Pending['parts']): Segment[] | null {
  const paras = splitParagraphs(markdown)
  const sets = paras.map((p) => new Set(tokens(p)))
  const out: Segment[] = []
  let done = 0
  const push = (from: number, to: number, n?: number) => {
    if (to > from) out.push({ text: paras.slice(from, to).join('\n\n') + (to === paras.length ? '\n' : '\n\n'), n })
  }
  for (const part of [...failed].sort((a, b) => a.n - b.n)) {
    const wanted = splitParagraphs(part.text)
    const long = wanted.filter((p) => tokens(p).length >= 5)
    const hits: number[] = []
    let cursor = done
    for (const p of long) {
      const t = tokens(p)
      let j = paras.indexOf(p, cursor)
      if (j < 0) j = sets.findIndex((s, i) => i >= cursor && t.filter((x) => s.has(x)).length / t.length >= 0.7)
      if (j >= 0) (hits.push(j), (cursor = j))
    }
    if (!long.length || hits.length < long.length * 0.8) return null
    let from = hits[0]
    let to = hits[hits.length - 1] + 1
    // 两头的标题、图片等短段落一并带上
    while (from > done && wanted.includes(paras[from - 1])) from--
    while (to < paras.length && wanted.includes(paras[to])) to++
    if (to - from > wanted.length * 1.3 + 2) return null
    push(done, from)
    push(from, to, part.n)
    done = to
  }
  push(done, paras.length)
  return out
}

const text = (t: string) => ({ content: [{ type: 'text' as const, text: t }], details: {} })

const sleep = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    if (signal.aborted) return reject(signal.reason)
    const done = () => (clearTimeout(timer), reject(signal.reason))
    const timer = setTimeout(() => (signal.removeEventListener('abort', done), resolve()), ms)
    signal.addEventListener('abort', done, { once: true })
  })

export function pageTools(pdf: PageSource, cache: Map<number, Promise<string>>): AgentTool[] {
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
        await pdf.ready?.()
        if (needle.length >= 8) for (let n = 1; n <= pdf.pages; n++) if (squash(await pageText(n)).includes(needle)) hits.push(n)
        return text(hits.length ? `第 ${hits.join('、')} 页` : `没找到（全文共 ${pdf.pages} 页，扫描件没有文本层）`)
      }
    },
    {
      name: 'view_page',
      label: '看页面',
      description: pdf.pages ? `查看 PDF 某一页的图片（1–${pdf.pages}）` : '查看 PDF 某一页的图片（页码从 1 数起）',
      parameters: { type: 'object', properties: { n: { type: 'integer' } }, required: ['n'] },
      execute: async (_id, params) => {
        const n = Number((params as { n: number }).n)
        await pdf.ready?.()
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
  if (tool === 'find_figure') return '在 PDF 里找图'
  if (tool === 'capture_figure') return '从 PDF 截图'
  if (tool === 'find_breaks') return '找疑似断段'
  if (tool === 'arrange') return '并排图文'
  if (tool === 'unarrange') return '取消并排'
  if (tool === 'set_image_width') return '调图片大小'
  if (tool === 'read_marks') return '看你的批注'
  if (tool === 'add_mark') return '在原文上批注'
  if (tool === 'read_notes') return '看笔记'
  if (tool === 'write_notes') return '写笔记'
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

export async function reviewWithAgents(markdown: string, opt: ReviewOptions): Promise<{ markdown: string; agents: AgentStat[]; pending: Pending | null; questions: ReviewQuestion[] }> {
  const { raw, workdir, signal } = opt
  const resumed = opt.resume ? resumeSegments(markdown, opt.resume.parts) : null
  const segments: Segment[] = resumed ?? splitParts(markdown).map((text, i) => ({ text, n: i + 1 }))
  const targets = segments.flatMap((s, i) => (s.n === undefined ? [] : [i]))
  const delays = opt.retryDelays ?? [5000, 20_000]
  const unfinished: Pending['parts'] = []
  const questions: ReviewQuestion[][] = []
  await rm(workdir, { recursive: true, force: true })
  await mkdir(workdir, { recursive: true })
  await writeFile(join(workdir, 'raw.md'), raw, 'utf8')
  const tools = pageTools(opt.pdf, new Map())
  const agents: AgentStat[] = []
  let hints = ''
  const total = targets.length + 1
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
    let asked: ReviewQuestion[] = []
    for (let attempt = 0; ; attempt++) {
      // 每次都从改前版本开始
      await writeFile(file, before, 'utf8')
      asked = []
      try {
        const r = await opt.run({
          conf: opt.conf,
          system: system + (opt.preferences ?? ''),
          prompt: name === 'full.md' ? FINAL_GOAL + hints : `请复核 ${name}。`,
          layout: name === 'full.md',
          cwd: workdir,
          readable: [name, ...extra.readable],
          editable: name,
          tools: [...tools, checkTool(file, problems), uncertainTool(asked)],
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
        const failed = (opt.strictCompletion && !!r.stopped) || r.stopped === '超时' || !!r.stopped?.startsWith(MODEL_ERROR)
        const accepted = !failed && !lost.length && !(name === 'full.md' && worse)
        if (accepted) out = after
        stat = { name, turns: r.turns, toolCalls: r.toolCalls, accepted, stopped: r.stopped, ...(failed ? { failed } : accepted ? {} : { rejected: lost.length || 1 }) }
      } catch (e) {
        if (signal.aborted) throw e
        stat = { name, turns: 0, toolCalls: {}, accepted: false, failed: true, stopped: reasonOf(e) }
      }
      // 超时已经等了很久，不再重试
      if (!stat.failed || (opt.strictCompletion && !stat.stopped?.startsWith(MODEL_ERROR)) || attempt >= delays.length || stat.stopped === '超时' || PERMANENT.test(stat.stopped ?? '')) break
      log.warn(`${name}：${stat.stopped}，${delays[attempt]}ms 后第 ${attempt + 1} 次重试`)
      live.doing = `稍后重试（${attempt + 1}/${delays.length}）：${stat.stopped}`
      report()
      await sleep(delays[attempt], signal)
    }
    if (!stat.failed) questions.push(asked)
    agents.push(stat)
    log.info(`${name}：${stat.turns} 轮，工具 ${JSON.stringify(stat.toolCalls)}，${stat.failed ? '失败' : stat.accepted ? '采纳' : '退回'}${stat.stopped ? '，' + stat.stopped : ''}，${Date.now() - t}ms`)
    done++
    Object.assign(live, { done: true, failed: stat.failed, doing: stat.failed ? `保留原稿，${stat.stopped}` : !stat.accepted ? '未采纳，保留原稿' : stat.toolCalls.edit ? `完成，改了 ${stat.toolCalls.edit} 次` : '完成，无需修改' })
    report()
    return out
  }

  const results = segments.map((s) => s.text)
  let next = 0
  const lane = async () => {
    while (next < targets.length) {
      const i = targets[next++]
      const { text: part, n } = segments[i]
      const name = `part-${String(n).padStart(2, '0')}.md`
      results[i] = await work(name, PART_SYSTEM, part, (current) => gate(part, current, raw), { readable: [], maxTurns: 20 })
      if (agents.find((a) => a.name === name)?.failed) unfinished.push({ n: n!, text: part })
    }
  }
  await Promise.all(Array.from({ length: Math.min(opt.concurrency ?? 3, targets.length) }, lane))

  const joined = results.join('')
  hints = (await opt.layoutHints?.(joined).catch(() => '')) ?? ''
  signal.throwIfAborted()
  const final = await work('full.md', FINAL_SYSTEM, joined, (current) => [...gate(joined, current, raw), ...formatProblems(current, raw)], { readable: ['raw.md'], maxTurns: 40 })
  await rm(workdir, { recursive: true, force: true })
  const finalFailed = !!agents.find((a) => a.name === 'full.md')?.failed
  const pending = unfinished.length || finalFailed
    ? { total: resumed ? opt.resume!.total : targets.length + 1, parts: unfinished.sort((a, b) => a.n - b.n), final: finalFailed }
    : null
  return { markdown: final, agents, pending, questions: mergeQuestions(...questions) }
}
