/**
 * 笔记里的引用。写法是普通链接：`[p.4](#quote "完整的原话")`，或指着一条批注的 `[p.4](#mark-<id> "原话")`；
 * 原话整段留在正文里的，是引用块加末尾的链接：`> 原话 [p.4](#quote)`。别的软件里都只是普通 Markdown。
 * 旧写法 `[原话](#quote)`、`> 原话 [原文](#mark-<id>)` 照样认，不改文件。
 */
import { haystack, locateMark, type Haystack, type Mark } from './marks'
import { paragraphLines } from './paragraphs'

export type CiteKind = 'chip' | 'quote'
export interface CiteLink {
  /** 链接在笔记里的位置 */
  from: number
  to: number
  /** chip 收成一个小出处；quote 是引用块末尾的那一行出处 */
  kind: CiteKind
  label: string
  href: string
  /** 引的原话；只指着一条批注、没带原话的为 null */
  quote: string | null
  /** 引用块里这一段的起点（含 > ） */
  start: number
}

const LINK = /\[((?:\\.|[^\[\]\\\n]|\[[^\[\]\n]*\])*)\]\(#(quote|mark-[\w-]+)(?:[ \t]+"((?:\\.|[^"\\\n])*)")?\)/g
const unescape = (s: string) => s.replace(/\\([!-/:-@[-`{-~])/g, '$1')
/** 链接标题里会出岔子的字符；竖线是怕写在表格里 */
const escapeTitle = (s: string) => s.replace(/\s+/g, ' ').trim().replace(/[\\"&|]/g, '\\$&')
/** 程序写的出处：页码、章节号，或什么都不知道时的「原文」 */
export const isPlace = (label: string) => /^(?:原文|p\.\d+|\d{1,3}(?:\.\d+)*|[A-Z](?:\.\d+)+)$/.test(label)
/** 一句话已经说完：后面跟着的引文只是出处，收起来不影响读 */
export const saidAll = (before: string) => /[。！？!?.；;…][”"’'）)】\]*_~]*$/.test(before.replace(LINK, '').trimEnd())

export const citeLink = (label: string, href: string, quote?: string) => `[${label}](${href}${quote ? ` "${escapeTitle(quote)}"` : ''})`
/** 引用块：开头像列表、标题的转义一下，免得被认成别的 */
export const citeBlock = (label: string, href: string, quote: string) => `> ${quote.replace(/\s+/g, ' ').trim().replace(/^(\d+)([.)] )/, '$1\\$2').replace(/^([#>+-])(?=[ #>])/, '\\$1')} [${label}](${href})`

export function citesIn(note: string): CiteLink[] {
  if (!note.includes('](#')) return []
  return [...note.matchAll(LINK)].flatMap((m): CiteLink[] => {
    const [from, to] = [m.index, m.index + m[0].length]
    if (note[from - 1] === '!') return []
    // 这一段从哪里起：上一个空行（引用块里只有 > 的行也算）
    let start = note.lastIndexOf('\n', from - 1) + 1
    const quoted = /^ {0,3}>/.test(note.slice(start, from))
    while (start > 0) {
      const prev = note.lastIndexOf('\n', start - 2) + 1
      const line = note.slice(prev, start - 1)
      if (!line.replace(/^ {0,3}>/, quoted ? '' : '>').trim() || (quoted && !/^ {0,3}>/.test(line))) break
      start = prev
    }
    const before = note.slice(start, from)
    const href = '#' + m[2]
    const label = unescape(m[1])
    const said = m[3] === undefined ? null : unescape(m[3])
    if (quoted) {
      const body = unescape(before.replace(/^ {0,3}>[ \t]?/gm, '')).replace(/\s+/g, ' ').trim()
      const last = !note.slice(to, (note + '\n').indexOf('\n', to)).trim() && !/^\n {0,3}>[ \t]*\S/.test(note.slice(to + /^[ \t]*/.exec(note.slice(to))![0].length))
      if (body && last && (said !== null || isPlace(label))) return [{ from, to, kind: 'quote', label, href, quote: said ?? body, start }]
    }
    if (said !== null) return [{ from, to, kind: 'chip', label, href, quote: said, start }]
    if (href !== '#quote') return label === '原文' || /^p\.\d+$/.test(label) ? [{ from, to, kind: 'chip', label, href, quote: null, start }] : []
    // 旧写法：话已经说完、后面又贴一遍原话的才收；嵌在句子里的（见 [原话]）收了句子就断了
    return !isPlace(label) && saidAll(before) ? [{ from, to, kind: 'chip', label: '原文', href, quote: label, start }] : []
  })
}

// ── 稿子里的原话 ──
const blank = (s: string) => ' '.repeat(s.length)
/** 不算正文的地方换成等长的空格，位置不变：脚注号、链接地址、注释、标签 */
const mask = (doc: string) => doc
  .replace(/<!--[\s\S]*?-->/g, blank).replace(/\[\^[^\]\s]+\]/g, blank).replace(/<sup>\s*[\d,–-]+\s*<\/sup>/gi, blank).replace(/<\/?[a-z][^>\n]*>/gi, blank)
  .replace(/!\[[^\]\n]*\]\([^)\n]*\)/g, blank).replace(/(?<=\])\((?:#|https?:)[^)\n]*\)/g, blank)
const bareTex = (s: string) => s.replace(/\\[a-zA-Z]+/g, ' ')

/** 找一句原话：先照样找；里面有公式、脚注号，两边写法不同的，认两头 */
export function findQuote(h: Haystack, quote: string, near?: Partial<Pick<Mark, 'prefix' | 'suffix' | 'pos'>>): { start: number; end: number } | null {
  const at = (q: string) => locateMark(h, { quote: q, prefix: near?.prefix ?? '', suffix: near?.suffix ?? '', pos: near?.pos ?? 0 })
  if (!haystack(quote).norm) return null
  const bare = bareTex(mask(quote))
  const hit = at(quote) ?? (bare !== quote ? at(bare) : null)
  if (hit) return hit
  const norm = haystack(bare).norm
  if (norm.length < 20) return null
  // AI 在头上、尾上添过几个字（「截至三月，……」）：掐掉那一小截再找
  const parts = bare.split(/(?<=[，,；;：:])/)
  for (const some of parts.length > 1 ? [parts.slice(1), parts.slice(0, -1)] : []) {
    const rest = some.join('').replace(/[，,；;：:]\s*$/, '')
    if (haystack(rest).norm.length < Math.max(12, norm.length * 0.6)) continue
    const part = at(rest)
    if (part) return part
  }
  for (const n of [16, 10]) {
    const [head, tail] = [norm.slice(0, n), norm.slice(-n)]
    for (let i = h.norm.indexOf(head); i >= 0; i = h.norm.indexOf(head, i + 1)) {
      const j = h.norm.indexOf(tail, i + n)
      if (j < 0) break
      if (j + n - i <= norm.length * 1.8 + 30) return { start: rawOf(h, i), end: rawOf(h, j + n - 1) + 1 }
    }
  }
  return null
}
function rawOf(h: Haystack, i: number) {
  let lo = 0
  let hi = h.starts.length - 1
  while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (h.starts[mid] <= i) lo = mid; else hi = mid - 1 }
  return h.offsets[lo] + i - h.starts[lo]
}

const ABBR = /(?:^|[\s(（[])(?:[A-Z]|al|e\.g|i\.e|cf|vs|etc|resp|approx|ca|Figs?|Eqs?|Secs?|Tabs?|Refs?|Chs?|Nos?|Vol|pp?|Dr|Mr|Mrs|Ms|Prof|St|Jr|Sr|Inc|Ltd|Co|Corp|U\.S|U\.K|Ph\.D|(?:[A-Z]\.)+[A-Z])$/
/** 一段里的各句，合起来不漏字。小数、缩写、人名缩写、公式里的点不算句号 */
export function sentencesOf(text: string): { from: number; to: number }[] {
  const out: { from: number; to: number }[] = []
  let from = 0
  let math = false
  const cut = (to: number) => { if (text.slice(from, to).trim()) out.push({ from: from + /^\s*/.exec(text.slice(from, to))![0].length, to }); from = to }
  for (let i = 0; i < text.length; i++) {
    const c = text[i]
    if (c === '\\') { i++; continue }
    if (c === '$') { if (text[i + 1] === '$') i++; math = !math && text.indexOf('$', i + 1) > 0; continue }
    if (math) continue
    if (c === '\n' && /^\n\s*(?:[-*+]|\d{1,3}[.)])\s/.test(text.slice(i, i + 12))) { cut(i); continue }
    if (!/[。！？.!?]/.test(c)) continue
    let end = i + 1
    while (/[。！？.!?]/.test(text[end] ?? '')) end++
    end += /^(?:[”"’'）)】\]」』]|\*+(?=\s|$|\[|<)|\[\^[^\]\s]+\]|<sup>[^<]*<\/sup>)*/.exec(text.slice(end))![0].length
    if (/[.!?]/.test(c)) {
      const next = /^(\s*)(\S?)/.exec(text.slice(end))!
      if (next[2] && (!next[1] ? !/[\u3400-\u9fff]/.test(next[2]) : /[\p{Ll}\d,;:)]/u.test(next[2]) && !/^\s+\d+[ %]/.test(text.slice(end)))) { i = end - 1; continue }
      if (c === '.' && end === i + 1 && next[2] && ABBR.test(text.slice(Math.max(0, i - 12), i))) continue
    }
    cut(end)
    i = end - 1
  }
  cut(text.length)
  return out
}

/** 放进笔记、显示在卡片里的样子：去掉脚注号、链接、强调和行首的记号，公式留着 */
export function plainSentence(raw: string): string {
  const tidy = raw.replace(/<!--[\s\S]*?-->/g, '').replace(/\[\^[^\]\s]+\]/g, '').replace(/<sup>\s*[\d,–-]+\s*<\/sup>/gi, '').replace(/!\[[^\]]*\]\([^)]*\)/g, '').replace(/<\/?[a-z][^>\n]*>/gi, '')
    .replace(/^\s*(?:>\s*)*(?:(?:[-*+]|\d{1,3}[.)])\s+|#{1,6}\s+)?/, '').replace(/\n\s*>[ \t]?/g, '\n')
  return tidy.split(/(\$[^$]+\$)/).map((s, i) => (i % 2 ? s : s.replace(/\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/(\*{1,3})(?=\S)([^*]*\S)\1/g, '$2'))).join('').replace(/\s+/g, ' ').trim()
}
/** 几句接起来：中文之间不留空格 */
export const joinSentences = (list: string[]) => list.reduce((a, b) => a + (!a || /[\u3000-\u303f\u3400-\u9fff\uff00-\uffef]$/.test(a) ? '' : ' ') + b, '')

export interface CiteSpot {
  /** 引到的那一段（跨段时是几段）的各句 */
  sentences: { text: string; para: number; on: boolean }[]
  /** 引的不是整句 */
  partial: boolean
  /** 所在的章节 */
  section: { number?: string; title: string } | null
  /** 引到的第一段是第几段、第几句，对照译文找原文用 */
  block: number
  nth: number[]
}
export interface CiteDoc { text: string; hay: Haystack; raw: Haystack; blocks: { from: number; to: number }[] }
export function citeDoc(text: string): CiteDoc {
  const lines = text.split('\n')
  const starts: number[] = []
  let at = 0
  for (const l of lines) { starts.push(at); at += l.length + 1 }
  return { text, hay: haystack(mask(text)), raw: haystack(text), blocks: paragraphLines(lines).map(([a, b]) => ({ from: starts[a], to: starts[b] + lines[b].length })) }
}

const PROSE = /^\s*(?:\||```|~~~|\$\$|\\\[|<|!\[|#{1,6}\s)/
const pieces = (text: string) => (PROSE.test(text) ? [{ from: 0, to: text.length }] : sentencesOf(text))
/** 原话在稿子的哪一段、哪几句 */
export function citeSpot(doc: CiteDoc, quote: string, near?: Partial<Pick<Mark, 'prefix' | 'suffix' | 'pos'>>): CiteSpot | null {
  const hit = findQuote(doc.hay, quote, near) ?? findQuote(doc.raw, quote, near)
  if (!hit) return null
  const first = doc.blocks.findIndex((b) => b.to > hit.start)
  let last = doc.blocks.length - 1
  while (last > first && doc.blocks[last].from >= hit.end) last--
  if (first < 0 || last < first || last - first > 12) return null
  const sentences: CiteSpot['sentences'] = []
  const nth: number[] = []
  for (let k = first; k <= last; k++) {
    const { from, to } = doc.blocks[k]
    const block = doc.text.slice(from, to)
    if (/^\s*<!--/.test(block)) continue
    if (PROSE.test(block)) { // 表格、公式、标题：只有引到的那几个字，没有整句可补
      const text = plainSentence(k === first ? quote : block)
      if (text) sentences.push({ text, para: k, on: true })
      continue
    }
    pieces(block).forEach((s, i) => {
      const text = plainSentence(block.slice(s.from, s.to))
      if (!text) return
      const on = from + s.from < hit.end && from + s.to > hit.start && !!haystack(doc.text.slice(Math.max(hit.start, from + s.from), Math.min(hit.end, from + s.to))).norm
      if (on && k === first) nth.push(i)
      sentences.push({ text, para: k, on })
    })
  }
  if (!sentences.some((s) => s.on)) return null
  const norm = (s: string) => haystack(bareTex(mask(s))).norm
  return { sentences, partial: norm(quote).length < norm(wholeOf(sentences)).length * 0.97, section: sectionAt(doc.text, hit.start), block: first, nth }
}
export const wholeOf = (list: CiteSpot['sentences']) => joinSentences(list.filter((s) => s.on).map((s) => s.text))

function sectionAt(text: string, at: number): CiteSpot['section'] {
  let title: string | null = null
  let n = 0
  for (const m of text.slice(0, at).matchAll(/^ {0,3}(#{1,6})[ \t]+(.+)$/gm)) title = n++ === 0 && m[1] === '#' ? null : m[2] // 第一个大标题是论文名
  if (!title) return null
  const said = plainSentence(title).replace(/\s+#+$/, '')
  const number = /^(\d{1,2}(?:\.\d+)*|[A-Z](?:\.\d+)+)[.．、]?\s+(?=\S)/.exec(said)
  return { ...(number ? { number: number[1] } : {}), title: said }
}

/** 译文里的一处对应原文的哪些字：两边段数一样才对得上；句数也一样就精确到句 */
export function sourceOf(translated: CiteDoc, source: CiteDoc, spot: CiteSpot): string | null {
  if (translated.blocks.length !== source.blocks.length) return null
  const block = source.text.slice(source.blocks[spot.block].from, source.blocks[spot.block].to)
  const [mine, theirs] = [pieces(translated.text.slice(translated.blocks[spot.block].from, translated.blocks[spot.block].to)), pieces(block)]
  return mine.length === theirs.length && spot.nth.length ? spot.nth.map((i) => block.slice(theirs[i].from, theirs[i].to)).join(' ') : block
}

/** 引用只认眼前的语言：眼前这份里有就用它；只在另一种语言里有的，按段对过来，句数一样精确到句，不一样就整段 */
export function inShown(shown: CiteDoc, other: CiteDoc | null, quote: string, near?: Partial<Pick<Mark, 'prefix' | 'suffix' | 'pos'>>): CiteSpot | null {
  const here = citeSpot(shown, quote, near)
  if (here || !other) return here
  const there = citeSpot(other, quote, near)
  const said = there && sourceOf(other, shown, there)
  return said ? citeSpot(shown, said, near) : null
}

export const placeLabel = (page: number | null | undefined, section: CiteSpot['section']) => (page ? `p.${page}` : section?.number ?? '原文')
export const placeWords = (page: number | null | undefined, section: CiteSpot['section']) => [section?.title, page ? `第 ${page} 页` : ''].filter(Boolean).join('，')

/** AI 写的 `…。[原话](#quote)`：补成整句，换成带页码的出处。认不出的、嵌在句子里的照旧。 */
export async function settleCites(note: string, find: (quote: string) => Promise<{ quote: string; label: string } | null>): Promise<string> {
  let out = ''
  let at = 0
  for (const c of citesIn(note)) {
    if (c.kind !== 'chip' || c.href !== '#quote' || !c.quote) continue
    const now = await find(c.quote)
    if (!now) continue
    out += note.slice(at, c.from).replace(/([^\s])$/, '$1 ') + citeLink(now.label, c.href, now.quote)
    at = c.to
  }
  return out + note.slice(at)
}
/** 给别的软件看的：出处写成（p.4），没有页码的去掉 */
export const citesToText = (note: string) => {
  let out = ''
  let at = 0
  for (const c of citesIn(note)) {
    if (!isPlace(note.slice(c.from + 1, note.indexOf('](', c.from)))) continue // 旧写法，方括号里就是原话
    out += note.slice(at, c.from).replace(/[ \t]+$/, '') + (c.label === '原文' ? '' : /[\u3400-\u9fff]/.test(note.slice(c.start, c.from)) ? `（${c.label}）` : ` (${c.label})`)
    at = c.to
  }
  return out + note.slice(at)
}

/** 正在往外写的回答：末尾那条没收全的出处先不显示，免得原话闪一下又变成页码 */
export function withoutOpenCite(text: string): string {
  const m = /(?<![\\!])\[(?![\s\d.,−-]*[,，])((?:\\.|[^\[\]\\\n]){0,600})(?:\](?:\((?:#[\w-]*(?:[ \t]+(?:"(?:\\.|[^"\\\n])*"?)?)?)?)?)?$/.exec(text)
  return m ? text.slice(0, m.index).replace(/[ \t]+$/, '') : text
}
