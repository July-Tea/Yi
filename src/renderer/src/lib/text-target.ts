import { layoutComment, parseLayout, type Merge, type PartRule, type TableLayout } from '@shared/table-layout'
/** 指针是否压在这些范围的文字上。只量指针下的那个字：全选长文时，取整个范围的矩形会让屏幕外的段落全部排版。 */
export function underPoint(ranges: Iterable<AbstractRange>, x: number, y: number): boolean {
  const caret = document.caretRangeFromPoint(x, y)
  const node = caret?.startContainer
  if (!caret || !(node instanceof Text)) return false
  const at = caret.startOffset
  let hit = false
  let edge = false // 在范围的端点上：指针还得真的贴着字，不能只是在同一行
  for (const range of ranges) {
    if (!(range instanceof Range) || !range.intersectsNode(node) || range.comparePoint(node, at) !== 0) continue
    hit = true
    edge = (range.startContainer === node && range.startOffset === at) || (range.endContainer === node && range.endOffset === at)
    break
  }
  if (!hit) return false
  const glyph = document.createRange()
  glyph.setStart(node, Math.max(0, at - 1))
  glyph.setEnd(node, Math.min(node.length, at + 1))
  return [...glyph.getClientRects()].some((r) => y >= r.top - 5 && y <= r.bottom + 5 && (!edge || (x >= r.left - 2 && x <= r.right + 2)))
}

/** 复制一份，公式写回 LaTeX（不带 KaTeX 的重复副本），换行还原成换行符。 */
function plainCopy<T extends Element>(el: T): T {
  const copy = el.cloneNode(true) as T
  for (const k of copy.querySelectorAll('.katex-display, .katex')) {
    if (!copy.contains(k)) continue // 外层已经换掉了
    const tex = k.querySelector('annotation')?.textContent ?? ''
    k.replaceWith(k.classList.contains('katex-display') ? `$$${tex}$$` : `$${tex}$`)
  }
  for (const br of copy.querySelectorAll('br')) if (!/^\n/.test(br.nextSibling?.textContent ?? '')) br.replaceWith('\n')
  return copy
}

/** 渲染后的一段还原成可读文字；表格按制表符分列。 */
export const readableText = (el: Element): string =>
  el instanceof HTMLTableElement ? tableText(tableGrid(el)) : plainCopy(el).textContent?.trim() ?? ''

/** 表格展开成整齐的行列；合并的单元格内容放在左上角，其余留空。 */
export function tableGrid(table: HTMLTableElement): string[][] {
  const grid: string[][] = []
  ;[...plainCopy(table).rows].forEach((tr, y) => {
    grid[y] ??= []
    let x = 0
    for (const cell of tr.cells) {
      while (grid[y][x] !== undefined) x++
      for (let dy = 0; dy < Math.max(1, cell.rowSpan); dy++)
        for (let dx = 0; dx < cell.colSpan; dx++) (grid[y + dy] ??= [])[x + dx] = dy || dx ? '' : (cell.textContent ?? '').trim().replace(/\s+/g, ' ')
      x += cell.colSpan
    }
  })
  const rows = grid.slice(0, table.rows.length)
  const width = Math.max(0, ...rows.map((r) => r.length))
  return rows.map((r) => Array.from({ length: width }, (_, x) => r[x] ?? ''))
}
export const tableText = (grid: string[][]) => grid.map((r) => r.join('\t')).join('\n')
/** 表格里的合并与多层表头，按显示出来的样子取。 */
export function layoutFrom(table: HTMLTableElement): TableLayout {
  const merges: Merge[] = []
  const parts: PartRule[] = []
  const taken = new Set<string>()
  ;[...table.rows].forEach((tr, r) => {
    let c = 0
    for (const cell of tr.cells) {
      while (taken.has(r + ',' + c)) c++
      for (let y = 0; y < Math.max(1, cell.rowSpan); y++) for (let x = 0; x < cell.colSpan; x++) taken.add(r + y + ',' + (c + x))
      if (cell.rowSpan > 1 || cell.colSpan > 1) merges.push({ r, c, rows: cell.rowSpan, cols: cell.colSpan })
      if (cell.classList.contains('yi-under')) {
        const last = parts.at(-1)
        const below = r + Math.max(1, cell.rowSpan)
        if (last?.r === below && last.c + last.cols === c) last.cols += cell.colSpan
        else parts.push({ r: below, c, cols: cell.colSpan })
      }
      c += cell.colSpan
    }
  })
  const { header: _h, merges: _m, ...more } = parseLayout(table.dataset.look ?? '')
  const rules = [...table.rows].flatMap((tr, r) => (tr.classList.contains('yi-rule') ? [r + 1] : []))
  return { header: Math.max(1, table.tHead?.rows.length ?? 1), merges, ...(table.classList.contains('yi-grid') ? { lines: 'grid' as const } : table.classList.contains('yi-cols') && { lines: 'cols' as const }), ...(table.classList.contains('yi-bold') && { bold: true }), ...(rules.length && { rules }), ...(parts.length && { parts }), ...more }
}
export function tableMarkdown(grid: string[][], layout?: TableLayout): string {
  const line = (r: string[]) => `| ${r.map((c) => c.replace(/(?<!\\)\|/g, '\\|')).join(' | ')} |`
  const note = layout ? layoutComment(layout) : ''
  return grid.length ? [line(grid[0]), line(grid[0].map(() => '---')), ...grid.slice(1).map(line), ...(note ? [note] : [])].join('\n') : ''
}
/** 给 Excel、Word 用：只留表格结构和合并信息。 */
export function tableHtml(table: HTMLTableElement): string {
  const copy = plainCopy(table)
  for (const el of [copy, ...copy.querySelectorAll('*')]) for (const { name } of [...el.attributes]) if (name !== 'rowspan' && name !== 'colspan') el.removeAttribute(name)
  return copy.outerHTML
}

/** PDF 里选出来的文字每行一断：接回成段，行末连字符断开的词也接上。 */
export const joinLines = (text: string) =>
  text.replace(/([a-z])-\s*\n\s*(?=[a-z])/g, '$1').replace(/([\u3000-\u9fff\uff00-\uffef])\s*\n\s*(?=[\u3000-\u9fff\uff00-\uffef])/g, '$1').replace(/\s*\n\s*/g, ' ').trim()

/** 指针下的公式。字符之间有空隙，点在空隙里命中的是外面的段落，所以再按公式的范围找一遍。 */
export function formulaAt(el: Element, x: number, y: number): Element | null {
  const hit = el.closest('.katex')
  if (hit) return hit
  const block = el.closest('.reading :is(p, li, td, th, h1, h2, h3, h4, h5, h6, .katex-display)')
  return [...(block?.querySelectorAll('.katex') ?? [])].find((k) => {
    const r = (k.querySelector('.katex-html') ?? k).getBoundingClientRect()
    return x >= r.left && x <= r.right && y >= r.top && y <= r.bottom
  }) ?? null
}
