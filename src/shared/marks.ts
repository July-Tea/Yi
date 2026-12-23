/**
 * 批注：预览页里的高亮与评论。存在文档文件夹的 annotations.json 里，不写进稿子。
 * 一条批注记住划中的原话和前后各一小段文字；稿子改动后按这些重新找到位置，找不到的也留着，不会丢。
 */
export const COLORS = ['yellow', 'green', 'blue', 'pink'] as const
export type MarkColor = (typeof COLORS)[number]

export interface MarkComment {
  id: string
  by: 'me' | 'ai'
  text: string
  at: string
}
export interface Mark {
  id: string
  /** 划在原文上还是译文上 */
  side: 'source' | 'translated'
  /** 没有颜色：只有评论 */
  color?: MarkColor
  quote: string
  prefix: string
  suffix: string
  /** 在全文里的大致位置，0–1：同一句话出现多次时取近的 */
  pos: number
  by: 'me' | 'ai'
  at: string
  comments: MarkComment[]
}

export type MarkOp =
  | { type: 'add'; mark: Mark }
  | { type: 'patch'; id: string; patch: Partial<Pick<Mark, 'color' | 'quote' | 'prefix' | 'suffix' | 'pos'>> }
  | { type: 'comment'; id: string; comment: MarkComment }
  | { type: 'uncomment'; id: string; comment: string }
  | { type: 'remove'; id: string }

/** 主进程与界面共用：同样的操作得到同样的结果。 */
export function applyMark(list: Mark[], op: MarkOp): Mark[] {
  if (op.type === 'add') return [...list.filter((m) => m.id !== op.mark.id), op.mark]
  if (op.type === 'remove') return list.filter((m) => m.id !== op.id)
  return list.flatMap((m) => {
    if (m.id !== op.id) return [m]
    if (op.type === 'patch') { const next = { ...m, ...op.patch }; return next.color || next.comments.length ? [next] : [] }
    if (op.type === 'comment') {
      const known = m.comments.some((c) => c.id === op.comment.id)
      return [{ ...m, comments: known ? m.comments.map((c) => (c.id === op.comment.id ? op.comment : c)) : [...m.comments, op.comment] }]
    }
    const comments = m.comments.filter((c) => c.id !== op.comment)
    return comments.length || m.color ? [{ ...m, comments }] : [] // 没有颜色也没有评论，就什么都不剩了
  })
}

/** 磁盘上读回来的：不合格的条目丢掉，字段补齐。 */
export function readMarks(raw: unknown): Mark[] {
  if (!Array.isArray(raw)) return []
  return raw.flatMap((m): Mark[] => {
    if (typeof m?.id !== 'string' || typeof m.quote !== 'string' || !m.quote) return []
    const comments = (Array.isArray(m.comments) ? m.comments : []).filter((c: MarkComment) => typeof c?.id === 'string' && typeof c.text === 'string')
    const color = COLORS.includes(m.color) ? m.color : undefined
    if (!color && !comments.length) return []
    return [{
      id: m.id, side: m.side === 'translated' ? 'translated' : 'source', color, quote: m.quote, prefix: String(m.prefix ?? ''), suffix: String(m.suffix ?? ''),
      pos: Number.isFinite(m.pos) ? m.pos : 0, by: m.by === 'ai' ? 'ai' : 'me', at: String(m.at ?? ''), comments
    }]
  })
}

// ── 找回位置 ──
/** 只留文字和数字的正文，连同每一截在原文里的起点。空白、标点、Markdown 记号都不参与比对。 */
export interface Haystack { raw: string; norm: string; starts: number[]; offsets: number[] }
const RUN = /[\p{L}\p{N}]+/gu
const lower = (s: string) => { const l = s.toLowerCase(); return l.length === s.length ? l : s }

export function haystack(raw: string): Haystack {
  const starts: number[] = []
  const offsets: number[] = []
  const parts: string[] = []
  let n = 0
  for (const m of raw.matchAll(RUN)) {
    starts.push(n)
    offsets.push(m.index)
    parts.push(lower(m[0]))
    n += m[0].length
  }
  return { raw, norm: parts.join(''), starts, offsets }
}
const normal = (s: string) => haystack(s).norm
function rawAt(h: Haystack, i: number): number {
  let lo = 0
  let hi = h.starts.length - 1
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1
    if (h.starts[mid] <= i) lo = mid
    else hi = mid - 1
  }
  return h.offsets[lo] + i - h.starts[lo]
}

