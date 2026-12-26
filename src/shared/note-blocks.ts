/** 笔记里一段一段地挪：每段在哪、挪完只改动过的那一截。Markdown 的写法、没碰到的空行都照旧。 */
import { stripCaption } from './captions'
import { isImage, markerOf } from './columns'
import { widgetOf } from './widget'
import { paragraphLines } from './paragraphs'

export interface Span { from: number; to: number }
const ITEM = /^( {0,3})(?:[-*+]|(\d{1,9})[.)])(?=[ \t]|$)/
export const isItem = (block: string): boolean => ITEM.test(block)

/** 笔记的各段。标题下面紧跟着正文、没空行的，标题自己算一段；列表一条算一段，里面缩进的归它。 */
export function noteBlocks(text: string): Span[] {
  const lines = text.split('\n')
  const starts: number[] = []
  let at = 0
  for (const l of lines) { starts.push(at); at += l.length + 1 }
  return paragraphLines(lines).flatMap(([a, b]) => {
    while (b > a && !lines[b].trim()) b--
    const cuts = [a]
    // 代码、公式、HTML 里的 # 不是标题
    if (!lines.slice(a, b + 1).some((l) => /^\s*(?:```|~~~|\$\$|\\\[|<(?!!--))/.test(l))) {
      const own = ITEM.exec(lines[a])
      if (own) for (let i = a + 1; i <= b; i++) { const m = ITEM.exec(lines[i]); if (m && m[1].length <= own[1].length) cuts.push(i) }
      for (let i = a; i <= b; i++) if (/^ {0,3}#{1,6}(?:\s|$)/.test(lines[i])) { if (i > a) cuts.push(i); if (i < b) cuts.push(i + 1) }
    }
    return [...new Set(cuts)].sort((x, y) => x - y).map((c, k, all) => ({ from: starts[c], to: starts[(all[k + 1] ?? b + 1) - 1] + lines[(all[k + 1] ?? b + 1) - 1].length }))
  })
}

/** 各段换成 next 之后的全文，和每一段落在哪里。前后没动的原样留着。 */
export function rearrange(text: string, spans: Span[], next: string[]): { text: string; at: number[] } {
  const blocks = spans.map((s) => text.slice(s.from, s.to))
  const n = blocks.length
  if (!n) return { text, at: [] }
  let p = 0
  while (p < n && p < next.length && blocks[p] === next[p]) p++
  let s = 0
  while (s < n - p && s < next.length - p && blocks[n - 1 - s] === next[next.length - 1 - s]) s++
  // 原来就挨着的两段，中间照旧；一段挪走时，它后面的空行跟着走
  const gaps = new Map<string, string>()
  const after = new Map<string, string>()
  let items = '\n' // 列表的两条之间：原来隔着空行的照旧隔
  for (let i = 1; i < n; i++) {
    const gap = text.slice(spans[i - 1].to, spans[i].from)
    gaps.set(blocks[i - 1] + '\0' + blocks[i], gap)
    if (isItem(blocks[i - 1]) && isItem(blocks[i])) items = gap
    // 没有空行的只有标题下面能照搬，别的段会连成一段
    if (!markerOf(blocks[i - 1]) && (/\n\s*\n/.test(gap) || /^\s*#/.test(blocks[i - 1]))) after.set(blocks[i - 1], gap)
  }
  // 只有一段自己变了：前后的空行都不动
  const alone = n === next.length && p + s === n - 1
  const between = (i: number) => (alone ? text.slice(spans[i - 1].to, spans[i].from) : gaps.get(next[i - 1] + '\0' + next[i]) ?? (isItem(next[i - 1]) && isItem(next[i]) ? items : markerOf(next[i]) ? undefined : after.get(next[i - 1])) ?? '\n\n')
  let out = p ? text.slice(0, spans[p - 1].to) : text.slice(0, spans[0].from)
  const at = spans.slice(0, p).map((x) => x.from)
  for (let i = p; i < next.length; i++) {
    if (i) out += between(i)
    at.push(out.length)
    out += next[i]
  }
  return { text: out + text.slice(spans[n - 1].to), at }
}

/** 挪过以后编号列表重新数：一串挨着的，从头一条原来的号数起；没挪动过的不碰。 */
export function renumber(blocks: string[], before: string[]): string[] {
  const out = [...blocks]
  for (let i = 0; i < out.length; ) {
    if (!ITEM.exec(out[i])?.[2]) { i++; continue }
    let end = i
    while (end < out.length && ITEM.exec(out[end])?.[2]) end++
    const run = out.slice(i, end)
    const old = before.join('\0')
    if (!old.includes(run.join('\0'))) {
      const first = Math.min(...run.map((b) => Number(ITEM.exec(b)![2])))
      run.forEach((b, k) => { out[i + k] = b.replace(/\d+/, String(first + k)) })
    }
    i = end
  }
  return out
}

export type BlockKind = 'text' | 'h1' | 'h2' | 'h3' | 'bullet' | 'ordered' | 'quote'
/** 一段文字现在是什么；表格、图片、公式、代码这些换不了的为 null */
export function kindOf(block: string): BlockKind | null {
  const s = stripCaption(block)
  if (markerOf(block) || isImage(block) || widgetOf(block) || /^\s*(?:\||```|~~~|\$\$|\\\[|<|\[\^[^\]\s]+\]:|(?:[-*_][ \t]*){3,}$)/.test(s) || /^\s*[|:]?\s*:?-+:?\s*\|/m.test(s)) return null
  const h = /^ {0,3}(#{1,6})(?:\s|$)/.exec(s)?.[1].length
  if (h) return h > 3 ? 'h3' : (`h${h}` as BlockKind)
  if (/^\s*>/.test(s)) return 'quote'
  const m = ITEM.exec(s)
  return m ? (m[2] ? 'ordered' : 'bullet') : 'text'
}
/** 换成标题、列表、引用或正文：只动行首的记号，字不变。对齐、题注的注释跟着留下，列表里用不上的去掉。 */
export function turnInto(block: string, to: BlockKind): string {
  const bare = stripCaption(block)
  const tail = to === 'bullet' || to === 'ordered' ? '' : block.slice(bare.length)
  const lines = bare.split('\n').map((l) => l.replace(/^ {0,3}>[ \t]?/, ''))
  const text = lines.map((l, i) => (i ? l : l.replace(/^ {0,3}#{1,6}[ \t]+/, '').replace(/[ \t]+#+$/, '').replace(ITEM, '').replace(/^[ \t]+/, '')))
  const mark = { text: '', h1: '# ', h2: '## ', h3: '### ', bullet: '- ', ordered: '1. ', quote: '> ' }[to]
  if (to === 'quote') return text.map((l) => ('> ' + l).trimEnd()).join('\n') + tail
  // 标题只能有一行
  if (/^h/.test(to)) return mark + text.map((l) => l.trim()).filter(Boolean).join(' ') + tail
  return mark + text.map((l, i) => (i && mark && !/^\s/.test(l) ? ' '.repeat(mark.length) + l : l)).join('\n') + tail
}

const NEST = /^([ \t]*)([-*+]|\d{1,9}[.)])([ \t]+|$)/
const wide = (s: string) => s.replace(/\t/g, '    ').length
/** Tab、⇧Tab：lines 里第 a 到 b 行所在的列表条目进、退一级，下级跟着走。不在列表里返回 null（按键照常）；进退不了时原样返回。 */
export function indentItems(lines: string[], a: number, b: number, dir: 1 | -1): string[] | null {
  if (!NEST.test(lines[a])) return null
  const at = wide(NEST.exec(lines[a])![1])
  let end = b
  while (end + 1 < lines.length && lines[end + 1].trim() && wide(/^[ \t]*/.exec(lines[end + 1])![0]) > at) end++
  // 往上找：同级的上一条（进到它里面去），或包着它的那一条（退到和它平齐）
  let to = -1
  for (let i = a - 1; i >= 0; i--) {
    const m = NEST.exec(lines[i])
    if (!m) { if (lines[i].trim() && !/^[ \t]/.test(lines[i])) break; continue }
    const n = wide(m[1])
    if (dir > 0 && n <= at) { if (n === at) to = n + m[2].length + 1; break }
    if (dir < 0 && n < at) { to = n; break }
  }
  if (to < 0) return lines
  return lines.map((l, i) => (i < a || i > end || !l.trim() ? l : ' '.repeat(Math.max(0, wide(/^[ \t]*/.exec(l)![0]) + to - at)) + l.trimStart()))
}
