/**
 * 表格的显示：按版式注释合并单元格、还原多层表头，排成论文里的三线表。
 * 只动渲染出来的树，不动稿子。每个 td/th 带着 data-cell：它在源码里是第几格（被合并掉的格子不显示，序号照样占着）。
 */
import type { Element, ElementContent, Root } from 'hast'
import type { Root as MarkdownRoot } from 'mdast'
import { alignHeader, inferLayout, isNumeric, layoutBody, layoutComment, mergeAt, parseLayout, splitHeader, tableShare, usableMerges, type TableLayout } from '@shared/table-layout'

type Parent = { children: unknown[] }
/**
 * 表格里的竖线要写成「\\|」，公式却把它当成双竖线 ‖。按成对的看：后面跟着下标、上标的（‖x‖₂）是范数，其余是普通竖线（|V|）。
 */
export const cellMath = (tex: string) => tex.includes('\\|') ? tex.replace(/\\\|((?:(?!\\\|).)*)\\\|(?=\s*[_^])/g, '\\Vert $1\\Vert ').replace(/\\\|/g, '|') : tex
function fixCellMath(node: Parent) {
  for (const child of node.children as { type: string; value?: string; children?: unknown[]; data?: { hChildren?: { type: string; value?: string }[] } }[]) {
    if (child.type === 'inlineMath' && child.value) {
      child.value = cellMath(child.value)
      for (const c of child.data?.hChildren ?? []) if (c.type === 'text' && c.value) c.value = cellMath(c.value)
    } else if (child.children) fixCellMath(child as Parent)
  }
}
/** 紧跟在表格后面的版式注释收进表格的属性里，注释本身不再往下传。 */
export function remarkTableLayout() {
  return (tree: MarkdownRoot) => {
    const walk = (node: Parent) => {
      const list = node.children as { type: string; value?: string; children?: unknown[]; data?: { hProperties?: Record<string, unknown> } }[]
      for (let i = 0; i < list.length; i++) {
        const child = list[i]
        if (child.type === 'table') {
          fixCellMath(child as Parent)
          const next = list[i + 1]
          const body = next?.type === 'html' ? layoutBody(next.value ?? '') : null
          if (body !== null) {
            child.data = { ...child.data, hProperties: { ...child.data?.hProperties, dataLayout: body } }
            list.splice(i + 1, 1)
          }
        } else if (child.children && child.type !== 'paragraph') walk(child as Parent)
      }
    }
    walk(tree as Parent)
  }
}

const isEl = (n: { type: string }, ...names: string[]): n is Element => n.type === 'element' && (!names.length || names.includes((n as unknown as Element).tagName))
const textOf = (n: ElementContent | Element): string => (n.type === 'text' ? n.value : 'children' in n ? n.children.map(textOf).join('') : '')
const addClass = (el: Element, name: string) => { el.properties.className = [...((el.properties.className as string[] | undefined) ?? []), name] }
const el = (tagName: string, children: ElementContent[], properties: Element['properties'] = {}): Element => ({ type: 'element', tagName, properties, children })

/** 「A / 甲」从斜杠处切开，两边的格式都留着；斜杠包在加粗之类里面的切不了。 */
function cut(cell: Element): [ElementContent[], ElementContent[]] | null {
  const at = cell.children.findIndex((n) => n.type === 'text' && n.value.includes(' / '))
  const node = cell.children[at]
  if (node?.type !== 'text') return null
  const k = node.value.indexOf(' / ')
  return [
    [...cell.children.slice(0, at), { type: 'text', value: node.value.slice(0, k) }],
    [{ type: 'text', value: node.value.slice(k + 3) }, ...cell.children.slice(at + 1)]
  ]
}

/**
 * 数字格照论文的排法：标准误在系数下面另起一行，显著性星号写成上标。
 * 文字一个不少（批注按文字定位）：分号留在原处，只是不显示。
 */
