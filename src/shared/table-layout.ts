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
export type CellAlign = 'left' | 'center' | 'right'
/** r 是行号，从 1 数起，与 rules 相同；c 是第几列，从 0 数起 */
export interface PartRule { r: number; c: number; cols: number }
export interface TableLayout {
  /** 前几行是表头 */
  header: number
  merges: Merge[]
  /** 原文除了三线还画了什么：grid 是完整网格，cols 只有列与列之间的竖线；不写就是三线表 */
  lines?: Lines
  /** 原文的表头是粗体（`head=bold`）；不写就不加粗 */
  bold?: boolean
  /** 正文里哪几行下面另有一条贯穿的横线（`rules=5,9-11`，行号与 merge 相同）；表头下面和表尾的线本来就有，不用写 */
  rules?: number[]
  /** 只画几列的横线（`rules=3B-G`：第 3 行下面从 B 画到 G）。画在表头最后一行下面的，代替那里贯穿的线 */
  parts?: PartRule[]
  /** 表头各列的对齐，和正文不一样时才写（`headalign=center,left,`，空着的照正文）；列数对不上时不算数。跨列的表头总是居中 */
  headAligns?: (CellAlign | null)[]
  /** 正文里合并了整行的分组标题：不写居中，`band=left` 靠左 */
  band?: 'left'
  /** 照内容定宽、居中（`width=fit`）；不写就占满一栏 */
  fit?: boolean
  /** 哪几列按小数点对齐（`decimal=B-D,F`），从 0 数起；不写就不对 */
  decimals?: number[]
  /** 各列占多宽，百分比（`widths=40,30,30`）；不写就按内容排。写了 width=fit 而加起来不到 100 的，整张表就占那么宽。列数对不上时不算数 */
  widths?: number[]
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
  const ruled = /\brules\s*=\s*(\d[\dA-Z,-]*)/i.exec(body)?.[1] ?? ''
  const rules = parseRules(ruled)
  const parts = parseParts(ruled)
  const decimals = parseColumns(/\bdecimal\s*=\s*([A-Z][A-Z,-]*)/i.exec(body)?.[1] ?? '')
  const headAligns = /\bheadalign\s*=\s*([a-z,-]+)/i.exec(body)?.[1].toLowerCase().split(',').map((s) => (s === 'left' || s === 'center' || s === 'right' ? s : null))
  const widths = (/\bwidths\s*=\s*(\d[\d.,]*)/i.exec(body)?.[1] ?? '').split(',').map(Number).filter((n) => n > 0)
  return { header: Math.max(1, header), merges, ...(widths.length && { widths }), ...(lines && { lines }), ...(/\bhead\s*=\s*bold\b/i.test(body) && { bold: true }), ...(rules.length && { rules }), ...(parts.length && { parts }), ...(headAligns?.some(Boolean) && { headAligns }), ...(/\bband\s*=\s*left\b/i.test(body) && { band: 'left' as const }), ...(/\bwidth\s*=\s*fit\b/i.test(body) && { fit: true }), ...(decimals.length && { decimals }) }
}

