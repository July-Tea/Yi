/**
 * 表格的版式：合并单元格、多层表头。表格本身始终是原生 Markdown 管道表，版式写在紧跟其后的一行注释里：
 *
 *   | 变量 | 创造力 |  |
 *   |---|---|---|
 *   |  | 模型 1 | 模型 2 |
 *   <!-- table: header=2 merge=A1:A2,B1:C1 -->
 *
 * 坐标与电子表格一样：列是字母，行从 1 数起（表头是第 1 行，`---` 分隔行不算）。被合并掉的格子留空，内容在左上角那一格。
 * 不认识这行注释的软件照常显示一张普通表格。
 */
export interface Merge { r: number; c: number; rows: number; cols: number }
export type Lines = 'grid' | 'cols'
export interface TableLayout {
  /** 前几行是表头 */
  header: number
  merges: Merge[]
  /** 原文除了三线还画了什么：grid 是完整网格，cols 只有列与列之间的竖线；不写就是三线表 */
  lines?: Lines
  /** 原文的表头是粗体（`head=bold`）；不写就不加粗 */
  bold?: boolean
}

const LINE = /\n?[ \t]*<!--[ \t]*table:[ \t]*([^\n]*?)[ \t]*-->[ \t]*(?=\n|$)/
const ONE = /^[ \t]*<!--[ \t]*table:[ \t]*([^\n]*?)[ \t]*-->[ \t]*$/
const DELIMITER = /^\s*\|?\s*:?-+:?\s*(?:\|\s*:?-+:?\s*)*\|?\s*$/

export const columnName = (c: number): string => (c >= 26 ? columnName(Math.floor(c / 26) - 1) : '') + String.fromCharCode(65 + (c % 26))
const columnIndex = (s: string) => [...s.toUpperCase()].reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0) - 1

/** 注释里的内容 → 版式；认不出的部分忽略。 */
export function parseLayout(body: string): TableLayout {
  const merges: Merge[] = []
  for (const m of body.matchAll(/([A-Z]{1,2})(\d{1,3})\s*:\s*([A-Z]{1,2})(\d{1,3})/gi)) {
    const [c1, c2] = [columnIndex(m[1]), columnIndex(m[3])].sort((a, b) => a - b)
    const [r1, r2] = [Number(m[2]) - 1, Number(m[4]) - 1].sort((a, b) => a - b)
    if (r1 >= 0 && (r1 !== r2 || c1 !== c2)) merges.push({ r: r1, c: c1, rows: r2 - r1 + 1, cols: c2 - c1 + 1 })
  }
  const header = Number(/\bheader\s*=\s*(\d{1,2})/i.exec(body)?.[1] ?? 1)
  const lines = /\blines\s*=\s*(grid|cols)\b/i.exec(body)?.[1].toLowerCase() as Lines | undefined
  return { header: Math.max(1, header), merges, ...(lines && { lines }), ...(/\bhead\s*=\s*bold\b/i.test(body) && { bold: true }) }
}

export const layoutComment = ({ header, merges, lines, bold }: TableLayout): string => {
  const parts = [
    ...(header > 1 ? [`header=${header}`] : []),
    ...(merges.length ? ['merge=' + [...merges].sort((a, b) => a.r - b.r || a.c - b.c).map((m) => `${columnName(m.c)}${m.r + 1}:${columnName(m.c + m.cols - 1)}${m.r + m.rows}`).join(',')] : []),
    ...(lines ? [`lines=${lines}`] : []),
    ...(bold ? ['head=bold'] : [])
  ]
  return parts.length ? `<!-- table: ${parts.join(' ')} -->` : ''
}

