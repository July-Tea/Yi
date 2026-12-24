/**
 * 并排：几段内容排成几栏。正文不动，只在前后插几行注释，每个标记自成一段：
 *
 *   <!-- columns: 1 1 -->
 *
 *   ![](assets/a.png)
 *
 *   <!-- column -->
 *
 *   ![](assets/b.png)
 *
 *   <!-- /columns -->
 *
 * 数字是各栏的宽度比例。不认识这些注释的软件照常从上往下显示。标记没配成对的，当它不存在。
 * 图片大小写在图片下一行：<!-- image: width=60% -->，占所在那一栏的宽度。
 */
import { captionFor, captionOf } from './captions'

export const MAX_COLUMNS = 4
export type Marker = 'open' | 'column' | 'close'
const MARKER = /^[ \t]*<!--[ \t]*(?:(columns:)[ \t]*([\d. \t]*)|(column)|(\/columns))[ \t]*-->[ \t]*$/i

export const markerOf = (block: string): Marker | null => {
  if (!block.includes('<!--')) return null
  const m = MARKER.exec(block)
  return m && (m[1] ? 'open' : m[3] ? 'column' : 'close')
}
const widthsIn = (block: string) => (MARKER.exec(block)?.[2] ?? '').trim().split(/\s+/).map(Number).filter((n) => n > 0 && Number.isFinite(n))

export interface Group { open: number; close: number; widths: number[]; /** 每一栏里是哪几段 */ columns: number[][] }

/** 宽度和栏数对齐：少的按平均补，多的不要。 */
const fit = (widths: number[], n: number) => {
  const mean = widths.length ? widths.reduce((a, b) => a + b, 0) / widths.length : 1
  return Array.from({ length: n }, (_, i) => widths[i] ?? mean)
}

/** 找出配成对的标记；of 说明第 i 项是哪种标记。段落和语法树共用。 */
export function groupRanges<T>(list: readonly T[], of: (item: T) => Marker | null, widths: (item: T) => number[]): Group[] {
  const out: Group[] = []
  let open = -1
  let columns: number[][] = [[]]
  list.forEach((item, i) => {
    const kind = of(item)
    if (kind === 'open') { open = i; columns = [[]] }
    else if (open < 0) return
    else if (kind === 'column') columns.push([])
    else if (kind === 'close') { out.push({ open, close: i, widths: fit(widths(list[open]), columns.length), columns }); open = -1 }
    else columns.at(-1)!.push(i)
  })
  return out
}
export const parseWidths = widthsIn
export const groupsOf = (blocks: string[]): Group[] => (blocks.some((b) => b.startsWith('<!--')) ? groupRanges(blocks, markerOf, widthsIn) : [])
export const groupAt = (blocks: string[], i: number): Group | undefined => groupsOf(blocks).find((g) => i >= g.open && i <= g.close)
/** 配成对的标记占的段：界面上不当成一段显示。 */
export function hiddenRows(blocks: string[]): Set<number> {
  return new Set(groupsOf(blocks).flatMap((g) => [g.open, g.close, ...Array.from({ length: g.close - g.open - 1 }, (_, k) => g.open + 1 + k).filter((i) => markerOf(blocks[i]))]))
}
/** 去掉所有并排标记，只留内容。 */
export const withoutMarkers = (blocks: string[]): string[] => (blocks.some((b) => b.startsWith('<!--')) ? blocks.filter((b) => !markerOf(b)) : blocks)

// ── 改动：先拆成一棵浅树，改完再写回去 ──
interface Row { widths: number[]; columns: number[][] }
type Node = number | Row

function toNodes(blocks: string[]): Node[] {
  const out: Node[] = []
  let at = 0
  for (const g of groupsOf(blocks)) {
    for (; at < g.open; at++) out.push(at)
    out.push({ widths: g.widths, columns: g.columns.map((c) => [...c]) })
    at = g.close + 1
  }
  for (; at < blocks.length; at++) out.push(at)
  return out
}

/** 一样宽写 1 1 1；手写的整数比例留着；拖出来的按百分比取整。 */
export function widthsText(widths: number[]): string {
  const total = widths.reduce((a, b) => a + b, 0)
  if (widths.every((w) => Math.abs(w / total - 1 / widths.length) < 0.004)) return widths.map(() => 1).join(' ')
  if (widths.every((w) => Number.isInteger(w) && w <= 100)) return widths.join(' ')
  return widths.map((w) => Math.max(1, Math.round((w / total) * 100))).join(' ')
}

