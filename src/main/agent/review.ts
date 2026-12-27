/**
 * 复核阶段：几个 Agent 并行各管一段，再由一个终审 Agent 看全篇。
 * 每个 Agent 只改自己那份文件。过不过由它自己对照原页判断，程序只提醒，不拦也不退回。
 * 没做完就停下的，已经改好的照样收进稿子，记下还剩哪几段、哪几页，下次只补这些。
 */
import { captionOf } from '@shared/captions'
import { findCharts } from '@shared/charts'
import { MODEL_ERROR, reasonOf } from '../reason'
import { createHash } from 'node:crypto'
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import type { PdfRect } from '@shared/pdf-location'
import type { AgentActivity, ReviewFlow, ReviewStage, ReviewQuestion } from '@shared/types'
import type { ModelConf } from '../llm'
import { logger } from '../log'
import { splitParagraphs } from '@shared/paragraphs'
import { mergeQuestions } from '@shared/questions'
import { tokens } from '../verify'
import { compareTable, describeDiffs, findTable, type TableEvidence } from '../table-diff'
import { describeMissing, type Missing } from '../coverage'
import { checkReply, formatProblems, gate, localGate, splitParts } from './check'
import { dispatchTool, tableRange, swapRange, type Fix } from './dispatch'
import { describeEdges, handoverTool, receivePrompt, takeHandover, type Passed } from './handover'
import { createEditTool } from '@earendil-works/pi-coding-agent'
import { FINAL_GOAL, FINAL_SYSTEM, FIX_SYSTEM, LOOK_GOAL, PART_SYSTEM, TABLE_SYSTEM } from './prompt'
import { pagesOfParts, pagesWith } from '../page-match'
import { comparePageTool, imagesReply, pagesSeen, originalTool, renderTool, type Render } from './look'
import { captureTools, type CaptureDeps } from './study-tools'
import type { AgentTool, Runner } from './run'

const log = logger('agent')

export interface PageSource {
  pages: number
  text(n: number): Promise<string>
  /** data:image/...;base64,… */
  image(n: number, width?: number): Promise<string>
  /** 截一块放大看；data URL，整块空白时是 null */
  photo?(n: number, rect: PdfRect): Promise<string | null>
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
  concurrency?: number | (() => number)
  /** 用户偏好（已拼好的提示词片段），追加在各 Agent 的系统提示词后 */
  preferences?: string
  /** 看一遍版面：有哪些表格、哪些图表在原页上是并排的，返回附在任务后面的话。part：只有其中一段，不列表格 */
  layoutHints?: (markdown: string, part?: boolean) => Promise<string>
  /** 把 Markdown 照预览的样子排出来，给 Agent 看成品 */
  render?: Render
  /** 每张表的依据：在原页哪里、独立抄录的一份 */
  tables?: (markdown: string, onProgress?: (done: number, total: number, page?: number) => void) => Promise<TableEvidence[]>
  /** 每一页的文字（扫描件是空的）：终审逐页对照时，用来找这一页对应哪几段 */
  pageTexts?: string[]
  /** 终审发现图截坏了、漏了，从 PDF 重新截；只存新文件，不动原来的 */
  capture?: Pick<CaptureDeps, 'find' | 'shoot' | 'onCaptured'>
  /** 反向查漏：原页上有、稿子里找不到的文字 */
  missing?: (markdown: string) => Missing[]
  /** PDF 文字层全文：照原页改对的字词和数字，在这里查得到就不算编造 */
  witness?: string
  /** 上次没跑成的部分；给了就只补跑它们，再终审全篇 */
  resume?: Pending
  /** 走到终审时存一次全局的进度：中途退出后回到这里，前面的都不再重来 */
  checkpoint?: { load(): Promise<Checkpoint | undefined>; save(point: Checkpoint): Promise<void> }
  /** 工作流的挂起原因也属于未完成。 */
  strictCompletion?: boolean
  /** 正在用哪个模型，给界面看；中途可能换 */
  using?: () => string
  /** 给一个随时能取「现在的稿子」的函数，改到一半的也算上 */
  onDraft?: (now: () => Promise<string>) => void
  onProgress?: (done: number, total: number, agents: AgentActivity[], flow: ReviewFlow) => void
}

/** 告诉界面正在做什么、看第几页 */
type Say = (doing: string, page?: number) => void

export interface AgentStat {
  name: string
  turns: number
  toolCalls: Record<string, number>
  accepted: boolean
  /** 接口出错或超时：这个 Agent 没有完成复核 */
  failed?: boolean
  stopped?: string
  /** 交回来的是空稿，没有采用 */
  rejected?: number
}

/** 复核里没跑成的部分，存在文档文件夹里供下次补跑。 */
export interface Pending {
  /** 整次复核的 Agent 总数（分段 + 终审） */
  total: number
  /** 第几次停下。两次停在同一处、稿子也没变时，靠它分清是「接着补」还是「中途退出后回来」 */
  round?: number
  /** text 是停下时的样子；pages 归它管的页，seen 其中看过的 */
  parts: { n: number; text: string; pages?: number[]; seen?: number[] }[]
  final: boolean
  /** 只差终审时：它从哪份稿子开始、要重看哪几页；补跑时照这个接着做，不再核对一遍表格 */
  start?: string
  again?: ReviewFlow['again']
  /** 终审已经重看过的页 */
  seen?: number[]
  /** 当时存下的稿子是哪一份（由存稿子的地方填）；之后改过就不能接着做 */
  saved?: string
}

