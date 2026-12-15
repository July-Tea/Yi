/**
 * 视觉复核：让带视觉能力的模型对着 PDF 页面图片，逐窗口核对清洗后的 Markdown，
 * 只允许它提出「操作」（改写某段、合并被切开的段、补漏段、删噪声），由代码按护栏逐条执行。
 * 护栏的原则：模型看到的是图，代码守住的是「不丢内容、不编内容」——
 * 补写的文字必须能在该页的 PDF 文本层里找到依据，删除只允许重复内容和明显的页眉页脚碎片。
 */
import { splitParagraphs } from '@shared/paragraphs'
import { Llm, parseJson } from './llm'
import { logger } from './log'
import { tokens } from './verify'

const log = logger('review')

export interface PageSource {
  pages: number
  text(n: number): Promise<string>
  image(n: number, width?: number): Promise<string>
}

export type Op =
  | { op: 'replace'; id: number; text: string }
  | { op: 'merge'; ids: number[] }
  | { op: 'insert_after'; id: number; text: string }
  | { op: 'delete'; id: number }

export interface ReviewStats {
  windows: number
  proposed: number
  applied: Record<string, number>
  rejected: number
  /** 采纳过修改、因此又复核了一轮的次数 */
  rounds?: number
  skipped?: string
}

const IMAGE_LINE = /^!\[[^\]]*\]\(([^)]*)\)/
const isHeading = (p: string) => /^#{1,6}\s/.test(p)
const isFloat = (p: string) => IMAGE_LINE.test(p.trim()) || /^(?:>\s*)?(?:\*\*)?(?:Figure|Fig\.|Table|图|表)\s*\d+/i.test(p) || /^(?:\||<table\b)/i.test(p)
const isProse = (p: string) => !/^(?:#|>|[-*+]\s|\d+\.\s|\$\$|```|~~~|!\[|\||<)/.test(p) && !isFloat(p)
const SENTENCE_END = /[.!?。！？;；:：…)"”’\]*_]\s*$/

const overlap = (small: string[], set: Set<string>) => (small.length ? small.filter((t) => set.has(t)).length / small.length : 1)

/** 按窗口内的段落收集词表，用来判断「这段话原来是否已在文档里」。 */
function tokenSet(paras: string[], skip = -1): Set<string> {
  const s = new Set<string>()
  paras.forEach((p, i) => {
    if (i !== skip) for (const t of tokens(p)) s.add(t)
  })
  return s
}

export interface ApplyResult {
  paragraphs: string[]
  applied: Record<string, number>
  rejected: number
}

/**
 * 执行一批操作。ids 是 paragraphs 的下标；allowed 限定本窗口可改的范围；
 * pageTokens 是窗口内 PDF 文本层的词表（扫描件为 null，此时补写类操作不做依据检查）。
 */
export function applyOps(paragraphs: string[], ops: Op[], allowed: [number, number], pageTokens: Set<string> | null): ApplyResult {
  const nodes = paragraphs.map((text) => ({ text, dead: false, tail: [] as string[] }))
  const applied: Record<string, number> = {}
  let rejected = 0
  const ok = (op: string) => (applied[op] = (applied[op] ?? 0) + 1)
  const inRange = (i: unknown): i is number => Number.isInteger(i) && (i as number) >= allowed[0] && (i as number) <= allowed[1] && !!nodes[i as number] && !nodes[i as number].dead
  const live = () => nodes.filter((n) => !n.dead).map((n) => n.text)
  const supported = (added: string[]) => !pageTokens || !added.length || overlap(added, pageTokens) >= 0.7

  for (const op of ops.slice(0, 16)) {
    try {
      if (op.op === 'replace') {
        if (!inRange(op.id) || typeof op.text !== 'string') throw 0
        const old = nodes[op.id].text
        const next = op.text.trim()
        if (!next || next === old || /!\[[^\]]*\]\(/.test(next) !== /!\[[^\]]*\]\(/.test(old)) throw 0
        const oldTokens = tokens(old)
        const newTokens = tokens(next)
        if (overlap(oldTokens, new Set(newTokens)) < 0.85) throw 0 // 不许借改写删内容
        const oldSet = new Set(oldTokens)
        if (!supported(newTokens.filter((t) => !oldSet.has(t)))) throw 0 // 新增的词必须在该页文本层里有依据
        if (newTokens.length > oldTokens.length * 1.6 + 40) throw 0
        nodes[op.id].text = next
        ok('replace')
      } else if (op.op === 'merge') {
        const ids = op.ids
        if (!Array.isArray(ids) || ids.length < 2 || ids.length > 4 || !ids.every(inRange)) throw 0
        for (let k = 1; k < ids.length; k++) if (ids[k] <= ids[k - 1]) throw 0
        if (!ids.every((id) => isProse(nodes[id].text))) throw 0
        // 被合并的几段之间，只能隔着图/表/图注。
        for (let k = ids[0] + 1; k < ids[ids.length - 1]; k++)
          if (!ids.includes(k) && !nodes[k].dead && !isFloat(nodes[k].text)) throw 0
        let joined = nodes[ids[0]].text
        for (const id of ids.slice(1)) {
          const next = nodes[id].text
          joined = /[-‐]$/.test(joined) && /^[a-z]/.test(next) ? joined.slice(0, -1) + next : joined.trimEnd() + ' ' + next.trimStart()
        }
        nodes[ids[0]].text = joined
        for (const id of ids.slice(1)) nodes[id].dead = true
        ok('merge')
      } else if (op.op === 'insert_after') {
        if (!inRange(op.id) || typeof op.text !== 'string') throw 0
        const text = op.text.trim()
        const t = tokens(text)
        if (t.length < 5 || /^!\[/.test(text)) throw 0
        if (overlap(t, tokenSet(live())) >= 0.85) throw 0 // 文档里其实已经有了
        if (pageTokens && overlap(t, pageTokens) < 0.8) throw 0 // 没有页面文本层依据：不信
        nodes[op.id].tail.push(text)
        ok('insert')
      } else if (op.op === 'delete') {
        if (!inRange(op.id)) throw 0
        const p = nodes[op.id].text.trim()
        if (isHeading(p) || /^(?:\||>|\$\$|<table)/.test(p)) throw 0
        const image = IMAGE_LINE.exec(p)
        const others = nodes.map((n, i) => (i === op.id || n.dead ? '' : n.text))
        if (image) {
          if (!others.some((o) => o.includes(image[1]))) throw 0 // 只删重复的图
        } else {
          const t = tokens(p)
          const duplicate = t.length >= 3 && overlap(t, tokenSet(others)) >= 0.92
          const fragment = t.length <= 12 && !SENTENCE_END.test(p) && !/^(?:\*\*)?(?:Figure|Fig\.|Table|图|表)\s*\d+/i.test(p) && !/^\d+[.)]\s/.test(p)
          if (!duplicate && !fragment) throw 0
        }
        nodes[op.id].dead = true
        ok('delete')
      } else throw 0
    } catch {
      rejected++
    }
  }
  const out: string[] = []
  for (const n of nodes) {
    if (!n.dead) out.push(n.text)
    out.push(...n.tail)
  }
  return { paragraphs: out, applied, rejected }
}

/** 找出窗口内页面文字对应的段落范围（依据 PDF 文本层）。找不到返回 null。 */
export function alignRange(paragraphs: string[], pageTokens: Set<string>): [number, number] | null {
  let first = -1
  let last = -1
  paragraphs.forEach((p, i) => {
    const t = tokens(p)
    if (t.length >= 6 && overlap(t, pageTokens) >= 0.6) {
      if (first < 0) first = i
      last = i
    }
  })
  return first < 0 ? null : [first, last]
}

const SYSTEM = `你是学术论文的版面复核员。我会给你 PDF 的一到两页图片，以及从这份 PDF 清洗出来的 Markdown 段落，每段前有编号 [P数字]。
请对着页面图片核对这些段落是否忠实还原了页面，只查下面几类问题：
1. 漏文字：页面上有正文、图注、表注，但段落里没有（用 insert_after 补上，文字必须逐字照页面抄，不得翻译、概括）。
2. 断段：一个句子或段落被图、表、图注或分栏/换页切成了两段（用 merge，ids 按阅读顺序给出；中间隔着的图表保持原位，会落在合并后的段落之后）。
3. 文字残缺或错位：某段缺了半句、混入了别处的句子（用 replace，给出整段改后的文字）。
4. 噪声：页眉、页脚、页码、图内坐标轴文字等碎片，或重复出现的同一图片/同一段（用 delete）。
双栏版面的阅读顺序是先左栏后右栏。不要润色、不要纠正原文里的拼写、不要改动公式与引用编号。没有把握就不要动。
只输出 JSON，不要其它文字：
{"ops":[{"op":"replace","id":3,"text":"..."},{"op":"merge","ids":[5,7]},{"op":"insert_after","id":9,"text":"..."},{"op":"delete","id":12}]}
页面没有问题时输出 {"ops":[]}。最多 12 项。`

export interface ReviewOptions {
  llm: Llm
  pdf: PageSource
  signal?: AbortSignal
  onProgress?: (current: number, total: number) => void
  /** 每个窗口的页数 */
  windowPages?: number
  /** 超过这个页数的文档不做视觉复核（成本护栏） */
  maxPages?: number
  /** 每个窗口最多反复复核几轮（默认 3） */
  maxRounds?: number
}

export async function reviewWithVision(markdown: string, opt: ReviewOptions): Promise<{ markdown: string; stats: ReviewStats }> {
  const stats: ReviewStats = { windows: 0, proposed: 0, applied: {}, rejected: 0 }
  const per = opt.windowPages ?? 2
  const maxPages = opt.maxPages ?? 60
  if (opt.pdf.pages > maxPages) return { markdown, stats: { ...stats, skipped: `页数 ${opt.pdf.pages} 超过上限 ${maxPages}` } }
  let paragraphs = splitParagraphs(markdown)
  const total = Math.ceil(opt.pdf.pages / per)

  for (let w = 0; w < total; w++) {
    opt.signal?.throwIfAborted()
    opt.onProgress?.(w, total)
    const pages = Array.from({ length: Math.min(per, opt.pdf.pages - w * per) }, (_, k) => w * per + k + 1)
    const pageText = await Promise.all(pages.map((n) => opt.pdf.text(n)))
    const pageTokens = new Set(pageText.flatMap((t) => tokens(t)))
    const hasText = pageTokens.size >= 40

    const images = await Promise.all(pages.map((n) => opt.pdf.image(n)))
    stats.windows++
    // 收敛：改完重新对照页面再看一遍，直到模型提不出新问题（或没有一条被采纳）为止。
    let stop = false
    for (let round = 1; round <= (opt.maxRounds ?? 3) && !stop; round++) {
      opt.signal?.throwIfAborted()
      let range = hasText ? alignRange(paragraphs, pageTokens) : null
      if (!range) {
        // 扫描件或对不上：按页码比例估计该窗口对应的段落。
        const n = paragraphs.length
        range = [Math.floor((n * (pages[0] - 1)) / opt.pdf.pages), Math.min(n - 1, Math.ceil((n * pages[pages.length - 1]) / opt.pdf.pages))]
      }
      const lo = Math.max(0, range[0] - 2)
      const hi = Math.min(paragraphs.length - 1, range[1] + 2)
      if (hi < lo) break
      const listing = paragraphs
        .slice(lo, hi + 1)
        .map((p, k) => `[P${lo + k}] ${p}`)
        .join('\n\n')
      let reply: string
      try {
        reply = await opt.llm.chat({
          system: SYSTEM,
          user: `这是第 ${pages.join('、')} 页（共 ${opt.pdf.pages} 页）。${round > 1 ? '这是修改后的第 ' + round + ' 轮核对，请再检查是否还有遗留问题。' : ''}待核对的段落：\n\n${listing}`,
          images,
          maxTokens: 6000,
          tag: `vision p${pages[0]}-${pages[pages.length - 1]} r${round}`
        })
      } catch (e) {
        if (opt.signal?.aborted) throw e
        const status = (e as { status?: number }).status
        // 接口不支持图片（400/404/415/422）时整体放弃视觉复核，不影响文档。
        if (status && [400, 404, 415, 422].includes(status)) {
          stats.skipped = `接口拒绝图片输入（${status}）`
          log.warn(stats.skipped)
          return { markdown: paragraphs.join('\n\n') + '\n', stats }
        }
        log.warn(`窗口 ${w + 1}/${total} 复核失败，跳过: ${e instanceof Error ? e.message : e}`)
        break
      }
      let ops: Op[] = []
      try {
        const parsed = parseJson<{ ops?: Op[] } | Op[]>(reply)
        ops = Array.isArray(parsed) ? parsed : (parsed.ops ?? [])
      } catch (e) {
        log.warn(`窗口 ${w + 1}/${total} 回复不是有效 JSON，跳过: ${e instanceof Error ? e.message : e}`)
        break
      }
      stats.proposed += ops.length
      if (!ops.length) break // 模型认为没有问题：这一窗口收敛
      const result = applyOps(paragraphs, ops, [lo, hi], hasText ? pageTokens : null)
      paragraphs = result.paragraphs
      stats.rejected += result.rejected
      const applied = Object.values(result.applied).reduce((a, b) => a + b, 0)
      for (const [k, v] of Object.entries(result.applied)) stats.applied[k] = (stats.applied[k] ?? 0) + v
      stats.rounds = (stats.rounds ?? 0) + 1
      log.info(`窗口 ${w + 1}/${total}（页 ${pages.join(',')}）第 ${round} 轮：提出 ${ops.length} 项，采纳 ${JSON.stringify(result.applied)}，拒绝 ${result.rejected}`)
      if (!applied) stop = true // 提了意见但全被护栏拒绝：再问也是同样结果
    }
  }
  opt.onProgress?.(total, total)
  return { markdown: paragraphs.join('\n\n') + '\n', stats }
}