/** 「5,9-11」→ [5, 9, 10, 11] */
function parseRules(s: string): number[] {
  const out = new Set<number>()
  for (const one of s.split(',')) {
    const m = /^(\d{1,3})(?:-(\d{1,3}))?$/.exec(one)
    if (m) for (let n = Number(m[1]); n <= Number(m[2] ?? m[1]); n++) if (n) out.add(n)
  }
  return [...out].sort((a, b) => a - b)
}
/** 「5,3B-G」里带列的那几项 */
function parseParts(s: string): PartRule[] {
  return s.split(',').flatMap((one) => {
    const m = /^(\d{1,3})([A-Z]{1,2})(?:-\d*([A-Z]{1,2}))?$/i.exec(one)
    if (!m || !Number(m[1])) return []
    const [from, to] = [columnIndex(m[2]), columnIndex(m[3] ?? m[2])].sort((a, b) => a - b)
    return [{ r: Number(m[1]), c: from, cols: to - from + 1 }]
  })
}
/** 「B-D,F」→ [1, 2, 3, 5] */
function parseColumns(s: string): number[] {
  const out = new Set<number>()
  for (const one of s.split(',')) {
    const m = /^([A-Z]{1,2})(?:-([A-Z]{1,2}))?$/i.exec(one)
    if (m) for (let c = columnIndex(m[1]); c <= columnIndex(m[2] ?? m[1]); c++) out.add(c)
  }
  return [...out].sort((a, b) => a - b)
}
function columnsText(columns: number[]): string {
  const runs: number[][] = []
  for (const c of [...columns].sort((a, b) => a - b)) runs.at(-1)?.at(-1) === c - 1 ? runs.at(-1)!.push(c) : runs.push([c])
  return runs.map((r) => columnName(r[0]) + (r.length > 1 ? '-' + columnName(r.at(-1)!) : '')).join(',')
}
const partText = (p: PartRule) => `${p.r}${columnName(p.c)}${p.cols > 1 ? '-' + columnName(p.c + p.cols - 1) : ''}`
/** 连续三行以上写成一段：[5, 9, 10, 11] → 「5,9-11」 */
function rulesText(rules: number[]): string {
  const runs: number[][] = []
  for (const n of [...new Set(rules)].sort((a, b) => a - b)) runs.at(-1)?.at(-1) === n - 1 ? runs.at(-1)!.push(n) : runs.push([n])
  return runs.map((r) => (r.length > 2 ? `${r[0]}-${r.at(-1)}` : r.join(','))).join(',')
}

