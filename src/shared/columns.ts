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
 * 各栏高矮不一时怎么对齐写在后面：<!-- columns: 1 1 valign=middle -->，不写就是顶端对齐。
 * 图片的大小和位置写在图片下一行：<!-- image: width=60% align=left -->，宽度占所在那一栏，不写 align 就居中。
 */
import { captionOf, sidesOf, type Part } from './captions'

export const MAX_COLUMNS = 4
export type Marker = 'open' | 'column' | 'close'
const MARKER = /^[ \t]*<!--[ \t]*(?:(columns:)[ \t]*([\d. \t]*)(?:valign=(top|middle|bottom)[ \t]*)?|(column)|(\/columns))[ \t]*-->[ \t]*$/i
export type Valign = 'top' | 'middle' | 'bottom'

export const markerOf = (block: string): Marker | null => {
  if (!block.includes('<!--')) return null
  const m = MARKER.exec(block)
  return m && (m[1] ? 'open' : m[4] ? 'column' : 'close')
}
const widthsIn = (block: string) => (MARKER.exec(block)?.[2] ?? '').trim().split(/\s+/).map(Number).filter((n) => n > 0 && Number.isFinite(n))

export const parseValign = (block: string): Valign | undefined => { const v = MARKER.exec(block)?.[3]?.toLowerCase() as Valign | undefined; return v === 'top' ? undefined : v }

export interface Group { open: number; close: number; widths: number[]; /** 顶端对齐的不写 */ valign?: Valign; /** 每一栏里是哪几段 */ columns: number[][] }

/** 宽度和栏数对齐：少的按平均补，多的不要。 */
const fit = (widths: number[], n: number) => {
  const mean = widths.length ? widths.reduce((a, b) => a + b, 0) / widths.length : 1
  return Array.from({ length: n }, (_, i) => widths[i] ?? mean)
}

/** 找出配成对的标记；of 说明第 i 项是哪种标记。段落和语法树共用。 */
export function groupRanges<T>(list: readonly T[], of: (item: T) => Marker | null, widths: (item: T) => number[], valign?: (item: T) => Valign | undefined): Group[] {
  const out: Group[] = []
  let open = -1
  let columns: number[][] = [[]]
  list.forEach((item, i) => {
    const kind = of(item)
    if (kind === 'open') { open = i; columns = [[]] }
    else if (open < 0) return
    else if (kind === 'column') columns.push([])
    else if (kind === 'close') { out.push({ open, close: i, widths: fit(widths(list[open]), columns.length), columns, ...(valign?.(list[open]) && { valign: valign(list[open]) }) }); open = -1 }
    else columns.at(-1)!.push(i)
  })
  return out
}
export const parseWidths = widthsIn
export const groupsOf = (blocks: string[]): Group[] => (blocks.some((b) => b.startsWith('<!--')) ? groupRanges(blocks, markerOf, widthsIn, parseValign) : [])
export const groupAt = (blocks: string[], i: number): Group | undefined => groupsOf(blocks).find((g) => i >= g.open && i <= g.close)
/** 配成对的标记占的段：界面上不当成一段显示。 */
export function hiddenRows(blocks: string[]): Set<number> {
  return new Set(groupsOf(blocks).flatMap((g) => [g.open, g.close, ...Array.from({ length: g.close - g.open - 1 }, (_, k) => g.open + 1 + k).filter((i) => markerOf(blocks[i]))]))
}
/** 去掉所有并排标记，只留内容。 */
export const withoutMarkers = (blocks: string[]): string[] => (blocks.some((b) => b.startsWith('<!--')) ? blocks.filter((b) => !markerOf(b)) : blocks)

// ── 改动：先拆成一棵浅树，改完再写回去 ──
interface Row { widths: number[]; columns: number[][]; valign?: Valign }
type Node = number | Row