/** 整段 HTML 注释是不是表格版式；是就给出里面的内容。 */
export const layoutBody = (comment: string): string | null => ONE.exec(comment.trim())?.[1] ?? null
const isPipeTable = (block: string) => /^\s*\|/.test(block) || DELIMITER.test(block.split('\n')[1] ?? '')
export const stripLayout = (block: string): string => (block.includes('<!--') ? block.replace(new RegExp(LINE, 'g'), '') : block)
export const layoutOf = (block: string): TableLayout | null => {
  const body = block.includes('<!--') ? LINE.exec(block)?.[1] : undefined
  return body === undefined ? null : parseLayout(body)
}
/** 换掉（或去掉）一张表的版式注释。 */
export function setLayout(block: string, layout: TableLayout | null): string {
  const bare = stripLayout(block)
  const line = layout && layoutComment(layout)
  if (!line) return bare
  const lines = bare.split('\n')
  // 注释紧跟在表格最后一行后面；表格下面若还有别的文字，不能把它们隔开到上面
  let end = lines.findIndex((l) => DELIMITER.test(l) && l.includes('-'))
  while (end + 1 < lines.length && lines[end + 1].includes('|')) end++
  return [...lines.slice(0, end + 1), line, ...lines.slice(end + 1)].join('\n')
}
/** 译文沿用原文的版式。 */
export const copyLayout = (from: string, to: string): string => {
  const layout = isPipeTable(from) ? layoutOf(from) : null
  return layout ? setLayout(to, layout) : stripLayout(to)
}

/**
 * 能用的合并：不越界、互不重叠、不跨表头与正文，而且被盖住的格子必须是空的。
 * 写错了宁可不合并，也不能让哪一格的内容消失。
 */
export function usableMerges(layout: TableLayout, height: number, width: number, blank: (r: number, c: number) => boolean): Merge[] {
  const taken = new Set<number>()
  return layout.merges.filter((m) => {
    if (m.r + m.rows > height || m.c + m.cols > width) return false
    if (m.r < layout.header && m.r + m.rows > layout.header) return false
    const cells: number[] = []
    for (let r = m.r; r < m.r + m.rows; r++)
      for (let c = m.c; c < m.c + m.cols; c++) {
        if (taken.has(r * width + c) || ((r !== m.r || c !== m.c) && !blank(r, c))) return false
        cells.push(r * width + c)
      }
    cells.forEach((k) => taken.add(k))
    return true
  })
}

/** 「A / 甲」「A / 乙」这样压成一行的多层表头：连续几列前半相同，就是一个跨列的上层表头。返回各列的 [上层, 下层]；不是返回 null。 */
export function splitHeader(labels: string[]): [string, string][] | null {
  const parts = labels.map((s): [string, string] => {
    const at = s.indexOf(' / ')
    return at > 0 ? [s.slice(0, at).trim(), s.slice(at + 3).trim()] : ['', s]
  })
  return parts.some(([a], i) => a && parts[i + 1]?.[0] === a) ? parts.map(([a, b], i): [string, string] => (a && (parts[i - 1]?.[0] === a || parts[i + 1]?.[0] === a) ? [a, b] : ['', labels[i]])) : null
}

