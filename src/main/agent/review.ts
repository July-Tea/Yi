/**
 * 复核阶段：几个 Agent 并行各管一段，再由一个终审 Agent 看全篇。
 * 每个 Agent 只改自己那份文件。过不过由它自己对照原页判断，程序只提醒，不拦也不退回；没跑成的保留改前版本。
 */
import { MODEL_ERROR, reasonOf } from '../reason'
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { PdfRect } from '@shared/pdf-location'
import type { AgentActivity, ReviewFlow, ReviewStage, ReviewQuestion } from '@shared/types'
import type { ModelConf } from '../llm'
import { logger } from '../log'
import { splitParagraphs } from '@shared/paragraphs'
import { mergeQuestions } from '@shared/questions'
import { tokens } from '../verify'
import { compareTable, describeDiffs, findTable, tableQuestions, type TableEvidence } from '../table-diff'
import { describeMissing, type Missing } from '../coverage'
import { checkReply, formatProblems, gate, localGate, splitParts } from './check'
import { dispatchTool, tableRange, swapRange, type Fix } from './dispatch'
import { describeEdges, handoverTool, receivePrompt, takeHandover, type Passed } from './handover'
import { FINAL_GOAL, FINAL_SYSTEM, FIX_SYSTEM, PART_SYSTEM, TABLE_SYSTEM } from './prompt'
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
  concurrency?: number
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
  /** 工作流的挂起原因也属于未完成。 */
  strictCompletion?: boolean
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
  parts: { n: number; text: string }[]
  final: boolean
  /** 只差终审时：它从哪份稿子开始、要重看哪几页；补跑时照这个接着做，不再核对一遍表格 */
  start?: string
  again?: ReviewFlow['again']
  /** 当时存下的稿子是哪一份（由存稿子的地方填）；之后改过就不能接着做 */
  saved?: string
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
  const caption = blocks.slice(own[0], own[1] + 1).find((b) => b.startsWith('>'))
  return (caption ?? blocks[at]).replace(/^[>*_#|\s]+/, '').split('\n')[0].replace(/[*_]+/g, '').slice(0, 40)
}

export async function reviewWithAgents(markdown: string, opt: ReviewOptions): Promise<{ markdown: string; agents: AgentStat[]; pending: Pending | null; questions: ReviewQuestion[] }> {
  const { raw, workdir, signal } = opt
  const resumed = opt.resume ? resumeSegments(markdown, opt.resume.parts) : null
  const segments: Segment[] = resumed ?? splitParts(markdown).map((text, i) => ({ text, n: i + 1 }))
  const targets = segments.flatMap((s, i) => (s.n === undefined ? [] : [i]))
  const unfinished: Pending['parts'] = []
  const questions: ReviewQuestion[][] = []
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
  const report = () => opt.onProgress?.(done, total, activity.map((a) => ({ ...a })), { ...flow, looked: [...flow.looked], copied: [...flow.copied], rechecked: [...flow.rechecked] })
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
    toolsFor?: (file: string, say: Say) => AgentTool[]
    /** 已经列在进度里的那一行，接着用 */
    live?: AgentActivity
  }
  const show = (stage: ReviewStage, name: string, doing: string, more?: Partial<AgentActivity>): AgentActivity => { const live = { stage, name, doing, ...more }; activity.push(live); report(); return live }
  const work = async (task: Task): Promise<{ text: string; stat: AgentStat; reply: string }> => {
    const { name, before, problems } = task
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
        cwd: workdir,
        readable: [name, ...(task.readable ?? [])],
        editable: name,
        tools: [...tools, uncertainTool(asked)],
      asked,
        toolsFor: (draft) => [checkTool(draft, problems, task.remind), ...(opt.render ? [renderTool(draft, opt.render)] : []), ...(task.toolsFor?.(draft, (doing, page) => { Object.assign(live, { doing, page }); report() }) ?? [])],
        maxTurns: task.maxTurns,
        timeoutMs: 15 * 60_000,
        signal,
        onStep: (tool, args) => {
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
      const accepted = !failed && !lost
      if (accepted) out = after
      stat = { name, turns: r.turns, toolCalls: r.toolCalls, accepted, stopped: r.stopped, ...(failed ? { failed } : accepted ? {} : { rejected: 1 }) }
    } catch (e) {
      if (signal.aborted) throw e
      stat = { name, turns: 0, toolCalls: {}, accepted: false, failed: true, stopped: reasonOf(e) }
    }
    if (!stat.failed) questions.push(asked)
    log.info(`${name}：${stat.turns} 轮，工具 ${JSON.stringify(stat.toolCalls)}，${stat.failed ? '失败' : stat.accepted ? '采纳' : '退回'}${stat.stopped ? '，' + stat.stopped : ''}，${Date.now() - t}ms`)
    done++
    Object.assign(live, { done: true, retrying: false, failed: stat.failed, doing: stat.failed ? `保留原稿，${stat.stopped}` : !stat.accepted ? '未采纳，保留原稿' : stat.toolCalls.edit || out !== before ? `完成，改了 ${stat.toolCalls.edit || 1} 次` : '完成，无需修改' })
    report()
    if (task.spare) delete stat.failed
    agents.push(stat)
    return { text: out, stat, reply }
  }
  /** 一样一样并行做，最多几个同时 */
  const each = async <T>(list: T[], job: (item: T, i: number) => Promise<void>) => {
    let next = 0
    await Promise.all(Array.from({ length: Math.min(opt.concurrency ?? 5, list.length) }, async () => { while (next < list.length) { const i = next++; await job(list[i], i) } }))
  }

  /** 逐页对照和重新截图：分段、接上文、终审都用 */
  const pageKit = (draft: string, say: Say, seenPages: number[], pages?: number[], focus?: number[]): AgentTool[] => {
    for (const n of pagesSeen(draft)) note(seenPages, n) // 接着上次做的，看过的页先补上
    return [
    ...(opt.render && opt.pageTexts?.length ? [comparePageTool(draft, {
      texts: opt.pageTexts, image: (n) => opt.pdf.image(n), render: opt.render, pages, focus,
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
  const hasNext = (i: number) => segments[i + 1]?.n !== undefined
  const settle = (i: number, after: string) => {
    const { own, passed } = takeHandover(after)
    if (passed && hasNext(i)) { results[i] = own; incoming.set(i + 1, passed) }
    else {
      results[i] = own + (passed?.text ?? '')
      if (passed) leftovers.push(`${passed.note}（从「${passed.text.replace(/\s+/g, ' ').trim().slice(0, 60)}」起）`)
    }
  }
  flow.mine = [...new Set(targets.flatMap((i) => pagesOf[i] ?? []))].sort((a, b) => a - b)
  // 先按顺序全列出来：谁先开始都不打乱次序
  const rows = new Map(targets.map((i) => [i, show('part', `第 ${segments[i].n} 部分`, '排队中', { waiting: true })]))
  await each(targets, async (i) => {
    const { text: part, n } = segments[i]
    const mine = holesIn(markdown, part, holes)
    const abreast = (await opt.layoutHints?.(part, true).catch(() => '')) ?? ''
    const { text: after, stat } = await work({
      name: `part-${String(n).padStart(2, '0')}.md`, label: `第 ${n} 部分`, stage: 'part', live: rows.get(i), system: PART_SYSTEM, before: part, maxTurns: turnsFor(pagesOf[i]?.length ?? 0, 20), layout: true,
      prompt: `请复核 part-${String(n).padStart(2, '0')}.md。` + (pagesOf[i]?.length ? `你负责原页第 ${pagesOf[i].join('、')} 页，每一页都要看。` : '') + abreast + listed('程序把原页的文字往回找，这一段附近有这些没找到。逐条看原页：是正文就照原页补到该在的位置；是页眉页脚、图里的字这类就不管：', describeMissing(mine)) + describeEdges(segments[i - 1]?.text, segments[i + 1]?.text),
      problems: (current) => gate(part, current, raw, witness),
      toolsFor: (draft, say) => [
        // 一页都没分到的（对不上原页）：全文哪一页都能打开，由它自己找
        ...(pagesOf[i]?.length ? pageKit(draft, say, flow.looked, pagesOf[i]) : pageKit(draft, say, flow.looked, undefined, [])), handoverTool(draft, !hasNext(i))]
    })
    settle(i, after)
    if (stat.failed) unfinished.push({ n: n!, text: part })
  })
  // 接口处断开的，从前往后一段段接；接不全的继续往后交。一段等前一段接完才动，不会两个人同时改
  for (let i = 1; i < segments.length; i++) {
    const passed = incoming.get(i)
    if (!passed) continue
    signal.throwIfAborted()
    total++
    const own = results[i]
    const before = passed.text + own
    const name = `relay-${String(segments[i].n).padStart(2, '0')}.md`
    const { text: after, stat } = await work({
      name, label: `第 ${segments[i].n} 部分的接缝`, stage: 'part', system: PART_SYSTEM, before, maxTurns: 20, spare: true, layout: true,
      prompt: receivePrompt(name, passed, own, !hasNext(i)) + describeEdges(undefined, segments[i + 1]?.text),
      problems: (current) => gate(before, current, raw, witness),
      toolsFor: (draft, say) => [...pageKit(draft, say, flow.looked, pagesOf.length ? [...new Set([...pagesOf[i - 1].slice(-2), ...pagesOf[i]])] : undefined, []), handoverTool(draft, !hasNext(i))]
    })
    settle(i, after)
    if (stat.stopped) leftovers.push(`${passed.note}（第 ${segments[i].n} 部分没接成）`)
  }
  // 上次只差终审，稿子也没再动过：直接从终审接着做
  const ongoing = opt.resume?.final && !opt.resume.parts.length ? opt.resume.start : undefined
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
  const unchecked = ongoing === undefined ? evidence : []
  total += unchecked.length
  const sheets = unchecked.map((e, k) => show('table', `表格 ${k + 1}`, '排队中', { waiting: true, page: e.spots[0]?.page }))
  await each(unchecked, async (e, k) => {
    const blocks = splitParagraphs(joined)
    const at = findTable(blocks, e)
    if (at < 0) { done++; Object.assign(sheets[k], { done: true, waiting: false, doing: '稿子里没找到这张表，跳过' }); return report() }
    const range = tableRange(blocks, at)
    const before = blocks.slice(range[0], range[1] + 1).join('\n\n') + '\n'
    const rest = [...blocks.slice(0, range[0]), ...blocks.slice(range[1] + 1)].join('\n\n')
    const problems = (current: string) => localGate(before, current, { raw, witness: seen, elsewhere: rest })
    const name = `table-${String(k + 1).padStart(2, '0')}.md`
    const { text: after } = await work({
      name, label: `表格 ${k + 1}`, stage: 'table', live: sheets[k], system: TABLE_SYSTEM, before, maxTurns: 30, spare: true,
      prompt: `请核对 ${name} 里的表格，它在原页第 ${e.spots.map((s) => s.page).join('、')} 页。` + (e.blind ? listed('另有人没看稿子、只看原页截图抄了一份，和稿子不一致的地方：', describeDiffs(compareTable(blocks[at], e))) || '\n\n另有人只看原页截图抄了一份，和稿子一致。' : ''),
      problems, remind: (current) => doubts(current, [e]),
      toolsFor: () => (opt.pdf.photo ? [originalTool(e.spots, opt.pdf.photo.bind(opt.pdf))] : [])
    })
    if (after !== before) joined = swapRange(joined, before, after) ?? joined
  })
  signal.throwIfAborted()

  // 三、总控：看全局，小处自己改，整块的派人改
  const live = show('final', '终审', '准备中：挑出要复查的页', { waiting: false })
  const asked = questions.flat()
  const review = (() => {
    const texts = opt.pageTexts
    if (!texts?.length) return { pages: [] as number[], said: '', again: [] }
    const old = new Set(splitParagraphs(markdown))
    const failed = unfinished.flatMap((u) => pagesOf[segments.findIndex((s) => s.n === u.n)] ?? [])
    const groups: [string, number[]][] = [
      ['前面没看成，要从头仔细看', failed],
      ['前面改动过', pagesWith(joined, texts, (b) => !old.has(b))],
      ['两段相接', pagesOf.flatMap((p, i) => (i && p.length ? [p[0]] : []))],
      ['留有疑点', pagesWith(joined, texts, (b) => asked.some((q) => b.includes(q.where)))],
      ['原页有字、稿子里没找到', (opt.missing?.(joined) ?? []).map((m) => m.page)]
    ]
    const tidy = (list: number[]) => [...new Set(list)].sort((a, b) => a - b)
    const pages = tidy(groups.flatMap(([, p]) => p))
    return {
      pages,
      again: pages.map((page) => ({ page, why: groups.find(([, p]) => p.includes(page))![0].replace(/，.*/, '') })),
      said: listed('要重看的页：', groups.flatMap(([why, p]) => (p.length ? [`${why}：第 ${tidy(p).join('、')} 页`] : [])))
    }
  })()
  if (ongoing !== undefined && opt.resume!.again) { review.again = opt.resume!.again; review.pages = review.again.map((a) => a.page) }
  flow.again = review.again
  report()
  const hints = review.said + ((await opt.layoutHints?.(joined).catch(() => '')) ?? '') +
    listed('前面的人拿不准、留给用户的。你能对照原页定下来的就改好，定不了的不动：', asked.map((q) => `「${q.where.slice(0, 80)}」${q.question}`)) +
    listed('分段之间断开、还没接好的，对照原页接好：', leftovers) +
    listed('单表核对之后，这些格子仍和独立抄录的不一致，定夺一下：', doubts(joined)) +
    listed('程序把原页的文字往回找，稿子里没找到这些。逐条看原页，是正文就补上，是版面噪声或图里的字就不管：', describeMissing(opt.missing?.(joined) ?? []))
  const start = joined
  const fixed: Fix[] = []
  let jobs = 0
  const whole = (current: string) => [...gate(start, current, raw, seen), ...formatProblems(current, raw)]
  const chief = await work({
    name: 'full.md', label: '终审', stage: 'final', system: FINAL_SYSTEM, prompt: FINAL_GOAL + hints, before: start, readable: ['raw.md'], maxTurns: turnsFor(review.pages.length, 60), layout: true, goal: true, live,
    problems: whole,
    remind: (current) => [...doubts(current), ...describeMissing(opt.missing?.(current) ?? []).map((m) => '原页有、稿子里没找到。' + m)].slice(0, 60),
    toolsFor: (draft, say) => [...pageKit(draft, say, flow.rechecked, undefined, review.pages), dispatchTool({
      file: draft, history: fixed,
      run: async (piece, order, current) => {
        const n = ++jobs
        total++
        const name = `fix-${String(n).padStart(2, '0')}.md`
        const mine = evidence.filter((e) => findTable(splitParagraphs(piece), e) >= 0)
        const others = swapRange(current, piece, '') ?? ''
        const r = await work({
          name, label: `修改 ${n}`, stage: 'final', system: FIX_SYSTEM, prompt: `请修改 ${name}。\n\n${order}`, before: piece, maxTurns: 30, spare: true,
          problems: (after) => localGate(piece, after, { raw, witness: seen, elsewhere: others }), remind: (after) => doubts(after, mine),
          toolsFor: () => (mine.length && opt.pdf.photo ? [originalTool(mine.flatMap((e) => e.spots), opt.pdf.photo.bind(opt.pdf))] : [])
        })
        return { after: r.text, said: r.stat.stopped ? `没做完：${r.stat.stopped}` : r.reply }
      }
    })]
  })
  const final = chief.text
  // 到最后仍和 PDF 文字层对不上的格子，不替用户做主
  questions.push(tableQuestions(final, evidence))
  await rm(workdir, { recursive: true, force: true })
  const finalFailed = !!agents.find((a) => a.name === 'full.md')?.failed
  const pending = unfinished.length || finalFailed
    ? { total: resumed ? opt.resume!.total : targets.length + 1, parts: unfinished.sort((a, b) => a.n - b.n), final: finalFailed, ...(finalFailed && !unfinished.length ? { start, again: review.again } : {}) }
    : null
  return { markdown: final, agents, pending, questions: mergeQuestions(...questions) }
}
