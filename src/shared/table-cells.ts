import { unified } from 'unified'
import remarkParse from 'remark-parse'
import remarkGfm from 'remark-gfm'
import remarkMath from 'remark-math'

/** 一格内容在这段源码里的位置；缺格的行（比表头少几格）里没写出来的格子，head/tail 是补写它要加的竖线。 */
export interface TableCell { from: number; to: number; html: boolean; head?: string; tail?: string }

type Node = { type: string; align?: unknown[]; children?: Node[]; position?: { start: { offset?: number }; end: { offset?: number } } }
const parser = unified().use(remarkParse).use(remarkGfm).use(remarkMath).freeze()

/** 去掉两头空白；全是空白时落在第一个空格之后，写进去两边都留空。 */
function trimmed(text: string, from: number, to: number) {
  const inner = text.slice(from, to)
  if (!inner.trim()) return { from: Math.min(from + 1, to), to: Math.min(from + 1, to) }
  return { from: from + inner.length - inner.trimStart().length, to: to - (inner.length - inner.trimEnd().length) }
}
const closed = (s: string) => /(?:^|[^\\])(?:\\\\)*\|\s*$/.test(s)

function markdownCells(text: string, table: Node): TableCell[] {
  const width = table.align?.length ?? 0
  return (table.children ?? []).flatMap((row) => {
    const list = row.children ?? []
    const end = row.position!.end.offset!
    return Array.from({ length: width }, (_, c): TableCell => {
      const at = list[c]?.position
      if (!at) return { from: end, to: end, html: false, head: (closed(text.slice(row.position!.start.offset!, end)) ? '' : ' |') + ' |'.repeat(c - list.length) + ' ', tail: ' |' }
      let from = at.start.offset!
      let to = at.end.offset!
      const piped = text[from] === '|'
      if (piped) from++
      const slice = text.slice(from, to)
      if (closed(slice)) to = from + slice.lastIndexOf('|')
      return { ...trimmed(text, from, to), html: false, ...(c === 0 && !piped && { head: '| ' }) }
    })
  })
}

const TAG = /<!--[\s\S]*?-->|<(\/?)(table|thead|tbody|tfoot|tr|td|th|caption)\b(?:[^>"']|"[^"]*"|'[^']*')*>/gi

function htmlCells(text: string): TableCell[] | null {
  const cells: TableCell[] = []
  let open = -1
  let depth = 0
  const close = (at: number) => { if (open >= 0) cells.push({ ...trimmed(text, open, at), html: true }); open = -1 }
  for (const m of text.matchAll(TAG)) {
    if (!m[2]) continue
    const tag = m[2].toLowerCase()
    if (tag === 'table') {
      if (!m[1] && ++depth > 1) return null // 表中表：认不准是哪一格
      if (m[1]) { close(m.index); depth-- }
    } else if (depth) {
      close(m.index)
      if (!m[1] && (tag === 'td' || tag === 'th')) open = m.index + m[0].length
    }
  }
  return depth ? null : cells
}

/** 这段里每一格的源码位置，顺序与渲染出来的 td/th 一致；不是表格或认不准时返回 null。 */
export function tableCells(text: string): TableCell[] | null {
  if (/<table\b/i.test(text)) {
    const cells = htmlCells(text)
    return cells?.length ? cells : null
  }
  if (!text.includes('|')) return null
  const tables = (parser.parse(text) as Node).children?.filter((n) => n.type === 'table') ?? []
  const cells = tables.flatMap((t) => markdownCells(text, t))
  return cells.length ? cells : null
}

/** 编辑时看到的内容：<br> 就是换行，其余原样。 */
export const cellText = (text: string, cell: TableCell): string =>
  text.slice(cell.from, cell.to).replace(/\s*\n\s*/g, ' ').replace(/[ \t]*<br\s*\/?>[ \t]*/gi, '\n')

/** 把一格换成新内容；会拆坏表格的字符自动转义。 */
export function replaceCell(text: string, cell: TableCell, value: string): string {
  let next = value.trim().replace(/\r\n?/g, '\n').replace(/\n/g, '<br>')
  if (cell.html) next = next.replace(/<(?=\/?(?:table|thead|tbody|tfoot|tr|td|th|caption|colgroup|col)\b|!--)/gi, '&lt;')
  else {
    next = next.replace(/\\[\\|]|\|/g, (m) => (m === '|' ? '\\|' : m))
    if (/(?:^|[^\\])(?:\\\\)*\\$/.test(next)) next += ' '
  }
  return text.slice(0, cell.from) + (cell.head ?? '') + next + (cell.tail ?? '') + text.slice(cell.to)
}

/** 编辑时看到的第几个字 → 源码偏移。 */
export function cellOffset(text: string, cell: TableCell, caret: number): number {
  const whole = cellText(text, cell)
  for (let at = cell.from; at < cell.to; at++) {
    const part = cellText(text, { ...cell, to: at })
    if (part.length >= caret && whole.startsWith(part)) return at // 停在 <br> 中间时对不上，继续往后
  }
  return cell.to
}

/** 源码偏移落在哪一格、那一格里的第几个字。 */
export function cellAt(text: string, cells: TableCell[], off: number): { n: number; caret: number } {
  const n = Math.max(0, cells.reduce((last, c, i) => (!c.tail && c.from <= off ? i : last), 0))
  return { n, caret: cellText(text, { ...cells[n], to: Math.max(cells[n].from, Math.min(off, cells[n].to)) }).length }
}