/** 终审开始前的全局进度 */
export interface Checkpoint {
  /** 从哪份稿子、接着哪次记录开始的；对不上就不能用 */
  from: string
  /** 复查也做完了，只剩总控 */
  looked: boolean
  start: string
  again: ReviewFlow['again']
  hints: string
  unfinished: Pending['parts']
  questions: ReviewQuestion[]
  total: number
}

/** 拿不准的地方：保持原样，记下来交给后面的人（最后是终审），不给用户看。写进 asked，由调用方决定是否采用。 */
export function uncertainTool(asked: ReviewQuestion[]): AgentTool {
  return {
    name: 'uncertain',
    label: '记下疑问',
    description: '拿不准、保持原样的地方，记下来交给后面的人再看。where 填稿子里相关的一小段原文（原样摘抄，用来定位，不要太长），question 用一句话说清楚你拿不准什么。',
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

/** 要重看的页不到这么多，总控自己看就行，不另外分人 */
const FEW = 8
/** 复查时一个人大约看几页 */
const LOAD = 12
/** 并排的标记要成套，不从中间切开 */
const halfOpen = (md: string) => (md.match(/^<!-- columns:/gm)?.length ?? 0) > (md.match(/^<!-- \/columns -->/gm)?.length ?? 0)
/** 分段：先按字数切；图多字少的附录一段能管二三十页，再按页数切细，不然大家都等它一个 */
export function splitForParts(markdown: string, texts?: string[]): string[] {
  const parts = splitParts(markdown)
  if (!texts?.length) return parts
  const pages = pagesOfParts(parts, texts)
  return parts.flatMap((part, i) => {
    if (pages[i].length <= LOAD + 3) return [part]
    const out: string[] = []
    for (const piece of splitParts(part, Math.ceil((part.length * LOAD) / pages[i].length))) {
      if (out.length && halfOpen(out.at(-1)!)) out[out.length - 1] += piece
      else out.push(piece)
    }
    return out
  })
}
/** 把全文切成几块分给几个人复查：每块要重看的页差不多多，拼起来和原文逐字相同。pages 是这一块占的页，look 是其中要看的 */
export function splitForLook(markdown: string, texts: string[], wanted: number[]): { text: string; pages: number[]; look: number[] }[] {
  const parts = splitParts(markdown, 6000)
  const at = pagesOfParts(parts, texts)
  const out: { text: string; pages: number[]; look: number[] }[] = []
  parts.forEach((text, i) => {
    const last = out.at(-1)
    const pages = [...new Set([...(last?.pages ?? []), ...at[i]])].sort((a, b) => a - b)
    const look = pages.filter((n) => wanted.includes(n))
    if (last && (halfOpen(last.text) || look.length <= LOAD || look.length === last.look.length)) Object.assign(last, { text: last.text + text, pages, look })
    else out.push({ text, pages: at[i], look: at[i].filter((n) => wanted.includes(n)) })
  })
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
    },
    ...(pdf.photo ? [{
      name: 'zoom_page',
      label: '放大原页',
      description: '把 PDF 某一页的一块放大了看，用来看清小字、上下标、细线。x、y、width、height 都是占整页的比例（0–1），左上角是 0,0。',
      parameters: { type: 'object', properties: { n: { type: 'integer' }, x: { type: 'number' }, y: { type: 'number' }, width: { type: 'number' }, height: { type: 'number' } }, required: ['n', 'x', 'y', 'width', 'height'] },
      execute: async (_id: string, params: unknown) => {
        const p = params as Record<'n' | 'x' | 'y' | 'width' | 'height', number>
        await pdf.ready?.()
        if (!Number.isInteger(p.n) || p.n < 1 || p.n > pdf.pages) throw new Error(`页码应在 1–${pdf.pages}`)
        const [x, y] = [Math.min(0.98, Math.max(0, Number(p.x) || 0)), Math.min(0.98, Math.max(0, Number(p.y) || 0))]
        const rect = { x, y, w: Math.min(1 - x, Math.max(0.02, Number(p.width) || 1)), h: Math.min(1 - y, Math.max(0.02, Number(p.height) || 1)) }
        const shot = await pdf.photo!(p.n, rect)
        return shot ? imagesReply([shot]) : text('这一块是空白的。')
      }
    } as AgentTool] : [])
  ]
}

/** 给界面看的一句话；只带页码和次数。 */
export function describeStep(tool?: string, args?: unknown): string {
  const a = (args ?? {}) as { n?: number; edits?: unknown[] }
  if (tool === 'read') return '阅读稿子'
  if (tool === 'edit') return `修改 ${a.edits?.length ?? 1} 处`
  if (tool === 'find_page') return '查找对应页码'
  if (tool === 'view_page') return `查看第 ${a.n} 页`
  if (tool === 'compare_page') return `对照第 ${a.n} 页`
  if (tool === 'check') return '自检'
  if (tool === 'zoom_page') return `放大第 ${a.n} 页`
  if (tool === 'view_original') return '看原页上的表格'
  if (tool === 'view_render') return '看排出来的样子'
  if (tool === 'dispatch') return '交给别的 Agent 修改'
  if (tool === 'create_goal') return '定目标'
  if (tool === 'yi_enable_tasks' || tool === 'task_plan') return '拆分步骤'
  if (tool === 'hand_over') return '交给下一部分'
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
  if (tool === 'web_search') return `上网查${[(args as { queries?: unknown } | null)?.queries ?? []].flat().map((q) => `「${String(q).slice(0, 60)}」`).join('')}`
  if (tool === 'fetch_content') return `读网页 ${[(args as { urls?: unknown } | null)?.urls ?? []].flat().map((u) => (URL.canParse(String(u)) ? new URL(String(u)).hostname.replace(/^www\./, '') : '')).join('、')}`.trim()
  if (tool === 'get_search_content') return '接着读网页'
  return '思考中'
}