function toNodes(blocks: string[]): Node[] {
  const out: Node[] = []
  let at = 0
  for (const g of groupsOf(blocks)) {
    for (; at < g.open; at++) out.push(at)
    out.push({ widths: g.widths, valign: g.valign, columns: g.columns.map((c) => [...c]) })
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

const openMark = (widths: number[], valign?: Valign) => `<!-- columns: ${widthsText(widths)}${valign && valign !== 'top' ? ` valign=${valign}` : ''} -->`

/** 空栏去掉，只剩一栏的就不用并排了。 */
function write(nodes: Node[], blocks: string[]): string[] {
  const out: string[] = []
  for (const n of nodes) {
    if (typeof n === 'number') { out.push(blocks[n]); continue }
    const kept = n.columns.flatMap((c, i) => (c.length ? [{ c, w: n.widths[i] }] : []))
    if (kept.length < 2) { kept.forEach(({ c }) => c.forEach((i) => out.push(blocks[i]))); continue }
    out.push(openMark(kept.map((k) => k.w), n.valign))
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
  // 落在外面、又带着整组并排的：组原样跟着走
  const top = toNodes(blocks)
  const lands = top.find((n) => (typeof n === 'number' ? n === at : inColumn(n, at) >= 0))
  if ((side === 'before' || side === 'after') && lands !== undefined && (typeof lands === 'number' || whole)) {
    const all = (n: Node) => (typeof n === 'number' ? gone.has(n) : n.columns.flat().every((i) => gone.has(i)))
    const taken = top.filter(all)
    if (taken.some((n) => typeof n !== 'number') && taken.flatMap((n) => (typeof n === 'number' ? [n] : n.columns.flat())).length === gone.size) {
      const rest = top.filter((n) => !all(n))
      rest.splice(rest.indexOf(lands) + (side === 'after' ? 1 : 0), 0, ...taken)
      return changed(write(rest, blocks), blocks)
    }
  }
  let carried: number | undefined // 整栏挪走时宽度跟着走
  const nodes = toNodes(blocks).flatMap((n): Node[] => {
    if (typeof n === 'number') return gone.has(n) ? [] : [n]
    const mine = n.columns.some((c) => c.includes(at))
    const left: Row = { widths: [], columns: [], valign: n.valign }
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
export function arrange(blocks: string[], columns: number[][], widths?: number[], valign?: Valign): string[] {
  const all = columns.flat()
  const nodes = toNodes(blocks).flatMap((n): Node[] => (typeof n !== 'number' && n.columns.some((c) => c.some((i) => all.includes(i))) ? n.columns.flat() : [n]))
  const at = nodes.findIndex((n) => typeof n === 'number' && all.includes(n))
  const rest: Node[] = nodes.filter((n) => typeof n !== 'number' || !all.includes(n))
  rest.splice(at, 0, { widths: fit(widths?.length === columns.length ? widths : [], columns.length), columns, valign })
  return write(rest, blocks)
}

/** 第 i 段所在的那一组解开，照原来的先后上下排。 */
export const dissolve = (blocks: string[], i: number): string[] => write(toNodes(blocks).flatMap((n): Node[] => (typeof n !== 'number' && inColumn(n, i) >= 0 ? n.columns.flat() : [n])), blocks)

export const resize = (blocks: string[], i: number, widths: number[]): string[] => write(toNodes(blocks).map((n) => (typeof n !== 'number' && inColumn(n, i) >= 0 ? { ...n, widths: fit(widths, n.columns.length) } : n)), blocks)

export const setValign = (blocks: string[], i: number, valign: Valign): string[] => write(toNodes(blocks).map((n) => (typeof n !== 'number' && inColumn(n, i) >= 0 ? { ...n, valign } : n)), blocks)
/** 第 i 段所在的那一栏往左、往右换一个位置；到头了返回 null。 */
export function shiftColumn(blocks: string[], i: number, step: -1 | 1): string[] | null {
  let done = false
  const nodes = toNodes(blocks).map((n) => {
    if (typeof n === 'number') return n
    const [a, b] = [inColumn(n, i), inColumn(n, i) + step]
    if (a < 0 || b < 0 || b >= n.columns.length) return n
    const swap = <T>(list: T[]) => { const out = [...list]; [out[a], out[b]] = [out[b], out[a]]; return out }
    done = true
    return { ...n, columns: swap(n.columns), widths: swap(n.widths) }
  })
  return done ? write(nodes, blocks) : null
}

// ── 整段的操作：rows 是几段（可以不连着），并排的标记不算 ──
const headingLevel = (b: string) => /^ {0,3}(#{1,6})(?:\s|$)/.exec(b)?.[1].length ?? 0
/** 标题管着的一整节：到下一个同级或更高的标题为止。不是标题就是它自己。并排里的标题只管那一栏。 */
export function sectionOf(blocks: string[], i: number): number[] {
  const level = headingLevel(blocks[i] ?? '')
  if (!level) return [i]
  const own = groupAt(blocks, i)?.columns.find((c) => c.includes(i))
  const list = own ? own.slice(own.indexOf(i)) : blocks.map((_, k) => k).slice(i)
  const end = list.findIndex((k, n) => n > 0 && (() => { const l = headingLevel(blocks[k]); return l > 0 && l <= level && !(!own && groupAt(blocks, k)) })())
  const mine = (end < 0 ? list : list.slice(0, end)).filter((k) => !markerOf(blocks[k]))
  // 文末的脚注不归最后一节
  while (mine.length > 1 && /^\s*\[\^[^\]\s]+\][:：]/.test(blocks[mine.at(-1)!])) mine.pop()
  return mine
}
/** 往上、往下挪一个位置：越过隔壁的一整块（图连图注、并排的一组算一块）；在栏里就在那一栏里挪。到头了返回 null。 */
export function shift(blocks: string[], rows: number[], step: -1 | 1): string[] | null {
  const moving = rows.filter((i) => blocks[i] !== undefined && !markerOf(blocks[i]))
  if (!moving.length) return null
  const edge = step < 0 ? Math.min(...moving) : Math.max(...moving)
  const column = groupAt(blocks, edge)?.columns.find((c) => c.includes(edge))
  if (column && moving.every((i) => column.includes(i))) {
    const at = column[column.indexOf(edge) + step]
    return at === undefined ? null : place(blocks, moving, { at: (step < 0 ? Math.min : Math.max)(...wholeOf(blocks, at).filter((i) => column.includes(i))), side: step < 0 ? 'before' : 'after' })
  }
  let at = edge + step
  while (moving.includes(at) || (blocks[at] !== undefined && markerOf(blocks[at]) && !groupAt(blocks, at))) at += step
  if (blocks[at] === undefined) return null
  const group = groupAt(blocks, at)
  // 整组都在挪的时候，边上的标记是它自己的
  if (group && group.columns.flat().every((i) => moving.includes(i))) {
    at = step < 0 ? group.open - 1 : group.close + 1
    if (blocks[at] === undefined) return null
  }
  const next = groupAt(blocks, at)
  if (next) return place(blocks, moving, { at: next.columns.flat()[0], side: step < 0 ? 'before' : 'after', whole: true })
  // 挪的是一整节：越过隔壁的同级一整节
  const level = headingLevel(blocks[Math.min(...moving)])
  if (level && moving.length > 1) {
    if (step > 0) { const over = sectionOf(blocks, at).at(-1)!; return moveTo(blocks, moving, over, 'after') }
    for (let k = at; k >= 0; k--) { const l = headingLevel(blocks[k]); if (l && l <= level && !groupAt(blocks, k)) return moveTo(blocks, moving, k, 'before') }
  }
  const unit = wholeOf(blocks, at)
  return place(blocks, moving, { at: step < 0 ? Math.min(...unit) : Math.max(...unit), side: step < 0 ? 'before' : 'after' })
}
/** 挪到第 at 段的上面、下面；at 在并排里就挪到整组的外面。 */
export function moveTo(blocks: string[], rows: number[], at: number, side: 'before' | 'after'): string[] | null {
  const group = groupAt(blocks, at)
  const beside = group?.columns.flat().find((i) => !rows.includes(i))
  return group ? (beside === undefined ? null : place(blocks, rows, { at: beside, side, whole: true })) : place(blocks, rows, { at, side })
}
export const removeRows = (blocks: string[], rows: number[]): string[] => tidyColumns(write(toNodes(blocks).flatMap((n): Node[] => (typeof n === 'number' ? (rows.includes(n) ? [] : [n]) : [{ ...n, columns: n.columns.map((c) => c.filter((i) => !rows.includes(i))) }])), blocks)).blocks
/** 「挪到末尾」的末尾：文末那些脚注前面 */
export const endOf = (blocks: string[]): number => { let k = blocks.length - 1; while (k > 0 && /^\s*\[\^[^\]\s]+\][:：]/.test(blocks[k])) k--; return k }
/** 照样再来一份，放在后面。 */
export function duplicateRows(blocks: string[], rows: number[]): string[] {
  const mine = rows.filter((i) => blocks[i] !== undefined && !markerOf(blocks[i])).sort((a, b) => a - b)
  if (!mine.length) return blocks
  const top = toNodes(blocks)
  const taken = top.filter((n) => (typeof n === 'number' ? mine.includes(n) : n.columns.flat().every((i) => mine.includes(i))))
  if (taken.some((n) => typeof n !== 'number')) { const at = top.indexOf(taken.at(-1)!) + 1; return write([...top.slice(0, at), ...taken, ...top.slice(at)], blocks) }
  return [...blocks.slice(0, mine.at(-1)! + 1), ...mine.map((i) => blocks[i]), ...blocks.slice(mine.at(-1)! + 1)]
}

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
    return [g ? openMark(g.widths.filter((_, k) => g.columns[k].length), g.valign) : b]
  })
  return { blocks: next, row: row - [...drop].filter((i) => i < row).length }
}

// ── 图连同它的图注 ──
const IMAGE = /^!\[[^\]]*\]\([^)\n]+\)$/
const SIZE = /\n[ \t]*<!--[ \t]*image:((?:[ \t]*(?:width[ \t]*=[ \t]*\d{1,3}%|align[ \t]*=[ \t]*(?:left|center|right)))+)[ \t]*-->[ \t]*$/i
export type ImageAlign = 'left' | 'center' | 'right'
export interface ImageLook { width: number | null; align: ImageAlign }
/** 单独一行注释是不是说图片怎么摆的 */
export const imageLookOf = (comment: string): ImageLook | null => {
  const body = SIZE.exec('\n' + comment.trim())?.[1]
  if (body === undefined) return null
  const width = /width[ \t]*=[ \t]*(\d{1,3})%/i.exec(body)?.[1]
  return { width: width ? Math.min(100, Math.max(5, Number(width))) : null, align: (/align[ \t]*=[ \t]*(\w+)/i.exec(body)?.[1].toLowerCase() as ImageAlign) ?? 'center' }
}
export const stripSize = (block: string): string => (block.includes('<!--') ? block.replace(SIZE, '') : block)
export const isImage = (block: string): boolean => IMAGE.test(stripSize(block.trim()))
export const imageWidth = (block: string): number | null => imageLook(block).width
export const imageLook = (block: string): ImageLook => (isImage(block) && imageLookOf(SIZE.exec(block.trim())?.[0] ?? '')) || { width: null, align: 'center' }
/** 换大小、位置，没提到的照旧；都是默认的就不留注释。不是单独一张图的返回 null。 */
export function setImageLook(block: string, look: Partial<ImageLook>): string | null {
  if (!isImage(block)) return null
  const { width, align } = { ...imageLook(block), ...look }
  const parts = [...(width === null ? [] : [`width=${Math.round(Math.min(100, Math.max(5, width)))}%`]), ...(align === 'center' ? [] : [`align=${align}`])]
  return stripSize(block.trim()) + (parts.length ? `\n<!-- image: ${parts.join(' ')} -->` : '')
}
/** width 是百分比；null 恢复原来的大小。不是单独一张图的返回 null。 */
export const setImageWidth = (block: string, width: number | null): string | null => setImageLook(block, { width })

