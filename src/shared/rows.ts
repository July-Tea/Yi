/**
 * 按段编辑的选区运算（纯函数）。位置用（段号, 段内偏移）表示；
 * 「先后」以页面上的显示顺序 order 为准（阅读版式里页底注释排在最后）。
 */
import { isFootnoteBlock } from './footnotes'
import { splitParagraphs } from './paragraphs'
import { copyCaption, stripCaption } from './captions'
import { groupsOf, isImage, markerOf } from './columns'

export type Point = { row: number; off: number }
/** anchor 是起手的一端，focus 是跟着鼠标 / 方向键移动的一端。 */
export type Sel = { anchor: Point; focus: Point }

export function orderedRange(order: number[], { anchor, focus }: Sel): { from: Point; to: Point; rows: number[] } {
  const a = order.indexOf(anchor.row)
  const b = order.indexOf(focus.row)
  const forward = a < b || (a === b && anchor.off <= focus.off)
  const [from, to] = forward ? [anchor, focus] : [focus, anchor]
  return { from, to, rows: order.slice(Math.min(a, b), Math.max(a, b) + 1) }
}

export function selectionText(blocks: string[], order: number[], sel: Sel): string {
  const { from, to, rows } = orderedRange(order, sel)
  const parts = new Map(rows.map((row) => [row, blocks[row].slice(row === from.row ? from.off : 0, row === to.row ? to.off : blocks[row].length)]))
  const groups = groupsOf(blocks).filter((g) => g.columns.every((c) => c.every((i) => parts.has(i))))
  if (!groups.length) return [...parts.values()].join('\n\n')
  // 整组都选中了：并排的标记一起带走
  return rows.flatMap((row) => {
    const g = groups.find((g) => row > g.open && row < g.close)
    if (!g) return [parts.get(row)!]
    const out: string[] = []
    let k = row - 1
    while (k >= g.open && markerOf(blocks[k])) k--
    out.push(...blocks.slice(k + 1, row), parts.get(row)!)
    if (g.columns.flat().at(-1) === row) out.push(...blocks.slice(row + 1, g.close + 1))
    return out
  }).join('\n\n')
}

/** 把选中内容换成 insert，首尾两段接成一段。结果可能是空段——光标停在那里，离开时再清掉。 */
export function replaceSelection(blocks: string[], order: number[], sel: Sel, insert: string): { blocks: string[]; caret: Point } {
  const { from, to, rows } = orderedRange(order, sel)
  const merged = blocks[from.row].slice(0, from.off) + insert + blocks[to.row].slice(to.off)
  const gone = new Set(rows.filter((r) => r !== from.row))
  const next = blocks.flatMap((b, i) => (i === from.row ? [merged] : gone.has(i) ? [] : [b]))
  return { blocks: next, caret: { row: from.row - [...gone].filter((r) => r < from.row).length, off: from.off + insert.length } }
}

/** 这些段落拼到别的文字上就坏了：代码、公式、表格、图片、页底注释。 */
const isSealed = (block: string) => isImage(block) || /^\s*(```|~~~|\$\$|\\\[|<table\b|\||!\[[^\]]*\]\([^)\n]*\)\s*$)/i.test(block) || isFootnoteBlock(block)

/**
 * 段首退格（或上一段段尾按 Delete）：把 row 并入显示顺序里的上一段。
 * 拼不得的只把光标挪过去；没有上一段返回 null。
 */
export function mergeUp(blocks: string[], order: number[], row: number): { blocks: string[]; caret: Point } | null {
  const at = order.indexOf(row)
  if (at <= 0) return null
  const prev = order[at - 1]
  const end = { row: prev, off: blocks[prev].length }
  // 中间隔着并排的标记：不在同一栏，接起来版面就乱了
  const apart = blocks.slice(prev + 1, row).some((b) => markerOf(b))
  if (blocks[row].trim() && blocks[prev].trim() && (apart || isSealed(blocks[row]) || isSealed(blocks[prev]))) return { blocks, caret: end }
  // 题注的注释要留在合并后的最末尾：先摘下来再接，跟着上一段走；上一段是空的就跟着这一段
  const own = stripCaption(blocks[prev])
  const merged = own.trim() ? copyCaption(blocks[prev], own + stripCaption(blocks[row])) : own + blocks[row]
  const joined = replaceSelection(blocks, order, { anchor: end, focus: { row, off: 0 } }, '')
  return { blocks: joined.blocks.map((b, i) => (i === joined.caret.row ? merged : b)), caret: { ...joined.caret, off: own.length } }
}

/** 离开某段时整理：空段删掉，段内空行拆成新段；map 把旧位置换算到整理后的位置。 */
export function settleRow(blocks: string[], row: number): { blocks: string[]; map(p: Point): Point } {
  const block = blocks[row] ?? ''
  const parts = splitParagraphs(block)
  if (blocks[row] === undefined || (parts.length === 1 && parts[0] === block)) return { blocks, map: (p) => p }
  const next = [...blocks.slice(0, row), ...parts, ...blocks.slice(row + 1)]
  const starts: number[] = []
  for (const part of parts) starts.push(Math.max(0, block.indexOf(part, starts.length ? starts[starts.length - 1] + parts[starts.length - 1].length : 0)))
  return {
    blocks: next,
    map(p) {
      if (p.row < row) return p
      if (p.row > row) return { row: p.row + parts.length - 1, off: p.off }
      if (!parts.length) return { row: Math.max(0, Math.min(row, next.length - 1)), off: 0 }
      let i = 0
      while (i + 1 < parts.length && starts[i + 1] <= p.off) i++
      return { row: row + i, off: Math.max(0, Math.min(p.off - starts[i], parts[i].length)) }
    }
  }
}

/** 段落拼回全文；编辑中暂留的空段不落盘。 */
export function joinBlocks(blocks: string[]): string {
  const kept = blocks.filter((b) => b.trim())
  return kept.length ? kept.join('\n\n') + '\n' : ''
}

/** 每一段从第几行开始（从 1 数）。 */
export function lineStarts(pieces: string[], text: string): number[] {
  const source = text.replace(/\r\n/g, '\n')
  let at = 0
  let line = 1
  return pieces.map((piece) => {
    const from = source.indexOf(piece, at)
    if (from < 0) return line
    for (let i = source.indexOf('\n', at); i >= 0 && i < from; i = source.indexOf('\n', i + 1)) line++
    at = from
    return line
  })
}