function checkTool(file: string, problems: (current: string) => string[], remind?: (current: string) => string[]): AgentTool {
  return {
    name: 'check',
    label: '校验',
    description: '让程序帮忙找疑点：正文保全、格式、表格版式，以及和原页比对出来的不一致。只供参考，不决定过不过。',
    parameters: { type: 'object', properties: {} },
    execute: async () => {
      const current = await readFile(file, 'utf8')
      return text(checkReply(problems(current), current, remind?.(current)))
    }
  }
}

const listed = (lead: string, list: string[]) => (list.length ? `\n\n${lead}\n${list.map((x) => '- ' + x).join('\n')}` : '')

/** 看着像是图、却成了表格的：程序只认得出一部分，换不换由 Agent 对照原页定 */
const phantoms = (md: string) => {
  const blocks = splitParagraphs(md)
  return [...findCharts(blocks)].map((b) => `「${b.split('\n')[0].replace(/\s+/g, ' ').slice(0, 80)}」`)
}
const drawnAsTable = (md: string) => listed('这些表看着像是原页上的图被误认成了表格（只列了第一行）。对照原页，是图就截图换回来，把表删掉；真是表格就不管：', phantoms(md))

/** 缺的内容该归哪一段管：看它前面那一段落在谁那里。 */
function holesIn(markdown: string, part: string, holes: Missing[]): Missing[] {
  if (!holes.length) return []
  const all = splitParagraphs(markdown)
  const own = new Set(splitParagraphs(part))
  return holes.filter((h) => own.has(all[Math.max(0, h.after)]))
}
/** 说的是哪张表 */
const titleOf = (blocks: string[], at: number) => {
  const own = tableRange(blocks, at)
  const caption = blocks.slice(own[0], own[1] + 1).find((b) => captionOf(b)?.kind === 'caption') ?? blocks.slice(own[0], own[1] + 1).find((b) => b.startsWith('>'))
  return (caption ?? blocks[at]).replace(/^[>*_#|\s]+/, '').split('\n')[0].replace(/[*_]+/g, '').slice(0, 40)
}

export async function reviewWithAgents(markdown: string, opt: ReviewOptions): Promise<{ markdown: string; agents: AgentStat[]; pending: Pending | null; questions: ReviewQuestion[] }> {
  const { raw, workdir, signal } = opt
  const from = createHash('sha256').update(JSON.stringify([markdown, opt.resume ?? null])).digest('hex')
  const point = await opt.checkpoint?.load().then((p) => (p?.from === from ? p : undefined))
  const found = opt.resume ? resumeSegments(markdown, opt.resume.parts) : null
  // 那几段后来改得认不出了：不整篇重来，把它们的页交给终审重看
  const adrift = !found && opt.resume?.parts.every((p) => p.pages) ? opt.resume.parts : []
  const resumed = point || adrift.length ? [{ text: markdown }] : found
  const segments: Segment[] = resumed ?? splitForParts(markdown, opt.pageTexts).map((text, i) => ({ text, n: i + 1 }))
  const targets = segments.flatMap((s, i) => (s.n === undefined ? [] : [i]))
  const unfinished: Pending['parts'] = [...(point?.unfinished ?? [])]
  const questions: ReviewQuestion[][] = point ? [point.questions] : []
  await rm(workdir, { recursive: true, force: true })
  await mkdir(workdir, { recursive: true })
  await writeFile(join(workdir, 'raw.md'), raw, 'utf8')
  const tools = pageTools(opt.pdf, new Map())
  const agents: AgentStat[] = []
  const witness = opt.witness ?? ''
  let total = targets.length + 1
  let done = 0
  const activity: AgentActivity[] = []
  const flow: ReviewFlow = { startedAt: Date.now(), pages: opt.pageTexts?.length ?? opt.pdf.pages, mine: [], looked: [], copied: [], again: [], rechecked: [] }
  const report = () => opt.onProgress?.(done, total, activity.map((a) => ({ ...a })), { ...flow, using: opt.using?.(), looked: [...flow.looked], copied: [...flow.copied], rechecked: [...flow.rechecked] })
  const note = (list: number[], page: number) => { if (!list.includes(page)) list.push(page) }
  report()

  interface Task {
    /** 工作副本的文件名 */
    name: string
    /** 界面上叫什么、归哪个阶段 */
    label: string
    stage: ReviewStage
    system: string
    prompt: string
    before: string
    /** 程序看到的疑点，只给 check 用 */
    problems: (current: string) => string[]
    remind?: (current: string) => string[]
    readable?: string[]
    maxTurns: number
    layout?: boolean
    /** 强制用 Goal；别的由它自己决定要不要用 */
    goal?: boolean
    /** 没跑成也不算整次复核没完成：后面还有总控兜着 */
    spare?: boolean
    /** 稿子一样、要求不同的活靠它区分 */
    identity?: string
    /** 以前看过的页 */
    seen?: number[]
    toolsFor?: (file: string, say: Say) => AgentTool[]
    /** 已经列在进度里的那一行，接着用 */
    live?: AgentActivity
  }
  const show = (stage: ReviewStage, name: string, doing: string, more?: Partial<AgentActivity>): AgentActivity => { const live = { stage, name, doing, ...more }; activity.push(live); report(); return live }
  // 现在的稿子：做好的，加上各个 Agent 手上改到一半的。给等待页实时看，不影响复核
  /** 正在改的工作副本；内容并回去之后才拿掉，免得中间那一下又看到旧的 */
  const copies = new Map<string, string>()
  const copyOf = async (name: string, before: string) => {
    const file = copies.get(name)
    let now = file ? await readFile(file, 'utf8').catch(() => null) : null
    // 正赶上 Agent 在写，会读到空的或半截：读到两次一样才算数
    for (let i = 0; file && now !== null && i < 20; i++) {
      await new Promise((r) => setTimeout(r, 5))
      const again: string | null = await readFile(file, 'utf8').catch(() => null)
      if (again === now && now.trim()) break
      now = again
    }
    if (now === null) return before
    if (!now.trim()) return before
    const { own, passed } = takeHandover(now)
    return (own + (passed?.text ?? '')).replace(/\n*$/, '') + /\n*$/.exec(before)![0]
  }
  let view = async () => markdown
  opt.onDraft?.(() => view())
  /** 各个 Agent 这一步已经打开了几页 */
  const glances = new Map<string, number>()
  const work = async (task: Task): Promise<{ text: string; stat: AgentStat; reply: string; seen: number[] }> => {
    const { name, before, problems } = task
    let copy = ''
    const file = join(workdir, name)
    const live = task.live ?? show(task.stage, task.label, '')
    Object.assign(live, { doing: live.waiting === false ? live.doing : '思考中', waiting: false })
    report()
    const t = Date.now()
    let stat: AgentStat
    let out = before
    let reply = ''
    const asked: ReviewQuestion[] = []
    // 接口断了由运行器接着做，这里不从头重来：那样会丢掉已经做好的
    await writeFile(file, before, 'utf8')
    try {
      const r = await opt.run({
        conf: opt.conf,
        system: task.system + (opt.preferences ?? ''),
        prompt: task.prompt,
        layout: task.layout,
        goal: task.goal,
        identity: task.identity,
        seen: task.seen,
        cwd: workdir,
        readable: [name, ...(task.readable ?? [])],
        editable: name,
        tools: [...tools, uncertainTool(asked)],
        asked,
        toolsFor: (draft) => (copy = draft, copies.set(name, draft), [checkTool(draft, problems, task.remind), ...(opt.render ? [renderTool(draft, opt.render)] : []), ...(task.toolsFor?.(draft, (doing, page) => { Object.assign(live, { doing, page }); report() }) ?? [])]),
        maxTurns: task.maxTurns,
        timeoutMs: 15 * 60_000,
        signal,
        onStep: (tool, args) => {
          if (!tool) glances.set(name, 0)
          Object.assign(live, { doing: describeStep(tool, args), retrying: false })
          report()
        },
        onRetry: (said) => { Object.assign(live, { doing: said, retrying: true }); report() }
      })
      reply = r.reply ?? ''
      let after = await readFile(file, 'utf8')
      // 分段文件末尾的空行是拼接需要的。
      const tail = /\n*$/.exec(before)![0]
      after = after.replace(/\n*$/, '') + tail
      // 整份稿子交回来是空的，那是跑坏了，不是它的判断
      const lost = name === 'full.md' && before.trim() && !after.trim()
      const failed = (opt.strictCompletion && !!r.stopped) || r.stopped === '超时' || !!r.stopped?.startsWith(MODEL_ERROR)
      // 没做完的也收：每一处改动都是改完整了才写进去的，停下不该连累做好的
      const accepted = !lost
      if (accepted) out = after
      stat = { name, turns: r.turns, toolCalls: r.toolCalls, accepted, stopped: r.stopped, ...(failed ? { failed } : accepted ? {} : { rejected: 1 }) }
    } catch (e) {
      if (signal.aborted) throw e
      stat = { name, turns: 0, toolCalls: {}, accepted: false, failed: true, stopped: reasonOf(e) }
    }
    questions.push(asked)
    log.info(`${name}：${stat.turns} 轮，工具 ${JSON.stringify(stat.toolCalls)}，${stat.failed ? '没做完' : stat.accepted ? '采纳' : '退回'}${stat.stopped ? '，' + stat.stopped : ''}，${Date.now() - t}ms`)
    done++
    Object.assign(live, { done: true, retrying: false, failed: stat.failed, doing: stat.failed ? `${out !== before ? '没做完，改好的已留下' : '没做完'}，${stat.stopped}` : !stat.accepted ? '未采纳，保留原稿' : stat.toolCalls.edit || out !== before ? `完成，改了 ${stat.toolCalls.edit || 1} 次` : '完成，无需修改' })
    report()
    if (task.spare) delete stat.failed
    agents.push(stat)
    return { text: out, stat, reply, seen: copy ? pagesSeen(copy) : [] }
  }
  /** 一样一样并行做，最多几个同时 */
  const each = async <T>(list: T[], job: (item: T, i: number) => Promise<void>) => {
    let next = 0
    await Promise.all(Array.from({ length: Math.min((typeof opt.concurrency === 'function' ? opt.concurrency() : opt.concurrency) ?? 5, list.length) }, async () => { while (next < list.length) { const i = next++; await job(list[i], i) } }))
  }

  /** 逐页对照和重新截图：分段、接上文、终审都用 */
  const pageKit = (draft: string, say: Say, seenPages: number[], pages?: number[], focus?: number[]): AgentTool[] => {
    for (const n of pagesSeen(draft)) note(seenPages, n) // 接着上次做的，看过的页先补上
    return [
    ...(opt.render && opt.pageTexts?.length ? [comparePageTool(draft, {
      texts: opt.pageTexts, image: (n) => opt.pdf.image(n), render: opt.render, pages, focus,
      room: () => { const k = (glances.get(basename(draft)) ?? 0) + 1; glances.set(basename(draft), k); return k <= 2 },
      edit: (edits) => createEditTool(dirname(draft)).execute('edit', { path: basename(draft), edits } as never),
      onLook: (n, seen, all) => { note(seenPages, n); say(`对照第 ${n} 页${all ? `（${seen}/${all}）` : ''}`, n) }
    })] : []),
    ...(opt.capture ? captureTools({ ...opt.capture, ready: async () => ({ pages: opt.pdf.pages }) }, '稿子') : [])
    ]
  }
  /** 每一段管哪几页；拿不到文字层的信息就不分 */
  const pagesOf = opt.pageTexts?.length ? pagesOfParts(segments.map((s) => s.text), opt.pageTexts) : []

  /** 轮数上限跟着要看的页数走：一页看一次、改一次，再留些余量 */
  const turnsFor = (pages: number, least: number) => Math.max(least, pages * 2 + 15)

  // 一、分段：各管一段，逐页对照
  const results = segments.map((s) => s.text)
  const holes = opt.missing?.(markdown) ?? []
  /** 交给第 i 段的内容，放在它前面 */
  const incoming = new Map<number, Passed>()
  /** 后面没人可接的，留给总控 */
  const leftovers: string[] = []
  /** 结尾已经交出去过的段 */
  const handed = new Set<number>()
  const hasNext = (i: number) => segments[i + 1]?.n !== undefined
  const settle = (i: number, after: string) => {
    const { own, passed } = takeHandover(after)
    if (passed && hasNext(i)) { results[i] = own; handed.add(i); incoming.set(i + 1, passed) }
    else {
      results[i] = own + (passed?.text ?? '')
      if (passed) leftovers.push(`${passed.note}（从「${passed.text.replace(/\s+/g, ' ').trim().slice(0, 60)}」起）`)
    }
  }
  const partName = (i: number) => `part-${String(segments[i].n).padStart(2, '0')}.md`
  /** 正在接的接缝：连同刚交过来的那一块 */
  const joining = new Map<number, { name: string; text: string }>()
  view = async () => (await Promise.all(results.map((own, i) => {
    const seam = joining.get(i)
    if (seam) return copyOf(seam.name, seam.text)
    return segments[i].n !== undefined && copies.has(partName(i)) ? copyOf(partName(i), segments[i].text) : (incoming.get(i)?.text ?? '') + own
  }))).join('')
  flow.mine = [...new Set(targets.flatMap((i) => pagesOf[i] ?? []))].sort((a, b) => a - b)
  // 先按顺序全列出来：谁先开始都不打乱次序
  const rows = new Map(targets.map((i) => [i, show('part', `第 ${segments[i].n} 部分`, '排队中', { waiting: true })]))
  await each(targets, async (i) => {
    const { text: part, n } = segments[i]
    const mine = holesIn(markdown, part, holes)
    const abreast = (await opt.layoutHints?.(part, true).catch(() => '')) ?? ''
    const earlier = opt.resume?.parts.find((p) => p.n === n)?.seen
    const { text: after, stat, seen } = await work({
      name: `part-${String(n).padStart(2, '0')}.md`, label: `第 ${n} 部分`, stage: 'part', live: rows.get(i), system: PART_SYSTEM, before: part, maxTurns: turnsFor(pagesOf[i]?.length ?? 0, 20), layout: true, seen: earlier,
      prompt: `请复核 part-${String(n).padStart(2, '0')}.md。` + (pagesOf[i]?.length ? `你负责原页第 ${pagesOf[i].join('、')} 页，每一页都要看。` : '') + abreast + listed('程序把原页的文字往回找，这一段附近有这些没找到。逐条看原页：是正文就照原页补到该在的位置；是页眉页脚、图里的字这类就不管：', describeMissing(mine)) + drawnAsTable(part) + describeEdges(segments[i - 1]?.text, segments[i + 1]?.text),
      problems: (current) => gate(part, current, raw, witness),
      toolsFor: (draft, say) => [
        // 一页都没分到的（对不上原页）：全文哪一页都能打开，由它自己找
        ...(pagesOf[i]?.length ? pageKit(draft, say, flow.looked, pagesOf[i]) : pageKit(draft, say, flow.looked, undefined, [])), handoverTool(draft, !hasNext(i))]
    })
    settle(i, after)
    copies.delete(partName(i))
    if (stat.failed) unfinished.push({ n: n!, text: results[i], ...(pagesOf.length ? { pages: pagesOf[i], seen } : {}) })
  })
  // 接口处断开的，各段同时接。接的人又往后交的，等这一轮都做完再接下一轮：
  // 那一段自己收到的已经接好了，新交来的放在它前面，先后不乱，也不会互相盖掉
  while (incoming.size) {
    const round = [...incoming].sort(([a], [b]) => a - b)
    // 下一部分现在的开头：要算上刚交过去的那一块，不然看着像断了，又往后交一遍
    const heads = new Map(round.map(([i, p]) => [i, p.text]))
    const headOf = (i: number) => (i < results.length ? (heads.get(i) ?? '') + results[i] : undefined)
    const next = new Map(round.map(([i]) => [i, headOf(i + 1)]))
    const seamName = (i: number) => `relay-${String(segments[i].n).padStart(2, '0')}.md`
    for (const [i, p] of round) joining.set(i, { name: seamName(i), text: p.text + results[i] })
    incoming.clear()
    signal.throwIfAborted()
    total += round.length
    const after = new Map<number, string>()
    await each(round, async ([i, passed]) => {
      const own = results[i]
      const before = passed.text + own
      const name = seamName(i)
      copies.delete(name) // 上一轮同名的
      const { text, stat } = await work({
        name, label: `第 ${segments[i].n} 部分的接缝`, stage: 'part', system: PART_SYSTEM, before, maxTurns: 20, spare: true, layout: true,
        prompt: receivePrompt(name, passed, own, !hasNext(i), handed.has(i)) + describeEdges(undefined, next.get(i)),
        problems: (current) => gate(before, current, raw, witness),
        toolsFor: (draft, say) => [...pageKit(draft, say, flow.looked, pagesOf.length ? [...new Set([...pagesOf[i - 1].slice(-2), ...pagesOf[i]])] : undefined, []), handoverTool(draft, !hasNext(i))]
      })
      after.set(i, text)
      if (stat.stopped) leftovers.push(`${passed.note}（第 ${segments[i].n} 部分没接成）`)
    })
    for (const [i, text] of [...after].sort(([a], [b]) => a - b)) settle(i, text)
    joining.clear()
  }
  // 上次只差终审，稿子也没再动过：直接从终审接着做
  // 剩得多时不走这条：稿子里已经有他的改动，剩下的页分给几个人一起看更快
  const owing = (opt.resume?.again ?? []).filter((a) => !opt.resume!.seen?.includes(a.page)).length
  const ongoing = point?.start ?? (opt.resume?.final && !opt.resume.parts.length && owing <= FEW ? opt.resume.start : undefined)
  let joined = ongoing ?? results.join('')
  signal.throwIfAborted()

  // 二、单表：每张表单独核对，原图、抄录、成品三样对着看
  let copying: AgentActivity | undefined
  const evidence = (await opt.tables?.(joined, (n, all, page) => {
    if (!all) return
    if (page) note(flow.copied, page)
    copying ??= show('copy', '重录表格', '')
    Object.assign(copying, { doing: n < all ? `照 PDF 录 ${n}/${all}` : `完成，录了 ${all} 张`, done: n >= all })
    report()
  }).catch((e) => { if (signal.aborted) throw e; log.warn(`表格依据没准备好：${reasonOf(e)}`); return [] })) ?? []
  const paper = () => [witness, ...evidence.flatMap((e) => (e.blind ? [e.blind.grid.flat().join(' ')] : []))].join('\n')
  const seen = paper()
  const doubts = (current: string, list: TableEvidence[] = evidence) => {
    const blocks = splitParagraphs(current)
    return list.flatMap((e) => { const at = findTable(blocks, e); return at < 0 ? [] : describeDiffs(compareTable(blocks[at], e)).map((d) => `${titleOf(blocks, at)}：${d}`) })
  }
  // 补跑时只核对补跑的那几段里的表，别的上次都核对过了
  const redone = resumed && splitParagraphs(targets.map((i) => results[i]).join('\n\n'))
  const unchecked = ongoing !== undefined ? [] : redone ? evidence.filter((e) => findTable(redone, e) >= 0) : evidence
  total += unchecked.length
  const sheets = unchecked.map((e, k) => show('table', `表格 ${k + 1}`, '排队中', { waiting: true, page: e.spots[0]?.page }))
  const tabling = new Map<string, string>()
  view = async () => {
    const now = await Promise.all([...tabling].map(async ([name, before]) => [before, await copyOf(name, before)] as const))
    return now.reduce((text, [before, after]) => (after === before ? text : swapRange(text, before, after) ?? text), joined)
  }
  await each(unchecked, async (e, k) => {
    const blocks = splitParagraphs(joined)
    const at = findTable(blocks, e)
    if (at < 0) { done++; Object.assign(sheets[k], { done: true, waiting: false, doing: '稿子里没找到这张表，跳过' }); return report() }
    const range = tableRange(blocks, at)
    const before = blocks.slice(range[0], range[1] + 1).join('\n\n') + '\n'
    const rest = [...blocks.slice(0, range[0]), ...blocks.slice(range[1] + 1)].join('\n\n')
    const problems = (current: string) => localGate(before, current, { raw, witness: seen, elsewhere: rest })
    const name = `table-${String(k + 1).padStart(2, '0')}.md`
    tabling.set(name, before)
    const { text: after } = await work({
      name, label: `表格 ${k + 1}`, stage: 'table', live: sheets[k], system: TABLE_SYSTEM, before, maxTurns: 30, spare: true,
      prompt: `请核对 ${name} 里的表格，它在原页第 ${e.spots.map((s) => s.page).join('、')} 页。` + (e.blind ? listed('另有人没看稿子、只看原页截图抄了一份，和稿子不一致的地方：', describeDiffs(compareTable(blocks[at], e))) || '\n\n另有人只看原页截图抄了一份，和稿子一致。' : ''),
      problems, remind: (current) => doubts(current, [e]),
      toolsFor: () => (opt.pdf.photo ? [originalTool(e.spots, opt.pdf.photo.bind(opt.pdf))] : [])
    })
    if (after !== before) joined = swapRange(joined, before, after) ?? joined
    tabling.delete(name)
  })
  signal.throwIfAborted()

  // 三、总控：看全局，小处自己改，整块的派人改
  const live = show('final', '终审', '准备中：挑出要复查的页', { waiting: false })
  const asked = questions.flat()
  /** 上次的终审停下时还没重看的页；没记下来的旧记录，就每一页都看 */
  const owed = !opt.resume?.final || ongoing !== undefined ? []
    : opt.resume.again ? opt.resume.again.map((a) => a.page).filter((n) => !opt.resume!.seen?.includes(n)) : (opt.pageTexts ?? []).map((_, i) => i + 1)
  const pick = (groups: [string, number[]][]) => {
    const tidy = (list: number[]) => [...new Set(list)].sort((a, b) => a - b)
    const pages = tidy(groups.flatMap(([, p]) => p))
    return {
      pages,
      again: pages.map((page) => ({ page, why: groups.find(([, p]) => p.includes(page))![0].replace(/，.*/, '') })),
      said: listed('要重看的页：', groups.flatMap(([why, p]) => (p.length ? [`${why}：第 ${tidy(p).join('、')} 页`] : [])))
    }
  }
  const review = (() => {
    const texts = opt.pageTexts
    if (!texts?.length) return pick([])
    const old = new Set(splitParagraphs(markdown))
    const failed = [...unfinished, ...adrift].flatMap((u) => (u.pages ?? []).filter((n) => !u.seen?.includes(n)))
    const groups: [string, number[]][] = [
      ['前面没看成，要从头仔细看', failed],
      ['上次还没重看', owed],
      ['前面改动过', pagesWith(joined, texts, (b) => !old.has(b))],
      ['两段相接', pagesOf.flatMap((p, i) => (i && p.length ? [p[0]] : []))],
      ['留有疑点', pagesWith(joined, texts, (b) => asked.some((q) => b.includes(q.where)))],
      ['原页有字、稿子里没找到', (opt.missing?.(joined) ?? []).map((m) => m.page)]
    ]
    return pick(groups)
  })()
  const kept = point?.again ?? (ongoing !== undefined ? opt.resume?.again : undefined)
  if (kept) {
    const rest = kept.filter((a) => point || !opt.resume?.seen?.includes(a.page))
    Object.assign(review, pick([...new Set(rest.map((a) => a.why))].map((why) => [why, rest.filter((a) => a.why === why).map((a) => a.page)])), { again: kept })
  }
  flow.again = review.again
  report()
  const count = resumed && opt.resume ? opt.resume.total : targets.length + 1
  const save = (at: Pick<Checkpoint, 'looked' | 'start' | 'again' | 'hints'>) =>
    opt.checkpoint?.save({ from, ...at, unfinished, questions: questions.flat(), total: point?.total ?? count }).catch((e) => log.warn(`终审前的进度没存成：${reasonOf(e)}`))
  /** 复查时有人看过的页 */
  const looked = new Set<number>()
  if (opt.render && opt.pageTexts?.length && review.pages.length > FEW && !(point ? point.looked : ongoing !== undefined)) {
    if (!point) await save({ looked: false, start: joined, again: review.again, hints: '' })
    Object.assign(live, { waiting: true, doing: '等复查做完' })
    const blocks = splitForLook(joined, opt.pageTexts, review.pages)
    const texts = blocks.map((b) => b.text)
    const whys = new Map(review.again.map((a) => [a.page, a.why]))
    const gaps = opt.missing?.(joined) ?? []
    const jobs = blocks.flatMap((b, i) => (b.look.length ? [{ ...b, i, live: show('final', `复查第 ${b.look[0]}${b.look.length > 1 ? `–${b.look.at(-1)}` : ''} 页`, '排队中', { waiting: true }) }] : []))
    total += jobs.length
    const lookName = (i: number) => `look-${String(i + 1).padStart(2, '0')}.md`
    view = async () => (await Promise.all(texts.map((text, i) => copyOf(lookName(i), text)))).join('')
    await each(jobs, async ({ text: before, pages, look, i, live }) => {
      const name = lookName(i)
      const own = splitParagraphs(before)
      const mine = evidence.filter((e) => findTable(own, e) >= 0)
      const reasons = [...new Set(look.map((n) => whys.get(n) ?? ''))].map((why) => `${why}：第 ${look.filter((n) => (whys.get(n) ?? '') === why).join('、')} 页`)
      const { text, seen: done } = await work({
        name, label: live.name, stage: 'final', live, system: PART_SYSTEM, before, maxTurns: turnsFor(look.length, 20), spare: true, layout: true,
        prompt: `请复查 ${name}。${LOOK_GOAL}` + listed('要看的页：', reasons) + drawnAsTable(before) +
          listed('前面的人拿不准的。你能对照原页定下来的就改好，定不了的不动：', questions.flat().filter((q) => before.includes(q.where)).map((q) => `「${q.where.slice(0, 80)}」${q.question}`)) +
          listed('单表核对之后，这些格子仍和独立抄录的不一致，定夺一下：', doubts(before, mine)) +
          listed('程序把原页的文字往回找，这一段附近有这些没找到。逐条看原页，是正文就补上，是版面噪声或图里的字就不管：', describeMissing(holesIn(joined, before, gaps))) +
          describeEdges(texts[i - 1], texts[i + 1]) + '\n这一次没有 hand_over，接口处断开的不用管，后面由终审接。',
        problems: (current) => gate(before, current, raw, seen),
        remind: (current) => doubts(current, mine),
        toolsFor: (draft, say) => [...pageKit(draft, say, flow.rechecked, pages, look), ...(mine.length && opt.pdf.photo ? [originalTool(mine.flatMap((e) => e.spots), opt.pdf.photo.bind(opt.pdf))] : [])]
      })
      texts[i] = text
      copies.delete(name)
      for (const n of done) looked.add(n)
    })
    signal.throwIfAborted()
    joined = texts.join('')
    // 没看成的、几块相接的、仍有疑点的，才留给总控看
    const left = pick([
      ['没人看成，要从头仔细看', review.pages.filter((n) => !looked.has(n))],
      ['两段相接', jobs.flatMap(({ look, i }) => (i ? look.slice(0, 1) : []))],
      ['留有疑点', pagesWith(joined, opt.pageTexts, (b) => questions.flat().some((q) => b.includes(q.where)))]
    ])
    Object.assign(review, left)
    flow.again = [...flow.again, ...left.again.filter((a) => !flow.again.some((x) => x.page === a.page))].sort((a, b) => a.page - b.page)
    for (const n of left.pages) flow.rechecked = flow.rechecked.filter((x) => x !== n) // 总控还要看一遍
    Object.assign(live, { waiting: false, doing: '准备中：挑出要复查的页' })
    report()
  }
  // 上次的终审走到过哪一步，决定这次还要做多少
  const past = !resumed || ongoing !== undefined ? '' : opt.resume?.final ? '\n\n上次的终审做到一半停下了，他的改动都在稿子里，留着，不要重做；下面只列还没看过的页。' : '\n\n整篇的终审上次已经做完。这次只补看下面列出来的页和它们前后的衔接，不用再通读全文，也不用逐张核对别的表格。'
  const unseen = (opt.missing?.(joined) ?? []).filter((m) => !looked.has(m.page))
  const hints = (point?.looked && point.hints) || past + review.said + ((await opt.layoutHints?.(joined).catch(() => '')) ?? '') +
    listed('前面的人拿不准的。你能对照原页定下来的就改好，定不了的不动：', questions.flat().map((q) => `「${q.where.slice(0, 80)}」${q.question}`)) +
    drawnAsTable(joined) +
    listed('分段之间断开、还没接好的，对照原页接好：', leftovers) +
    listed('单表核对之后，这些格子仍和独立抄录的不一致，定夺一下：', doubts(joined)) +
    listed('程序把原页的文字往回找，稿子里没找到这些。逐条看原页，是正文就补上，是版面噪声或图里的字就不管：', describeMissing(unseen))
  const start = joined
  if (!point?.looked) await save({ looked: true, start, again: review.again, hints })
  const fixed: Fix[] = []
  view = () => copyOf('full.md', joined)
  let jobs = 0
  const whole = (current: string) => [...gate(start, current, raw, seen), ...formatProblems(current, raw)]
  const chief = await work({
    name: 'full.md', label: '终审', stage: 'final', system: FINAL_SYSTEM, prompt: FINAL_GOAL + hints, before: start, readable: ['raw.md'], maxTurns: turnsFor(review.pages.length, 60), layout: true, goal: true, live, seen: ongoing !== undefined ? opt.resume?.seen : undefined,
    problems: whole,
    remind: (current) => [...doubts(current), ...phantoms(current).map((m) => '像是图被误认成了表格。' + m), ...describeMissing(opt.missing?.(current) ?? []).map((m) => '原页有、稿子里没找到。' + m)].slice(0, 60),
    toolsFor: (draft, say) => [...pageKit(draft, say, flow.rechecked, undefined, review.pages), dispatchTool({
      file: draft, history: fixed,
      run: async (piece, order, current) => {
        const n = ++jobs
        total++
        const name = `fix-${String(n).padStart(2, '0')}.md`
        const mine = evidence.filter((e) => findTable(splitParagraphs(piece), e) >= 0)
        const others = swapRange(current, piece, '') ?? ''
        const r = await work({
          name, label: `修改 ${n}`, stage: 'final', identity: order, system: FIX_SYSTEM, prompt: `请修改 ${name}。\n\n${order}`, before: piece, maxTurns: 30, spare: true,
          problems: (after) => localGate(piece, after, { raw, witness: seen, elsewhere: others }), remind: (after) => doubts(after, mine),
          toolsFor: () => (mine.length && opt.pdf.photo ? [originalTool(mine.flatMap((e) => e.spots), opt.pdf.photo.bind(opt.pdf))] : [])
        })
        return { after: r.text, said: r.stat.stopped ? `没做完：${r.stat.stopped}` : r.reply }
      }
    })]
  })
  const final = chief.text
  view = async () => final
  // 到最后仍和 PDF 文字层对不上的格子，不替用户做主
  await rm(workdir, { recursive: true, force: true })
  const finalFailed = !!agents.find((a) => a.name === 'full.md')?.failed
  // 分段没做完、但它的页后来都有人看过了，就不算没做完
  const covered = new Set([...looked, ...chief.seen])
  unfinished.splice(0, Infinity, ...unfinished.filter((u) => !u.pages?.length || u.pages.some((n) => !u.seen?.includes(n) && !covered.has(n))))
  const pending = unfinished.length || finalFailed
    ? { total: point?.total ?? count, round: (opt.resume?.round ?? 0) + 1, parts: unfinished.sort((a, b) => a.n - b.n), final: finalFailed, ...(finalFailed ? { ...(unfinished.length ? {} : { start }), again: review.again, seen: chief.seen } : {}) }
    : null
  return { markdown: final, agents, pending, questions: mergeQuestions(...questions) }
}