function dressNumber(cell: Element) {
  cell.children = cell.children.flatMap((n): ElementContent[] => {
    if (n.type !== 'text' || !MARKS.test(n.value)) return [n]
    return n.value.split(MARKS).filter(Boolean).map((part) => {
      const text = { type: 'text' as const, value: part }
      return /^[;；]/.test(part) ? el('span', [text], { className: ['yi-break'] }) : /^[*∗]/.test(part) ? el('sup', [text]) : text
    })
  })
}
/** 各种字符大约多宽，以数字为 1 */
const wide = (s: string) => [...s.replace(/[\^{}\\$_\s]/g, '')].reduce((n, ch) => n + (/[.,*∗]/.test(ch) ? 0.5 : /[-()[\]]/.test(ch) ? 0.65 : /[\u3000-\uffef]/.test(ch) ? 2 : 1), 0)
/**
 * 一列数字的小数点上下对齐：短的那边用外边距补齐，整列仍然居中。文字不动，标准误另起的一行各算各的。
 * 没有小数点的（样本量、Yes）照旧居中。
 */
function alignDecimals(cells: Element[]) {
  const lines: { cell: Element; from: number; to: number; left: number; right: number }[] = []
  for (const cell of cells) {
    let from = 0
    for (let i = 0; i <= cell.children.length; i++) {
      const n = cell.children[i]
      if (n && !(isEl(n, 'br') || (isEl(n) && (n as Element).properties.className?.toString().includes('yi-break')))) continue
      const text = cell.children.slice(from, i).map(textOf).join('').trim()
      const whole = /^[(（[]?\s*[-−–+<>≤≥~]?\s*[$€£¥]?[\d,]*(?=\.\d)/.exec(text)?.[0]
      if (whole !== undefined && isNumeric(text)) lines.push({ cell, from, to: i, left: wide(whole), right: wide(text.slice(whole.length)) })
      from = i + 1
    }
  }
  const [left, right] = [Math.max(...lines.map((l) => l.left)), Math.max(...lines.map((l) => l.right))]
  if (lines.length < 2 || lines.every((l) => l.left === left && l.right === right)) return
  const em = (n: number) => `${Math.round(n * 100) / 100}ch`
  // 从后往前包，前面的位置不会变
  for (const l of lines.reverse()) l.cell.children.splice(l.from, l.to - l.from, el('span', l.cell.children.slice(l.from, l.to), { className: ['yi-decimal'], style: `margin-inline: ${em(left - l.left)} ${em(right - l.right)}` }))
}
const MARKS = /([;；]\s*(?=[(（[])|[*∗]+)/

function layoutTable(table: Element, first: number): number {
  const rows: Element[] = []
  let heads = 0
  const collect = (node: Element, inHead: boolean) => {
    for (const child of node.children) {
      if (isEl(child, 'tr')) { rows.push(child); if (inHead) heads++ }
      else if (isEl(child, 'thead', 'tbody', 'tfoot')) collect(child, (child as Element).tagName === 'thead')
    }
  }
  collect(table, false)
  const grid = rows.map((row) => row.children.filter((n): n is Element => isEl(n, 'td', 'th')))
  let n = first
  for (const row of grid) for (const cell of row) cell.properties.dataCell = n++
  const body = table.properties.dataLayout
  delete table.properties.dataLayout
  // 注释里只写了画线、粗体的，表头照没写版式时那样推断
  const looks = typeof body === 'string' ? parseLayout(body) : undefined
  const written = typeof body === 'string' && /\b(?:header|merge)\s*=/i.test(body)
  if (looks?.lines) addClass(table, 'yi-' + looks.lines)
  if (looks?.bold) addClass(table, 'yi-bold')
  const native = grid.some((row) => row.some((c) => Number(c.properties.colSpan) > 1 || Number(c.properties.rowSpan) > 1))
  const width = Math.max(0, ...grid.map((r) => r.length))
  if (native || !rows.length || !width) return n - first
  const texts = grid.map((row) => row.map((c) => textOf(c).trim()))
  // 上层标签错位的摆正再显示；格子带着自己的编号走，点进去改的还是稿子里原来那一格
  const order = heads === 1 && !written && grid[0].length === width ? alignHeader(texts) : null
  if (order) {
    rows[0].children = grid[0] = order.map((c) => grid[0][c])
    texts[0] = order.map((c) => texts[0][c])
  }
  const image = (c?: Element): boolean => !!c?.children.some((x) => isEl(x) && (x.tagName === 'img' || image(x)))
  const blank = (r: number, c: number) => !texts[r]?.[c] && !image(grid[r]?.[c])

  // 数字列居中（论文里的写法）；稿子里自己写了对齐的不动
  const layout: TableLayout = written ? parseLayout(body as string) : (heads === 1 && inferLayout(texts)) || { header: 1, merges: [] }
  layout.header = Math.min(layout.header, rows.length)
  if (!layout.merges.length && layout.header === 1) heads = Math.min(heads, 1)
  const header = heads || layout.header > 1 ? layout.header : 0
  const numeric = Array.from({ length: width }, (_, c) => {
    const filled = texts.slice(header).map((r) => r[c] ?? '').filter(Boolean)
    return c > 0 && filled.length > 0 && filled.filter(isNumeric).length >= filled.length * 0.6
  })
  const headAligns = looks?.headAligns?.length === width ? looks.headAligns : null
  // 从排好的表格上看不出来的几样，复制时照抄
  const look = looks && layoutComment({ header: 1, merges: [], headAligns: looks.headAligns, band: looks.band, fit: looks.fit, decimals: looks.decimals })
  if (look) table.properties.dataLook = look
  if (headAligns) {
    grid.slice(0, header).forEach((row, r) => row.forEach((cell, c) => { if (headAligns[c] && mergeAt(layout, r, c).cols === 1) cell.properties.align = headAligns[c]! }))
  }
  grid.forEach((row) => row.forEach((cell, c) => { if (numeric[c] && !cell.properties.align) addClass(cell, 'yi-num') }))
  grid.forEach((row, r) => { if (r >= header) row.forEach((cell, c) => { if (c && isNumeric(texts[r][c])) dressNumber(cell) }) })
  for (const c of looks?.decimals ?? []) alignDecimals(grid.slice(header).flatMap((row) => (row[c] ? [row[c]] : [])))
  // 首列多半是变量名：给它留够宽度，别挤成一字一行
  if (width > 2 && texts.slice(header).some((r, i) => (r[0]?.length ?? 0) > 3 && !isNumeric(r[0]) && r.slice(1).some((_, c) => !blank(i + header, c + 1)))) grid.forEach((row) => { if (row[0]) addClass(row[0], 'yi-name') })
  // 只有第一格有字的行是分组名：允许伸进右边的空格子，不把第一列撑宽
  if (width > 2) texts.forEach((r, i) => { if (i >= header && r[0] && r.length > 1 && r.every((_, c) => c === 0 || blank(i, c))) addClass(rows[i], 'yi-group') })

  if (looks?.fit) {
    // 没合并的分组名会伸到右边的空格子里：比整张表还长的，表就照旧占满一栏，不然伸到表外面去
    const group = (r: number) => !!(rows[r].properties.className as string[] | undefined)?.includes('yi-group')
    const room = Array.from({ length: width }, (_, c) => Math.max(0, ...texts.map((r, i) => (group(i) ? 0 : wide(r[c] ?? '') + 2)))).reduce((a, b) => a + b, 0)
    if (!rows.some((_, r) => group(r) && wide(texts[r][0]) > room)) addClass(table, 'yi-fit')
  }

  for (const n of looks?.rules ?? []) if (n !== header && n < rows.length) addClass(rows[n - 1], 'yi-rule')

  const merges = usableMerges(layout, rows.length, width, blank)
  for (const m of merges) {
    const cell = grid[m.r][m.c]
    if (!cell) continue
    if (m.cols > 1) {
      cell.properties.colSpan = m.cols
      // 正文里占满整行的是分组标题；写明靠左的，不跟着第一列对齐
      const band = looks?.band === 'left' && m.r >= header && m.cols === width
      if (band) (delete cell.properties.align, addClass(cell, 'yi-band'))
      else addClass(cell, 'yi-span')
    }
    if (m.rows > 1) (cell.properties.rowSpan = m.rows, addClass(cell, 'yi-tall'))
    for (let r = m.r; r < m.r + m.rows; r++)
      for (let c = m.c; c < m.c + m.cols; c++) if (r !== m.r || c !== m.c) { const gone = grid[r][c]; if (gone) rows[r].children = rows[r].children.filter((x) => x !== gone) }
  }

  // 只画几列的横线画在格子上；合并的格子到它最后一行才有下边
  for (const p of looks?.parts ?? []) {
    if (p.r >= rows.length) continue
    if (p.r === header) addClass(table, 'yi-parted')
    for (let c = p.c; c < Math.min(width, p.c + p.cols); c++) {
      const m = mergeAt({ header, merges }, p.r - 1, c)
      const cell = grid[m.r][m.c]
      if (cell && m.r + m.rows === p.r && !(cell.properties.className as string[] | undefined)?.includes('yi-under')) addClass(cell, 'yi-under')
    }
  }

  let top = rows.slice(0, header)
  if (header === 1 && !written) {
    const pairs = splitHeader(texts[0])
    const cuts = pairs && grid[0].map((cell, c) => (pairs[c][0] ? cut(cell) : null))
    if (pairs && cuts && pairs.every(([a], c) => !a || cuts[c])) {
      const upper: Element[] = []
      const lower: Element[] = []
      grid[0].forEach((cell, c) => {
        const group = pairs[c][0]
        if (!group) { cell.properties.rowSpan = 2; addClass(cell, 'yi-tall'); upper.push(cell); return }
        if (pairs[c - 1]?.[0] !== group) {
          let end = c + 1
          while (pairs[end]?.[0] === group) end++
          upper.push(el('th', cuts[c]![0], { className: ['yi-span'], ...(end - c > 1 && { colSpan: end - c }) }))
        }
        cell.children = cuts[c]![1]
        lower.push(cell)
      })
      top = [el('tr', upper), el('tr', lower)]
    }
  }
  top.forEach((row) => row.children.forEach((c) => { if (isEl(c, 'td')) c.tagName = 'th' }))
  if (width > 7) addClass(table, 'yi-wide')
  if (width > 9) addClass(table, 'yi-dense') // 列很多时像论文里那样再小一号，少横滚
  const others = table.children.filter((x) => isEl(x, 'caption', 'colgroup'))
  if (looks?.widths?.length === width) {
    const total = looks.widths.reduce((a, b) => a + b, 0)
    others.push(el('colgroup', looks.widths.map((w) => el('col', [], { style: `width: ${Math.round((w / total) * 1000) / 10}%` }))))
    addClass(table, 'yi-fixed')
    const share = tableShare(looks.widths)
    if (looks.fit && share < 100) table.properties.style = `width: ${Math.round(share * 10) / 10}%`
  }
  table.children = [...others, ...(top.length ? [el('thead', top)] : []), el('tbody', rows.slice(header))]
  return n - first
}

export function rehypeTables() {
  return (tree: Root) => {
    let n = 0
    const walk = (parent: Root | Element) => {
      parent.children = (parent.children as ElementContent[]).map((node) => {
        if (node.type !== 'element') return node
        if (node.tagName !== 'table') { walk(node); return node }
        const count = layoutTable(node, n)
        n += count
        node.properties.dataCells = count
        // 横向滚动交给外面这层，表格自己保持表格的排法
        return { type: 'element', tagName: 'div', properties: { className: ['yi-table'], ...(node.properties.dataLine !== undefined && { dataLine: node.properties.dataLine }) }, children: [node], position: node.position }
      }) as typeof parent.children
    }
    walk(tree)
  }
}

/** 这个格子在源码里是第几格（从所在段落的第一格数起），和这一段一共有几格。 */
export function cellIndex(block: Element | HTMLElement, cell: HTMLElement): { n: number; count: number } | null {
  const tables = [...(block as HTMLElement).querySelectorAll<HTMLElement>('table[data-cells]')]
  const start = Number(tables[0]?.querySelector<HTMLElement>('[data-cell]')?.dataset.cell)
  if (cell.dataset.cell === undefined || Number.isNaN(start)) return null
  return { n: Number(cell.dataset.cell) - start, count: tables.reduce((sum, t) => sum + Number(t.dataset.cells), 0) }
}