const isTable = (b: string) => /^\s*(?:\||<table\b)/i.test(b)
const label = (b: string) => b.replace(/^[>*_#\s]+/, '')
let seen: { blocks: string[]; sides: ReturnType<typeof sidesOf> } | null = null
/** 每条题注、附注挂在图表的哪一边。会接连按段来问，稿子没变就用上一次的。 */
export function sidesIn(blocks: string[]): ReturnType<typeof sidesOf> {
  if (seen?.blocks.length === blocks.length && seen.blocks.every((b, i) => b === blocks[i])) return seen.sides
  const sides = sidesOf(blocks.map((b): Part => { const c = captionOf(b); return c ? { is: c.kind, text: b } : { is: markerOf(b) ?? (isImage(b) ? 'image' : isTable(b) ? 'table' : 'text') } }))
  seen = { blocks: [...blocks], sides }
  return sides
}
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
  if (!isImage(blocks[i]) && !isTable(blocks[i])) return out
  const sides = sidesIn(blocks)
  const along = (step: 1 | -1) => { const found: number[] = []; for (let k = i + step; get(k) !== undefined && sides[k] === (step < 0 ? 'above' : 'below') && captionOf(blocks[k])?.kind === 'caption'; k += step) found.push(k); return found }
  const above = along(-1)
  const own = above.length ? above : along(1)
  const other = blocks[above.length ? i + 1 : i - 1] ?? ''
  // 隔壁紧挨着另一张图，或者是一组没有自己题注的并排图：题注是共用的
  const row = !list && !above.length && markerOf(other) === 'close' ? groupAt(blocks, i - 1) : null
  const shared = isImage(blocks[i]) && (isImage(other) || (!!row && !row.columns.flat().some((k) => captionOf(blocks[k])?.kind === 'caption')))
  if (!shared) out.push(...own)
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
export function rowOf(blocks: string[], rows: number[], headings = false): string[] | null {
  const columns: number[][] = []
  for (const i of rows) if (!markerOf(blocks[i]) && !columns.some((c) => c.includes(i))) columns.push(wholeOf(blocks, i).filter((k) => !columns.some((c) => c.includes(k))))
  if (columns.length < 2 || columns.length > MAX_COLUMNS || (!headings && columns.flat().some((i) => isHeading(blocks[i])))) return null
  return changed(arrange(blocks, columns), blocks)
}