/** 空栏去掉，只剩一栏的就不用并排了。 */
function write(nodes: Node[], blocks: string[]): string[] {
  const out: string[] = []
  for (const n of nodes) {
    if (typeof n === 'number') { out.push(blocks[n]); continue }
    const kept = n.columns.flatMap((c, i) => (c.length ? [{ c, w: n.widths[i] }] : []))
    if (kept.length < 2) { kept.forEach(({ c }) => c.forEach((i) => out.push(blocks[i]))); continue }
    out.push(`<!-- columns: ${widthsText(kept.map((k) => k.w))} -->`)
    kept.forEach(({ c }, i) => { if (i) out.push('<!-- column -->'); c.forEach((b) => out.push(blocks[b])) })
    out.push('<!-- /columns -->')
  }
  return out
}
const changed = (next: string[], blocks: string[]) => (next.length === blocks.length && next.every((b, i) => b === blocks[i]) ? null : next)
const inColumn = (row: Row, i: number) => row.columns.findIndex((c) => c.includes(i))
const mean = (list: number[]) => list.reduce((a, b) => a + b, 0) / list.length

export interface Drop { /** 落在哪一段旁边 */ at: number; side: 'left' | 'right' | 'before' | 'after'; /** 只用于上下：at 所在的整组的上面、下面，不进那一栏 */ whole?: boolean }

/**
 * 把几段挪到 at 的左右（并排）或上下。unit 是 at 所在的一整块（图连同图注），新开一组时一起进那一栏。
 * 放不下（超过四栏）或没有变化返回 null。
 */
export function place(blocks: string[], moving: number[], { at, side, whole }: Drop, unit: number[] = [at]): string[] | null {
  if (!moving.length || moving.includes(at) || moving.some((i) => blocks[i] === undefined || markerOf(blocks[i]))) return null
  const gone = new Set(moving)
  let carried: number | undefined // 整栏挪走时宽度跟着走
  const nodes = toNodes(blocks).flatMap((n): Node[] => {
    if (typeof n === 'number') return gone.has(n) ? [] : [n]
    const mine = n.columns.some((c) => c.includes(at))
    const left: Row = { widths: [], columns: [] }
    n.columns.forEach((c, i) => {
      const rest = c.filter((b) => !gone.has(b))
      if (!rest.length) { if (mine && c.length) carried = n.widths[i]; return }
      left.columns.push(rest)
      left.widths.push(n.widths[i])
    })
    return left.columns.length ? [left] : []
  })
  const k = nodes.findIndex((n) => (typeof n === 'number' ? n === at : inColumn(n, at) >= 0))
  const home = nodes[k]
  if (home === undefined) return null
  if (whole && (side === 'before' || side === 'after')) nodes.splice(k + (side === 'after' ? 1 : 0), 0, ...moving)
  else if (typeof home !== 'number') {
    const c = inColumn(home, at)
    if (side === 'left' || side === 'right') {
      if (home.columns.length >= MAX_COLUMNS) return null
      const to = c + (side === 'right' ? 1 : 0)
      home.widths.splice(to, 0, carried ?? mean(home.widths))
      home.columns.splice(to, 0, moving)
    } else {
      const column = home.columns[c]
      column.splice(column.indexOf(at) + (side === 'after' ? 1 : 0), 0, ...moving)
    }
  } else if (side === 'left' || side === 'right') {
    const cell = unit.filter((i) => i === at || (!gone.has(i) && nodes.includes(i)))
    const first = Math.min(...cell.map((i) => nodes.indexOf(i)))
    const rest = nodes.filter((n) => typeof n !== 'number' || !cell.includes(n))
    rest.splice(first, 0, { widths: [1, 1], columns: side === 'left' ? [moving, cell] : [cell, moving] })
    return changed(write(rest, blocks), blocks)
  } else nodes.splice(k + (side === 'after' ? 1 : 0), 0, ...moving)
  return changed(write(nodes, blocks), blocks)
}