export const layoutComment = ({ header, merges, lines, bold, rules, parts, headAligns, band, fit, decimals, widths }: TableLayout): string => {
  const ruled = [...(rules?.length ? [rulesText(rules)] : []), ...[...(parts ?? [])].sort((a, b) => a.r - b.r || a.c - b.c).map(partText)]
  const words = [
    ...(header > 1 ? [`header=${header}`] : []),
    ...(merges.length ? ['merge=' + [...merges].sort((a, b) => a.r - b.r || a.c - b.c).map((m) => `${columnName(m.c)}${m.r + 1}:${columnName(m.c + m.cols - 1)}${m.r + m.rows}`).join(',')] : []),
    ...(lines ? [`lines=${lines}`] : []),
    ...(bold ? ['head=bold'] : []),
    ...(ruled.length ? ['rules=' + ruled.join(',')] : []),
    ...(headAligns?.some(Boolean) ? ['headalign=' + headAligns.map((a) => a ?? '').join(',')] : []),
    ...(decimals?.length ? ['decimal=' + columnsText(decimals)] : []),
    ...(fit ? ['width=fit'] : []),
    ...(band ? ['band=left'] : []),
    ...(widths?.length ? ['widths=' + widths.map((w) => Math.max(1, Math.round(w * 10) / 10)).join(',')] : [])
  ]
  return words.length ? `<!-- table: ${words.join(' ')} -->` : ''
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
export function usableMerges(layout: TableLayout, height: number, width: number, blank: (r: number, c: number) => boolean, refused?: (m: Merge, why: string) => void): Merge[] {
  const taken = new Set<number>()
  return layout.merges.filter((m) => {
    const no = (why: string) => (refused?.(m, why), false)
    if (m.r + m.rows > height || m.c + m.cols > width) return no(`超出了表格（共 ${height} 行、${width} 列）`)
    if (m.r < layout.header && m.r + m.rows > layout.header) return no(`跨了表头和正文（表头是前 ${layout.header} 行）`)
    const cells: number[] = []
    for (let r = m.r; r < m.r + m.rows; r++)
      for (let c = m.c; c < m.c + m.cols; c++) {
        if (taken.has(r * width + c)) return no('和别的合并重叠')
        if ((r !== m.r || c !== m.c) && !blank(r, c)) return no(`被盖住的 ${columnName(c)}${r + 1} 里还有内容，应当留空`)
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

/** 一张管道表的版式哪里写得不对：这些地方显示时会被忽略，看不出报错。没问题返回空数组。 */
export function layoutProblems(block: string): string[] {
  const grid = pipeGrid(block)
  if (!grid) return []
  const [height, width] = [grid.length, grid[0].length]
  const out: string[] = []
  const rows = stripLayout(block).split('\n').filter((l) => l.includes('|') && !DELIMITER.test(l)).map((l) => rowCells(l).length)
  rows.forEach((n, i) => { if (n > width) out.push(`第 ${i + 1} 行有 ${n} 格，第 1 行只有 ${width} 格，多出来的不会显示`) })
  const layout = layoutOf(block)
  if (!layout) return out
  if (layout.header >= height) out.push(`header=${layout.header}，可整张表只有 ${height} 行`)
  usableMerges(layout, height, width, (r, c) => !grid[r][c], (m, why) => out.push(`合并 ${columnName(m.c)}${m.r + 1}:${columnName(m.c + m.cols - 1)}${m.r + m.rows} 无效：${why}`))
  const far = [...(layout.rules ?? []), ...(layout.parts ?? []).map((p) => p.r)].filter((n) => n >= height)
  if (far.length) out.push(`rules 里的第 ${far.join('、')} 行下面没有别的行（共 ${height} 行，表尾的线不用写）`)
  for (const p of layout.parts ?? []) if (p.c + p.cols > width) out.push(`rules 里的 ${partText(p)} 超出了表格（共 ${width} 列）`)
  const past = layout.decimals?.filter((c) => c >= width) ?? []
  if (past.length) out.push(`decimal 里的 ${columnsText(past)} 超出了表格（共 ${width} 列）`)
  if (layout.headAligns && layout.headAligns.length !== width) out.push(`headalign 写了 ${layout.headAligns.length} 列，表格有 ${width} 列，不会生效`)
  return out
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

/** 换画线的方式（null 为三线表）、表头加不加粗、正文里的横线；没提到的照旧。 */
export function setLooks(block: string, looks: { lines?: Lines | null; bold?: boolean; rules?: number[]; parts?: PartRule[]; widths?: number[] }): string {
  const now = shownLayout(block) ?? { header: 1, merges: [] }
  return setLayout(block, { ...now, ...looks, lines: looks.lines === undefined ? now.lines : (looks.lines ?? undefined) })
}

export function splitCell(block: string, r: number, c: number): string {
  const layout = shownLayout(block)
  return layout ? setLayout(block, { ...layout, merges: layout.merges.filter((m) => mergeAt(layout, r, c) !== m) }) : block
}

// ── 增删行列：行列号从 0 数起，第 0 行是表头那一行；合并和横线跟着挪 ──
/** 一段 [from, from+size) 在第 at 处插进一格、去掉一格之后 */
const grown = (from: number, size: number, at: number): [number, number] => (at <= from ? [from + 1, size] : at < from + size ? [from, size + 1] : [from, size])
const shrunk = (from: number, size: number, at: number): [number, number] => (at < from ? [from - 1, size] : at < from + size ? [from, size - 1] : [from, size])
const relaid = (block: string, next: string, change: (l: TableLayout) => TableLayout): string => {
  const layout = layoutOf(block)
  if (!layout) return next
  const to = change(layout)
  return setLayout(next, { ...to, merges: to.merges.filter((m) => m.rows > 0 && m.cols > 0 && m.rows * m.cols > 1), parts: to.parts?.filter((p) => p.cols > 0) })
}
const rowsAt = (lines: string[]) => lines.flatMap((l, i) => (l.includes('|') && !DELIMITER.test(l) ? [i] : []))

/** 在第 at 行前面加一行空的；等于行数就是加在最后。表头前面加不了。 */
export function insertRow(block: string, at: number): string | null {
  const grid = pipeGrid(block)
  if (!grid || at < 1 || at > grid.length) return null
  const lines = block.split('\n')
  const rows = rowsAt(lines)
  lines.splice(at < grid.length ? rows[at] : at === 1 ? rows[0] + 2 : rows[at - 1] + 1, 0, '|' + '  |'.repeat(grid[0].length))
  return relaid(block, lines.join('\n'), (l) => ({
    ...l, header: at < l.header ? l.header + 1 : l.header,
    merges: l.merges.map((m) => { const [r, rows] = grown(m.r, m.rows, at); return { ...m, r, rows } }),
    rules: l.rules?.map((n) => (n > at ? n + 1 : n)),
    parts: l.parts?.map((p) => (p.r > at ? { ...p, r: p.r + 1 } : p))
  }))
}
/** 删掉一行；表头那一行不能删。 */
export function removeRow(block: string, r: number): string | null {
  const grid = pipeGrid(block)
  if (!grid || r < 1 || r >= grid.length) return null
  const lines = block.split('\n')
  lines.splice(rowsAt(lines)[r], 1)
  return relaid(block, lines.join('\n'), (l) => ({
    ...l, header: r < l.header ? Math.max(1, l.header - 1) : l.header,
    merges: l.merges.map((m) => { const [at, rows] = shrunk(m.r, m.rows, r); return { ...m, r: at, rows } }),
    rules: l.rules?.map((n) => (n > r ? n - 1 : n)).filter((n) => n > 0 && n < grid.length - 1),
    parts: l.parts?.map((p) => (p.r > r ? { ...p, r: p.r - 1 } : p)).filter((p) => p.r > 0 && p.r < grid.length - 1)
  }))
}
const eachRow = (block: string, width: number, change: (cells: string[], delimiter: boolean) => void) => {
  const lines = block.split('\n')
  const rows = rowsAt(lines)
  for (const i of [...rows, rows[0] + 1]) {
    const cells = rowCells(lines[i]).slice(0, width)
    while (cells.length < width) cells.push('')
    change(cells, i === rows[0] + 1)
    lines[i] = '| ' + cells.join(' | ') + ' |'
  }
  return lines.join('\n')
}
/** 在第 at 列前面加一列空的；等于列数就是加在最右边。 */
/** 加一列时别的列让出平均的一份；删一列时别的按比例补上 */
/** 各列加起来占一栏的百分之几。太小的多半只是写的比例（1,1,2），当成占满 */
export const tableShare = (widths: number[]): number => { const total = widths.reduce((a, b) => a + b, 0); return total >= 15 && total < 99 ? total : 100 }
const widthsWith = (l: TableLayout, change: (w: number[]) => number[]): Pick<TableLayout, 'widths'> => {
  if (!l.widths) return {}
  const next = change([...l.widths])
  const total = next.reduce((a, b) => a + b, 0)
  return { widths: next.map((w) => (w / total) * tableShare(l.widths!)) }
}
export function insertColumn(block: string, at: number): string | null {
  const width = pipeGrid(block)?.[0].length
  if (!width || at < 0 || at > width) return null
  return relaid(block, eachRow(block, width, (cells, delimiter) => cells.splice(at, 0, delimiter ? '---' : '')), (l) => ({ ...l, ...widthsWith(l, (w) => { w.splice(at, 0, w.reduce((a, b) => a + b, 0) / width); return w }), decimals: l.decimals?.map((c) => (c >= at ? c + 1 : c)), headAligns: l.headAligns && [...l.headAligns.slice(0, at), null, ...l.headAligns.slice(at)], parts: l.parts?.map((p) => { const [c, cols] = grown(p.c, p.cols, at); return { ...p, c, cols } }), merges: l.merges.map((m) => { const [c, cols] = grown(m.c, m.cols, at); return { ...m, c, cols } }) }))
}
export function removeColumn(block: string, c: number): string | null {
  const width = pipeGrid(block)?.[0].length
  if (!width || width < 2 || c < 0 || c >= width) return null
  return relaid(block, eachRow(block, width, (cells) => cells.splice(c, 1)), (l) => ({ ...l, ...widthsWith(l, (w) => { w.splice(c, 1); return w }), decimals: l.decimals?.filter((i) => i !== c).map((i) => (i > c ? i - 1 : i)), headAligns: l.headAligns?.filter((_, i) => i !== c), parts: l.parts?.map((p) => { const [at, cols] = shrunk(p.c, p.cols, c); return { ...p, c: at, cols } }), merges: l.merges.map((m) => { const [at, cols] = shrunk(m.c, m.cols, c); return { ...m, c: at, cols } }) }))
}

// ── 对齐、换序、排序 ──
/** 各列在 `---` 那一行里写的对齐；没写的为 null */
export function columnAligns(block: string): (CellAlign | null)[] {
  const lines = block.split('\n')
  const at = rowsAt(lines)[0]
  return rowCells(lines[at + 1] ?? '').map((s) => (/^:-*:$/.test(s) ? 'center' : /-:$/.test(s) ? 'right' : /^:-/.test(s) ? 'left' : null))
}
export function alignColumn(block: string, c: number, align: CellAlign | null): string | null {
  const width = pipeGrid(block)?.[0].length
  if (!width || c < 0 || c >= width) return null
  const lines = block.split('\n')
  const i = rowsAt(lines)[0] + 1
  const cells = rowCells(lines[i])
  while (cells.length < width) cells.push('---')
  cells[c] = align === 'center' ? ':---:' : align === 'right' ? '---:' : align === 'left' ? ':---' : '---'
  lines[i] = '| ' + cells.join(' | ') + ' |'
  return lines.join('\n')
}
/** 第 r 行和隔壁换位置。表头、跨行合并的地方不动。 */
export function moveRow(block: string, r: number, step: -1 | 1): string | null {
  const grid = pipeGrid(block)
  const layout = shownLayout(block)
  const to = r + step
  const head = layout?.header ?? 1
  if (!grid || r < head || to < head || to >= grid.length || layout?.merges.some((m) => m.rows > 1 && [r, to].some((x) => x >= m.r && x < m.r + m.rows))) return null
  const lines = block.split('\n')
  const rows = rowsAt(lines)
  ;[lines[rows[r]], lines[rows[to]]] = [lines[rows[to]], lines[rows[r]]]
  return relaid(block, lines.join('\n'), (l) => ({ ...l, merges: l.merges.map((m) => (m.r === r ? { ...m, r: to } : m.r === to ? { ...m, r } : m)) }))
}
/** 第 c 列和隔壁换位置；跨列合并的地方不动。 */
export function moveColumn(block: string, c: number, step: -1 | 1): string | null {
  const width = pipeGrid(block)?.[0].length
  const to = c + step
  if (!width || c < 0 || to < 0 || c >= width || to >= width || shownLayout(block)?.merges.some((m) => m.cols > 1 && [c, to].some((x) => x >= m.c && x < m.c + m.cols))) return null
  const swap = <T>(list: T[]) => { [list[c], list[to]] = [list[to], list[c]] }
  return relaid(block, eachRow(block, width, swap), (l) => ({ ...l, ...widthsWith(l, (w) => { swap(w); return w }), decimals: l.decimals?.map((i) => (i === c ? to : i === to ? c : i)), ...(l.headAligns?.length === width && { headAligns: l.headAligns.map((a, i, all) => (i === c ? all[to] : i === to ? all[c] : a)) }), merges: l.merges.map((m) => (m.c === c ? { ...m, c: to } : m.c === to ? { ...m, c } : m)) }))
}
export function duplicateRow(block: string, r: number): string | null {
  const more = r >= (shownLayout(block)?.header ?? 1) ? insertRow(block, r + 1) : null
  if (!more) return null
  const lines = more.split('\n')
  const rows = rowsAt(lines)
  lines[rows[r + 1]] = lines[rows[r]]
  return lines.join('\n')
}
const worth = (s: string) => { const n = Number(s.replace(/[\s,$€£¥%％*_\\()（）]/g, '').replace(/[−–]/g, '-')); return s.trim() && Number.isFinite(n) ? n : null }
/** 按第 c 列给正文各行排序：都是数字就比大小，不然比文字；空的排最后。有合并、分组横线的表顺序有讲究，不排。 */
export function sortRows(block: string, c: number, dir: 1 | -1): string | null {
  const grid = pipeGrid(block)
  const layout = shownLayout(block)
  const head = layout?.header ?? 1
  if (!grid || grid.length - head < 2 || layout?.rules?.some((n) => n > head) || layout?.parts?.some((p) => p.r > head) || layout?.merges.some((m) => m.r + m.rows > head)) return null
  const body = grid.slice(head).map((row, i) => ({ i: i + head, s: row[c] ?? '' }))
  const numeric = body.every(({ s }) => !s.trim() || worth(s) !== null)
  const sorted = [...body].sort((a, b) => (!a.s.trim() || !b.s.trim() ? Number(!a.s.trim()) - Number(!b.s.trim()) : dir * (numeric ? worth(a.s)! - worth(b.s)! : a.s.localeCompare(b.s, 'zh'))) || a.i - b.i)
  const lines = block.split('\n')
  const rows = rowsAt(lines)
  const next = [...lines]
  sorted.forEach(({ i }, k) => { next[rows[k + head]] = lines[rows[i]] })
  return next.join('\n')
}