const LEAF = /^[\s*_]*(?:[(（[]?\d{1,3}[)）\]]?|(?:model|模型|列)\s*[\w()（）]+|mean|sd|se|s\.d\.|s\.e\.|n|t|p|β|b|均值|标准差|标准误|系数)[\s*_]*$/i
const NUMERIC = /^[\s*_$(（[]*[-−–+<>≤≥~]?\s*[$€£¥]?\.?\d[\d,.\s]*(?:\/\s*\d+)?(?:%|％)?[)\]）\s*_$†‡]*(?:\^?\{?\*+\}?)?$/
/** 数字，或「系数***; (标准误)」这样挨在一起的几个数字 */
export const isNumeric = (s: string) => {
  const parts = s.replace(/<[^>]+>/g, '').replace(/\\\*|∗/g, '*').split(/[;；]\s*|(?<=[\d*%])\s*(?=[(（[])/).filter((p) => p.trim())
  return parts.length > 0 && parts.every((p) => NUMERIC.test(p))
}

/** 第二行每一格都是列名，而下面同样的列里大多是数字。 */
function namesColumns([, sub, ...body]: string[][]): boolean {
  const names = sub.slice(1)
  if (!names.every((s) => s.trim() && s.length < 60)) return false
  const cells = body.flatMap((r) => r.slice(1)).filter((s) => s.trim())
  return cells.length >= names.length && cells.filter(isNumeric).length > cells.length * 0.6
}

/**
 * 上层标签提取时错了一两列：下层的列名成组重复（男 女 | 男 女），标签数正好等于组数，就能算出各自该在哪。
 * 返回第一行各列该取原来的第几列；没错位或拿不准返回 null。
 */
export function alignHeader(grid: string[][]): number[] | null {
  const [top, sub] = grid
  if (!sub || grid.length < 3 || top[0]?.trim() || !sub[0]?.trim() || !namesColumns(grid)) return null
  const names = sub.slice(1).map((s) => s.trim())
  const period = names.indexOf(names[0], 1)
  if (period < 2 || names.length % period || names.some((s, i) => s !== names[i % period])) return null
  const labels = top.flatMap((s, c) => (s.trim() ? [c] : []))
  const want = labels.map((_, k) => 1 + k * period)
  if (labels.length !== names.length / period || labels.some((c, k) => Math.abs(c - want[k]) >= period) || labels.every((c, k) => c === want[k])) return null
  const blanks = top.flatMap((s, c) => (s.trim() ? [] : [c]))
  return top.map((_, c) => (want.includes(c) ? labels[want.indexOf(c)] : blanks.shift()!))
}

/**
 * 提取出来的两层表头：第一行是「上层标签 + 后面几个空格」，第二行是各列自己的名字。
 * grid 是整张表（不含分隔行）。认不准返回 null，表格原样不动。
 */
export function inferLayout(grid: string[][]): TableLayout | null {
  const [top, sub] = grid
  if (!sub || grid.length < 3 || top.length < 3) return null
  const width = top.length
  if (!top.slice(1).some((s) => s.trim())) return null
  // 第二行首格有字，多半已经是正文；只有它一行全是列名、往下才是数字时，才算表头
  if (sub[0]?.trim() && !namesColumns(grid)) return null
  // 全是数字的是数据行（(1)(2) 这样的列号除外）
  const names = sub.slice(1).filter((s) => s.trim())
  if (names.length < 2 || (names.some((s) => isNumeric(s) && !LEAF.test(s)) )) return null
  const merges: Merge[] = []
  let wide = false
  for (let c = 0; c < width; ) {
    if (!top[c].trim()) { c++; continue }
    let end = c + 1
    if (sub[c]?.trim()) while (end < width && !top[end].trim() && sub[end]?.trim()) end++
    if (end - c > 1) (merges.push({ r: 0, c, rows: 1, cols: end - c }), (wide = true))
    else if (!sub[c]?.trim()) merges.push({ r: 0, c, rows: 2, cols: 1 })
    c = end
  }
  // 各组的列名重复（男 女 | 男 女），每组就该一样宽；对不上说明上层标签提取时错了位，不猜
  const spans = merges.filter((m) => m.cols > 1)
  const period = sub.slice(1).findIndex((s, i) => i > 0 && s.trim() === sub[1].trim())
  if (sub[0]?.trim() && period > 1) {
    const same = (c: number) => sub.slice(c, c + period).every((s, i) => s.trim() === sub[1 + i].trim())
    // 最后一组后面多出来的单独一列（如 p 值）不归它管
    for (const m of spans) if (m.cols > period && m.cols < period * 2 && same(m.c) && !sub.slice(m.c + period, m.c + m.cols).some((s) => sub.slice(1, 1 + period).includes(s))) m.cols = period
    if (spans.some((m) => m.cols % period || !same(m.c))) return null
  }
  // 没有跨列的上层表头，就只是第一行正文恰好缺了行名
  return wide ? { header: 2, merges } : null
}

/** 显示成什么版式：写明了的照写明的，没写的看得出两层表头也算（只管显示，不改稿子）。 */
export function shownLayout(block: string): TableLayout | null {
  const grid = layoutOf(block) ? null : pipeGrid(block)
  return grid ? inferLayout(grid) : layoutOf(block)
}

/** 管道表一行的各格（转义的竖线不算分隔）。 */
export const rowCells = (line: string): string[] =>
  line.trim().replace(/^\|/, '').replace(/(?<!\\)\|$/, '').split(/(?<!\\)\|/).map((s) => s.trim())

/** 一段管道表的全部格子（不含分隔行）；不是管道表返回 null。 */
export function pipeGrid(block: string): string[][] | null {
  const lines = stripLayout(block).split('\n').filter((l) => l.trim())
  if (lines.length < 2 || !lines[0].includes('|') || !DELIMITER.test(lines[1])) return null
  const width = rowCells(lines[0]).length
  return [lines[0], ...lines.slice(2)].filter((l) => l.includes('|')).map((l) => { const cells = rowCells(l); return Array.from({ length: width }, (_, c) => cells[c] ?? '') })
}

/** 给还没有版式、但看得出是两层表头的管道表补上注释。 */
export function annotateTable(block: string): string {
  if (layoutOf(block)) return block
  const raw = pipeGrid(block)
  const order = raw && alignHeader(raw)
  if (order) {
    const lines = block.split('\n')
    const at = lines.findIndex((l) => l.trim())
    lines[at] = '| ' + order.map((c) => raw[0][c]).join(' | ') + ' |'
    block = lines.join('\n')
  }
  const grid = order ? pipeGrid(block) : raw
  const layout = grid && inferLayout(grid)
  return layout ? setLayout(block, layout) : block
}

/** 第 r 行第 c 列所在的合并；没有合并就是它自己。 */
export const mergeAt = (layout: TableLayout | null, r: number, c: number): Merge =>
  layout?.merges.find((m) => r >= m.r && r < m.r + m.rows && c >= m.c && c < m.c + m.cols) ?? { r, c, rows: 1, cols: 1 }

/** 改管道表里第 r 行第 c 列的内容（行从表头数起，不含分隔行）。 */
function putCell(block: string, r: number, c: number, value: string): string {
  const lines = block.split('\n')
  const at = lines.map((l, i) => (l.includes('|') && !DELIMITER.test(l) ? i : -1)).filter((i) => i >= 0)[r]
  const cells = rowCells(lines[at])
  while (cells.length <= c) cells.push('')
  cells[c] = value
  lines[at] = '| ' + cells.join(' | ') + ' |'
  return lines.join('\n')
}

/** 把 (r, c) 所在的格子与右边（dc=1）或下面（dr=1）的合并；不能合并返回 null。两边的字都留下，接在一起。 */
export function mergeCells(block: string, r: number, c: number, dr: 0 | 1 | number, dc: 0 | 1 | number): string | null {
  const grid = pipeGrid(block)
  if (!grid) return null
  const layout = shownLayout(block) ?? { header: 1, merges: [] }
  const a = mergeAt(layout, r, c)
  const [r2, c2] = [a.r + (dr ? a.rows : 0), a.c + (dc ? a.cols : 0)]
  if (r2 >= grid.length || c2 >= grid[0].length) return null
  const b = mergeAt(layout, r2, c2)
  // 两块要对得齐，合起来还是一个矩形；表头和正文不能并到一起
  if (dc ? b.r !== a.r || b.rows !== a.rows : b.c !== a.c || b.cols !== a.cols) return null
  if (a.r < layout.header !== b.r + b.rows - 1 < layout.header) return null
  const next: Merge = { r: a.r, c: a.c, rows: dr ? a.rows + b.rows : a.rows, cols: dc ? a.cols + b.cols : a.cols }
  const words = [grid[a.r][a.c], grid[b.r][b.c]].filter(Boolean).join(' ')
  let out = grid[b.r][b.c] ? putCell(putCell(block, a.r, a.c, words), b.r, b.c, '') : block
  const same = (m: Merge) => (m.r === a.r && m.c === a.c) || (m.r === b.r && m.c === b.c)
  out = setLayout(out, { ...layout, merges: [...layout.merges.filter((m) => !same(m)), next] })
  return out
}

/** 换画线的方式（null 为三线表）、表头加不加粗；没提到的照旧。 */
export function setLooks(block: string, looks: { lines?: Lines | null; bold?: boolean }): string {
  const now = shownLayout(block) ?? { header: 1, merges: [] }
  return setLayout(block, { ...now, ...looks, lines: looks.lines === undefined ? now.lines : (looks.lines ?? undefined) })
}

export function splitCell(block: string, r: number, c: number): string {
  const layout = shownLayout(block)
  return layout ? setLayout(block, { ...layout, merges: layout.merges.filter((m) => mergeAt(layout, r, c) !== m) }) : block
}