/** 把列出的几段排成一组，放在最靠前那一段的位置；它们原来在别的组里的，先从那一组解开。 */
export function arrange(blocks: string[], columns: number[][], widths?: number[]): string[] {
  const all = columns.flat()
  const nodes = toNodes(blocks).flatMap((n): Node[] => (typeof n !== 'number' && n.columns.some((c) => c.some((i) => all.includes(i))) ? n.columns.flat() : [n]))
  const at = nodes.findIndex((n) => typeof n === 'number' && all.includes(n))
  const rest: Node[] = nodes.filter((n) => typeof n !== 'number' || !all.includes(n))
  rest.splice(at, 0, { widths: fit(widths?.length === columns.length ? widths : [], columns.length), columns })
  return write(rest, blocks)
}

/** 第 i 段所在的那一组解开，照原来的先后上下排。 */
export const dissolve = (blocks: string[], i: number): string[] => write(toNodes(blocks).flatMap((n): Node[] => (typeof n !== 'number' && inColumn(n, i) >= 0 ? n.columns.flat() : [n])), blocks)

export const resize = (blocks: string[], i: number, widths: number[]): string[] => write(toNodes(blocks).map((n) => (typeof n !== 'number' && inColumn(n, i) >= 0 ? { ...n, widths: fit(widths, n.columns.length) } : n)), blocks)

/** 删改过段落以后收拾一下：空栏、只剩一栏的组。row 是这时关心的那一段，返回它的新段号。 */
export function tidyColumns(blocks: string[], row = -1): { blocks: string[]; row: number } {
  if (!blocks.some((b) => b.startsWith('<!--'))) return { blocks, row }
  const groups = groupsOf(blocks)
  const bad = groups.filter((g) => g.columns.some((c) => !c.length))
  if (!bad.length) return { blocks, row }
  const drop = new Set<number>()
  for (const g of bad) {
    const kept = g.columns.filter((c) => c.length)
    const marks = Array.from({ length: g.close - g.open + 1 }, (_, k) => g.open + k).filter((i) => markerOf(blocks[i]))
    if (kept.length < 2) marks.forEach((i) => drop.add(i))
    else {
      // 第 k 栏前面的那个标记：k 为 0 时是开头，别的是分栏
      const seps = marks.slice(1, -1)
      g.columns.forEach((c, k) => { if (!c.length) drop.add(k ? seps[k - 1] : seps[0]) })
    }
  }
  const next = blocks.flatMap((b, i) => {
    if (drop.has(i)) return []
    const g = bad.find((g) => g.open === i)
    return [g ? `<!-- columns: ${widthsText(g.widths.filter((_, k) => g.columns[k].length))} -->` : b]
  })
  return { blocks: next, row: row - [...drop].filter((i) => i < row).length }
}

// ── 图连同它的图注 ──
const IMAGE = /^!\[[^\]]*\]\([^)\n]+\)$/
const SIZE = /\n[ \t]*<!--[ \t]*image:[ \t]*width[ \t]*=[ \t]*(\d{1,3})%[ \t]*-->[ \t]*$/i
export const imageSizeOf = (comment: string): number | null => { const m = SIZE.exec('\n' + comment.trim()); return m ? Math.min(100, Math.max(5, Number(m[1]))) : null }
export const stripSize = (block: string): string => (block.includes('<!--') ? block.replace(SIZE, '') : block)
export const isImage = (block: string): boolean => IMAGE.test(stripSize(block.trim()))
export const imageWidth = (block: string): number | null => (isImage(block) ? imageSizeOf(SIZE.exec(block.trim())?.[0] ?? '') : null)
/** width 是百分比；null 恢复原来的大小。不是单独一张图的返回 null。 */
export const setImageWidth = (block: string, width: number | null): string | null =>
  !isImage(block) ? null : stripSize(block.trim()) + (width === null ? '' : `\n<!-- image: width=${Math.round(Math.min(100, Math.max(5, width)))}% -->`)