const CONTEXT = 32
/** 划中 raw 里的 [start, end)：记下原话与前后文。 */
export const anchorOf = (raw: string, start: number, end: number): Pick<Mark, 'quote' | 'prefix' | 'suffix' | 'pos'> => ({
  quote: raw.slice(start, end), prefix: raw.slice(Math.max(0, start - CONTEXT), start), suffix: raw.slice(end, end + CONTEXT), pos: start / Math.max(1, raw.length)
})

/** Markdown 片段（AI 给的引文）里的记号去掉，只留读得到的字。 */
export const plainQuote = (md: string) => md.replace(/!\[[^\]]*\]\([^)]*\)/g, ' ').replace(/\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/<[^>]+>/g, '').replace(/[*_`$\\|]/g, '').replace(/\s+/g, ' ').trim()

const tailMatch = (a: string, b: string) => { let n = 0; while (n < a.length && n < b.length && a[a.length - 1 - n] === b[b.length - 1 - n]) n++; return n }
const headMatch = (a: string, b: string) => { let n = 0; while (n < a.length && n < b.length && a[n] === b[n]) n++; return n }
function* occurrences(hay: string, needle: string) {
  let seen = 0
  for (let i = hay.indexOf(needle); i >= 0 && seen < 500; i = hay.indexOf(needle, i + 1), seen++) yield i
}

/** 在现在的正文里找这条批注；找不到返回 null。 */
export function locateMark(h: Haystack, mark: Pick<Mark, 'quote' | 'prefix' | 'suffix' | 'pos'>): { start: number; end: number } | null {
  const quote = normal(mark.quote)
  const before = normal(mark.prefix)
  const after = normal(mark.suffix)
  if (!quote) {
    // 只划了标点或符号：照原样找，取离原处最近的
    let best = -1
    for (const i of occurrences(h.raw, mark.quote)) if (best < 0 || Math.abs(i / h.raw.length - mark.pos) < Math.abs(best / h.raw.length - mark.pos)) best = i
    return best < 0 ? null : { start: best, end: best + mark.quote.length }
  }
  const size = Math.max(1, h.norm.length)
  const score = (from: number, to: number) => tailMatch(h.norm.slice(Math.max(0, from - CONTEXT), from), before) + headMatch(h.norm.slice(to, to + CONTEXT), after) - Math.abs(from / size - mark.pos) * 24
  let best: { from: number; to: number; score: number } | null = null
  const offer = (from: number, to: number) => { const s = score(from, to); if (!best || s > best.score) best = { from, to, score: s } }
  for (const i of occurrences(h.norm, quote)) offer(i, i + quote.length)
  // 中间改过几个字：两头还认得
  if (!best && quote.length >= 40) {
    const [head, tail] = [quote.slice(0, 16), quote.slice(-16)]
    for (const i of occurrences(h.norm, head)) {
      const j = h.norm.indexOf(tail, i + head.length)
      if (j >= 0 && j + 16 - i < quote.length * 1.6 + 20 && j + 16 - i > quote.length * 0.5) offer(i, j + 16)
    }
  }
  // 原话整个改了，前后文还在
  if (!best && before.length >= 10 && after.length >= 10) {
    for (const i of occurrences(h.norm, before)) {
      const from = i + before.length
      const j = h.norm.indexOf(after, from)
      if (j > from && j - from < quote.length * 2 + 40) offer(from, j)
    }
  }
  const hit = best as { from: number; to: number } | null
  if (!hit) return null
  let start = rawAt(h, hit.from)
  let end = rawAt(h, hit.to - 1) + 1
  // 两头的标点（引号、句号）也算在内
  const lead = /^[^\p{L}\p{N}]*/u.exec(mark.quote)![0]
  const trail = /[^\p{L}\p{N}]*$/u.exec(mark.quote)![0]
  if (lead && h.raw.slice(start - lead.length, start) === lead) start -= lead.length
  if (trail && h.raw.slice(end, end + trail.length) === trail) end += trail.length
  return { start, end }
}