const isTable = (b: string) => /^\s*(?:\||<table\b)/i.test(b)
const label = (b: string) => b.replace(/^[>*_#\s]+/, '')
/** 写明了、或按开头认得出是题注的；说清是图还是表的，只归那一种 */
const captions = (b: string, what: 'figure' | 'table') => captionOf(b)?.kind === 'caption' && (captionFor(b) ?? what) === what
const off = (b: string) => /<!--[ \t]*caption[ \t]*:[ \t]*off\b/i.test(b)
const isFigureCaption = (b: string) => captions(b, 'figure') || !off(b) && /^(?:(?:Supplementary|Appendix)\s+)?(?:Figure|Fig\.?|图)\s*[A-Z]{0,2}[.-]?\d/i.test(label(b)) && b.length < 1200
const isTableCaption = (b: string) => captions(b, 'table') || !off(b) && /^(?:(?:Supplementary|Appendix)\s+)?(?:Table|表)\s*(?:[A-Z]{0,2}[.-]?\d|[IVX]+\b)/i.test(label(b)) && b.startsWith('>')
const isNote = (b: string) => captionOf(b)?.kind === 'note' || b.startsWith('>') && /^(?:Notes?|Source|注|说明|资料来源)\s*[*_]*\s*[:：.]/i.test(label(b))

/**
 * 第 i 段和它紧挨着的题注、注释算一块，挪的时候一起走。几张图共用一条图注时，图注不跟着其中一张走。
 * 已经在某一栏里的，只在那一栏里找。
 */
export function unitOf(blocks: string[], i: number): number[] {
  const g = groupAt(blocks, i)
  const list = g ? g.columns.find((c) => c.includes(i)) ?? [i] : null
  const get = (k: number) => (list ? (list.includes(k) ? blocks[k] : undefined) : markerOf(blocks[k] ?? '<!-- column -->') ? undefined : blocks[k])
  const out = [i]
  if (isImage(blocks[i])) {
    // 从这一串图和图注的开头看起，才知道图注是写在图上面还是下面
    let start = i
    while (get(start - 1) !== undefined && (isImage(get(start - 1)!) || isFigureCaption(get(start - 1)!))) start--
    const above = isFigureCaption(blocks[start]) && start < i
    const near = above ? i - 1 : i + 1
    const other = above ? i + 1 : i - 1
    const shared = (get(other) !== undefined && isImage(get(other)!)) || (!list && !above && markerOf(blocks[i - 1] ?? '') === 'close')
    if (!shared && get(near) !== undefined && isFigureCaption(get(near)!)) out.push(near)
  } else if (isTable(blocks[i])) {
    if (get(i - 1) !== undefined && isTableCaption(get(i - 1)!)) out.push(i - 1)
    else if (get(i + 1) !== undefined && isTableCaption(get(i + 1)!)) out.push(i + 1)
  } else return out
  for (let k = Math.max(...out) + 1; get(k) !== undefined && isNote(get(k)!); k++) out.push(k)
  return out.sort((a, b) => a - b)
}
/** 同上，但题注也代表它那张图、那张表：说「和这一段并排」时，不能只带走题注。 */
export function wholeOf(blocks: string[], i: number): number[] {
  const own = unitOf(blocks, i)
  if (own.length > 1) return own
  for (const j of [i + 1, i - 1, i + 2, i - 2]) if (blocks[j] !== undefined && !markerOf(blocks[j])) { const u = unitOf(blocks, j); if (u.length > 1 && u.includes(i)) return u }
  return own
}

/** 紧挨着图表（或它的题注、附注）的一段：多半就是题注、附注 */
export const besideFloat = (blocks: string[], i: number): boolean => [i - 1, i + 1].some((k) => { const b = blocks[k]; return b !== undefined && (!!markerOf(b) || isImage(b) || isTable(b) || !!captionOf(b)) })

const isHeading = (b: string) => /^#{1,6}\s/.test(b)
/** 几段各自成一栏；连着的图和图注合在一栏。凑不成 2–4 栏，或里面有标题的返回 null。 */
export function rowOf(blocks: string[], rows: number[]): string[] | null {
  const columns: number[][] = []
  for (const i of rows) if (!markerOf(blocks[i]) && !columns.some((c) => c.includes(i))) columns.push(wholeOf(blocks, i).filter((k) => !columns.some((c) => c.includes(k))))
  if (columns.length < 2 || columns.length > MAX_COLUMNS || columns.flat().some((i) => isHeading(blocks[i]))) return null
  return changed(arrange(blocks, columns), blocks)
}
