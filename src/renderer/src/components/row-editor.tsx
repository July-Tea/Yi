import { useLayoutEffect } from 'react'
import { flash, jumpTo } from '@/lib/flash'
import { scrollToLocation } from '@/lib/location-scroll'
import { useLocationClick } from '@/hooks/use-location-click'
import { useReading } from '@/lib/reading'
import { memo, useCallback, useEffect, useImperativeHandle, useRef, useState } from 'react'
import type { EditorView } from '@codemirror/view'
import { footnotesLast } from '@shared/footnotes'
import { splitParagraphs } from '@shared/paragraphs'
import { joinBlocks, mergeUp, replaceSelection, settleRow, orderedRange, type Point, type Sel } from '@shared/rows'
import { hiddenRows, markerOf, tidyColumns } from '@shared/columns'
import { GroupIcon, GroupLine, useGroups, type InGroup } from '@/components/group-mark'
import { useRowSelection } from '@/components/row-selection'
import { caretRect, renderedCaretY, renderedOffset } from '@/lib/caret'
import { documentOwnsKeys, isSelectAll } from '@/lib/keys'
import { Markdown, readingLang } from '@/components/markdown'
import { sourceKind } from '@shared/source-kind'
import type { Caret, Place } from '@/lib/place'
import { cellAt, cellOffset, cellText, replaceCell, tableCells, type TableCell } from '@shared/table-cells'
import { cellIndex } from '@/lib/tables'
import { CellEditor, caretIn, type CellMove } from '@/components/cell-editor'
import { cn } from '@/lib/utils'
import { columnSelect, SplitHandle, useSplit } from '@/components/split'
import { useGradual } from '@/hooks/use-gradual'
import { useKept } from '@/hooks/use-kept'
import { useZoom, Zoomable, ZoomBadge } from '@/components/zoomable'

const Preview = memo(function Preview({ docId, text, cell }: { docId: string; text: string; cell?: { index: number; editor: React.ReactNode } }) {
  return <Markdown fragment docId={docId} cell={cell}>{text}</Markdown>
})

// 编辑器（CodeMirror 及语法库）很大：第一次点进某段时才加载
type CellComponent = typeof import('@/components/active-cell').ActiveCell
let loadedCell: CellComponent | null = null
const cellLoading: Promise<void> = import('@/components/active-cell').then((m) => { loadedCell = m.ActiveCell })
/** 不走 Suspense：没加载完时先显示同样排版的纯文本，加载完再同步换成编辑器，焦点和输入时序不受影响。 */
function useCell(): CellComponent | null {
  const [cell, setCell] = useState<CellComponent | null>(() => loadedCell)
  useEffect(() => { if (!cell) void cellLoading.then(() => setCell(() => loadedCell)) }, [cell])
  return cell
}

/** 段号 + 小圆点（正在编辑的段落亮起强调色）。 */
function Gutter({ index, active, group }: { index: number; active: boolean; group?: InGroup }) {
  return (
    <div className="relative flex w-12 shrink-0 flex-col items-center gap-2 pt-5 pl-2 select-none">
      <span className="text-muted-foreground/70 text-[11px] tabular-nums">{index}</span>
      <span className={cn('size-1.5 rounded-full transition-colors', active ? 'bg-signal' : 'bg-border')} />
      <GroupIcon at={group} />
      <GroupLine at={group} className="right-0" />
    </div>
  )
}

/** 段落边上的按键要跨段处理。 */
export interface Edges {
  nav(dir: -1 | 1): void
  merge(dir: -1 | 1): void
  extend(anchor: number, head: number, move: { key: string; alt: boolean; meta: boolean }): void
}

/** 鼠标点在纯文本上的位置 → 字符偏移，让切换到编辑器后光标落在点击处。 */
function caretFromPoint(target: HTMLElement, x: number, y: number): number {
  const doc = document as Document & {
    caretPositionFromPoint?: (x: number, y: number) => { offsetNode: Node; offset: number } | null
    caretRangeFromPoint?: (x: number, y: number) => Range | null
  }
  const hit = doc.caretPositionFromPoint?.(x, y)
  const node = hit?.offsetNode ?? doc.caretRangeFromPoint?.(x, y)?.startContainer
  const offset = hit?.offset ?? doc.caretRangeFromPoint?.(x, y)?.startOffset ?? 0
  return node && target.contains(node) ? offset : -1
}

/** cell：在表格里只编辑这一格（caret 按这一格的文字算）；没有就是整段源码。 */
type Cursor = { index: number; caret: number; cell?: number } | null
/** base 是点进这一格时的整段源码，打字期间表格按它渲染，不逐字重排。 */
type Active = { index: number; caret: number; cell?: { n: number; base: string; cells: TableCell[]; width?: number; columns?: Record<string, string> } }
/** layout：在预览里排版面留下的一步，预览里也能撤销 */
type Step = { blocks: string[]; active: Cursor; layout?: boolean }

/** 屏外段落还没有排版。只展开要测量的这一段，并且只滚动目标栏。 */
function alignAtY(column: HTMLElement, row: HTMLElement, y: number, anchorY: () => number, frame: { current: number }) {
  const visibility = row.style.contentVisibility
  let attempts = 0
  const align = () => {
    if (!column.contains(row)) return
    row.style.contentVisibility = 'visible'
    const delta = anchorY() - y
    if (Math.abs(delta) > 1) column.scrollBy({ top: delta, behavior: 'instant' })
    row.style.contentVisibility = visibility
    // 跳转会让相邻的屏外段落开始排版，可能再次改变目标的高度。
    if (++attempts < 5) frame.current = requestAnimationFrame(align)
  }
  align()
}
/** 从别的视图带着光标过来：落在同一个字上；阅读版式里落在表格就回到那一格。 */
function placed(blocks: string[], place: Place | null | undefined, inline: boolean | undefined): Active | null {
  const block = place?.cursor ? blocks[place.row] : undefined
  if (!place || block === undefined || markerOf(block)) return null
  const off = Math.min(place.off ?? 0, block.length)
  const cells = inline ? tableCells(block) : null
  if (!cells) return { index: place.row, caret: off }
  const { n, caret } = cellAt(block, cells, off)
  return { index: place.row, caret, cell: { n, base: block, cells } }
}

/** 整篇文档的撤销历史（跨段落）；text 是历史对应的最新内容，对不上说明被别处改过。 */
export type History = { undo: Step[]; redo: Step[]; text: string | null; typing: { row: number; at: number } | null }
export const newHistory = (): History => ({ undo: [], redo: [], text: null, typing: null })

/** 右键菜单对段落的操作；段号按 blocks 算。 */
export interface RowActions {
  blocks: string[]
  /** 光标在哪一段的哪个字，以及它现在在屏幕上的高度 */
  caret(): (Caret & { off: number; y: number | null }) | null
  /** 切换视图时点的是页签，焦点会被它拿走：还给光标所在处 */
  focus(): void
  editing: number | null
  canMerge(i: number): boolean
  edit(i: number): void
  /** side：0 在上方，1 在下方 */
  insert(i: number, side: 0 | 1): void
  merge(i: number): void
  remove(i: number): void
  /** 换掉整篇的各段（排版面：只动标记和先后） */
  relayout(next: string[]): void
  /** 整段换成别的内容（合并、拆分单元格） */
  replace(i: number, text: string): void
}

/** inline：单栏阅读版式（原文页用），渲染结果即正文，点哪段哪段变成源码。 */
export function RowEditor({ place, docId, text, onChange, linked, history, inline, reveal, onLocation, destination, actions, open, onOpened }: { place?: Place | null; actions?: React.RefObject<RowActions | null>; open?: string | null; onOpened?(): void; docId: string; text: string; onChange(v: string): void; linked: boolean; history: History; inline?: boolean; reveal?: { row: number } | null; onLocation?(row: number, fraction: number, y: number): void; destination?: { row: number; screenY: number } | null }) {
  const { clickLocation } = useReading()
  const locationClick = useLocationClick()
  const [blocks, setBlocks] = useState<string[]>(() => splitParagraphs(text))
  const [active, setActive] = useState<Active | null>(() => placed(blocks, place, inline))
  // 渲染出来的格子和源码对不上时，改为编辑整段源码
  useLayoutEffect(() => {
    if (active?.cell && cellCount(active.index) !== active.cell.cells.length) setActive({ index: active.index, caret: cellOffset(blocks[active.index], active.cell.cells[active.cell.n], active.caret) })
  }, [])
  const cursor: Cursor = active && { index: active.index, caret: active.caret, cell: active.cell?.n }
  const emitted = useRef(text)
  const wrap = useRef<HTMLDivElement>(null)
  const [wrapEl, setWrapEl] = useState<HTMLDivElement | null>(null) // 空文档开始写之后会换一个容器
  const attach = useCallback((el: HTMLDivElement | null) => { wrap.current = el; setWrapEl(el) }, [])
  const view = useRef<EditorView | null>(null)
  const sourceCol = useRef<HTMLDivElement>(null)
  const previewCol = useRef<HTMLDivElement>(null)
  const jumpFrame = useRef(0)
  const [generation, setGeneration] = useState(0) // 撤销/重做后重建编辑器
  const zoom = useZoom()
  const Cell = useCell()
  const layout = useGroups(blocks)
  const near = useGradual(blocks.length, place?.row ?? 0, !!(reveal || destination || open))

  useEffect(() => {
    if (history.text !== null && history.text !== text) Object.assign(history, newHistory())
    history.text = text
  }, [history, text])

  // 外部换了内容（切换文件）：重新分段；自己编辑产生的变化不回灌
  useEffect(() => {
    if (text === emitted.current) return
    emitted.current = text
    setBlocks(splitParagraphs(text))
    setActive(null)
    selection.clear()
  }, [text])
  const aligned = linked
  const split = useSplit()
  useEffect(() => () => cancelAnimationFrame(jumpFrame.current), [aligned, docId, clickLocation])

  const emit = useCallback((next: string[]) => {
    const full = joinBlocks(next)
    emitted.current = full
    history.text = full
    onChange(full)
  }, [onChange, history])

  /** 修改前记一步；同一段里连续输入（间隔 600ms 内）合并为一步。 */
  const record = (before: Cursor, typingRow?: number) => {
    const now = Date.now()
    const merge = typingRow !== undefined && history.typing?.row === typingRow && now - history.typing.at < 600
    if (!merge) history.undo.push({ blocks, active: before })
    if (history.undo.length > 500) history.undo.shift()
    history.redo = []
    history.typing = typingRow === undefined ? null : { row: typingRow, at: now }
  }

  const travel = (back: boolean) => {
    const step = (back ? history.undo : history.redo).pop()
    if (!step) return
    ;(back ? history.redo : history.undo).push({ blocks, active: cursor })
    history.typing = null
    window.getSelection()?.removeAllRanges()
    selection.clear()
    setBlocks(step.blocks)
    const at = step.active && step.active.index < step.blocks.length ? step.active : null
    const base = at ? step.blocks[at.index] : ''
    const cells = at?.cell === undefined ? null : tableCells(base)
    setActive(!at ? null : at.cell === undefined ? { index: at.index, caret: at.caret } : cells?.[at.cell] ? { index: at.index, caret: at.caret, cell: { n: at.cell, base, cells } } : null)
    setGeneration((g) => g + 1)
    emit(step.blocks)
  }

  const edit = (i: number, value: string, caretBefore: number) => {
    record({ index: i, caret: caretBefore, cell: active?.cell?.n }, i)
    const next = blocks.slice()
    next[i] = value
    setBlocks(next)
    emit(next)
  }

  const shownOrder = (list: string[]) => {
    const all = list.map((_, i) => i)
    const hidden = list === blocks ? layout.hidden : hiddenRows(list)
    const shown = hidden.size ? all.filter((i) => !hidden.has(i)) : all
    return inline ? footnotesLast(shown, (i) => list[i]) : shown
  }
  const order = shownOrder(blocks)

  /** 结束段内编辑并整理（空段删除，段内空行拆段）。 */
  const finishEditing = () => {
    if (!active) return { blocks, order, map: (p: Point) => p }
    const r = settleRow(blocks, active.index)
    // 清空的一段离开时会被删掉：它要是一栏里仅有的，那一栏也收掉
    const tidy = r.blocks.length < blocks.length ? tidyColumns(r.blocks) : r
    if (tidy.blocks !== blocks) { setBlocks(tidy.blocks); emit(tidy.blocks) }
    setActive(null)
    return { blocks: tidy.blocks, order: shownOrder(tidy.blocks), map: (p: Point) => { const q = r.map(p); return tidy === r ? q : { ...q, row: Math.min(tidyColumns(r.blocks, q.row).row, tidy.blocks.length - 1) } } }
  }

  const jumpPreview = (row: number, source: string, caret: number, y?: number) => {
    cancelAnimationFrame(jumpFrame.current)
    jumpFrame.current = requestAnimationFrame(() => {
      const column = previewCol.current
      const target = column?.querySelector<HTMLElement>(`[data-row="${row}"]`)
      if (!column || !target) return
      if (y === undefined) {
        target.scrollIntoView({ block: 'start', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth' })
      } else {
        const content = target.querySelector<HTMLElement>('.reading') ?? target
        alignAtY(column, target, y, () => renderedCaretY(content, source, caret), jumpFrame)
      }
    })
  }

  const activate = (j: number, caret: number, origin?: { side: 'source' | 'preview'; y: number }) => {
    if (active?.index === j && !active.cell) return
    selection.clear()
    let target: Point = { row: j, off: caret }
    let next = blocks
    if (active) {
      const done = finishEditing()
      next = done.blocks
      target = done.map({ row: j, off: Math.max(0, caret) })
    }
    setActive({ index: target.row, caret: caret < 0 ? caret : target.off })
    if (clickLocation && !aligned && !inline && origin?.side !== 'preview') jumpPreview(target.row, next[target.row], target.off, origin?.y)
  }

  const cellBlock = (i: number) => wrap.current?.querySelector<HTMLElement>(`[data-block="${i}"] .reading`)
  // 合并掉的格子不显示，多层表头里跨列的那格不对应源码：按源码里的次序排
  const cellEls = (i: number) => [...(cellBlock(i)?.querySelectorAll<HTMLTableCellElement>('[data-cell]') ?? [])].sort((a, b) => Number(a.dataset.cell) - Number(b.dataset.cell))
  const cellCount = (i: number) => { const el = cellEls(i)[0]; return el ? cellIndex(cellBlock(i)!, el)!.count : 0 }
  /** 只在表格里编辑一格。渲染出来的格子和源码对不上（表中表之类）时返回 false，调用方改为编辑整段源码。 */
  const openCell = (i: number, td: HTMLTableCellElement, at: 'start' | 'end' | { x: number; y: number }): boolean => {
    const cells = tableCells(blocks[i])
    const block = cellBlock(i)
    const found = block?.contains(td) ? cellIndex(block, td) : null
    if (!found || cells?.length !== found.count) return false
    const n = found.n
    if (active?.cell && active.index === i && active.cell.n === n) return true
    const style = getComputedStyle(td)
    const width = Math.ceil(td.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight))
    // 换成输入框后各列会重新分配宽度：记下每一格现在多宽，编辑期间照样撑着
    const columns = Object.fromEntries(cellEls(i).filter((c) => c.colSpan === 1).map((c) => [c.dataset.cell!, getComputedStyle(c).width]))
    const text = cellText(blocks[i], cells[n])
    const caret = at === 'start' ? 0 : at === 'end' ? -1 : renderedOffset(td, text, at.x, at.y)
    selection.clear()
    let index = i
    if (active && active.index !== i) index = finishEditing().map({ row: i, off: 0 }).row
    history.typing = null
    setActive({ index, caret, cell: { n, base: blocks[i], cells, width, columns } })
    return true
  }
  const moveCell = (move: CellMove, from: HTMLElement) => {
    const td = from.closest<HTMLTableCellElement>('td, th')
    const table = td?.closest('table')
    if (!active || !td || !table) return
    if (move === 'next' || move === 'prev') {
      const els = cellEls(active.index)
      const to = els[els.indexOf(td) + (move === 'next' ? 1 : -1)]
      if (to) openCell(active.index, to, move === 'next' ? 'start' : 'end')
      return
    }
    // 上下：找隔壁行里横向正对着的那一格（合并过的格子也按位置算）
    const box = td.getBoundingClientRect()
    const x = box.left + Math.min(box.width / 2, 24)
    const row = (td.parentElement as HTMLTableRowElement).rowIndex
    const to = table.rows[move === 'up' ? row - 1 : row + td.rowSpan]
    const cell = to && ([...to.cells].filter((c) => c.dataset.cell !== undefined).find((c) => { const r = c.getBoundingClientRect(); return x >= r.left && x < r.right }) ?? to.cells[0])
    if (cell) openCell(active.index, cell, 'end')
    else edges.nav(move === 'up' ? -1 : 1)
  }

  const jumpSource = (i: number, e: React.MouseEvent<HTMLDivElement>) => {
    if (!clickLocation) {
      if (!selection.justDragged() && window.getSelection()?.isCollapsed !== false) activate(i, -1)
      return
    }
    if (selection.justDragged() || e.shiftKey || (e.target as Element).closest('a, button, input') || window.getSelection()?.isCollapsed === false) return
    cancelAnimationFrame(jumpFrame.current)
    const column = sourceCol.current
    const target = column?.querySelector<HTMLElement>(`[data-src="${i}"]`)
    if (!column || !target) return
    const content = e.currentTarget.querySelector<HTMLElement>('.reading') ?? e.currentTarget
    const caret = renderedOffset(content, blocks[i], e.clientX, e.clientY)
    const pre = target.querySelector<HTMLElement>('pre[data-pre]')
    const editor = view.current
    if (active?.index === i && editor && target.contains(editor.dom)) {
      editor.dispatch({ selection: { anchor: caret } })
      editor.focus()
    } else if (active?.index !== i) {
      activate(i, caret, { side: 'preview', y: e.clientY })
    } else {
      setActive({ index: i, caret })
    }
    alignAtY(column, target, e.clientY, () => {
      const current = view.current
      const plain = pre?.isConnected ? pre : target.querySelector<HTMLElement>('pre[data-pre]')
      const rect = plain ? caretRect(plain, caret) : current && target.contains(current.dom) ? current.coordsAtPos(caret) : null
      return rect ? (rect.top + rect.bottom) / 2 : target.getBoundingClientRect().top + 16
    }, jumpFrame)
  }
  const scrollToRow = (j: number) => requestAnimationFrame(() => wrap.current?.querySelector(`[data-src="${j}"]`)?.scrollIntoView({ block: 'nearest' }))

  /** 结构性改动（跨段删改、合并）之后：记历史、写回、光标落在指定处。 */
  const restructure = (list: string[], at: Point, before: Cursor) => {
    const tidy = list === blocks ? { blocks: list, row: at.row } : tidyColumns(list, at.row)
    const next = tidy.blocks
    const caret = { ...at, row: tidy.row }
    if (next !== blocks) {
      record(before)
      setBlocks(next)
      emit(next)
    }
    setActive({ index: caret.row, caret: caret.off })
    setGeneration((g) => g + 1)
    scrollToRow(caret.row)
  }

  const selection = useRowSelection({
    wrap, blocks, order,
    editing: () => {
      if (!active) return null
      if (active.cell) return { row: active.index, off: active.cell.cells[active.cell.n].from }
      const at = view.current?.state.selection.main.anchor ?? blocks[active.index].length
      return { row: active.index, off: at }
    },
    finishEditing,
    edit: (at) => { activate(at.row, at.off); scrollToRow(at.row) },
    replace: (sel: Sel, insert) => {
      const from = sel.anchor.row
      const r = replaceSelection(blocks, order, sel, insert)
      restructure(r.blocks, r.caret, { index: from, caret: sel.anchor.off })
    }
  })

  const edges: Edges = {
    nav(dir) {
      if (!active) return
      const j = order[order.indexOf(active.index) + dir]
      if (j === undefined) return
      const els = inline ? cellEls(j) : []
      if (!(els.length && openCell(j, dir === 1 ? els[0] : els[els.length - 1], dir === 1 ? 'start' : 'end'))) activate(j, dir === 1 ? 0 : -1)
      scrollToRow(j)
    },
    merge(dir) {
      if (!active) return
      const row = dir < 0 ? active.index : order[order.indexOf(active.index) + 1]
      if (row === undefined) return
      const r = mergeUp(blocks, order, row)
      if (r) restructure(r.blocks, r.caret, { index: active.index, caret: dir < 0 ? 0 : blocks[active.index].length })
    },
    extend(anchor, head, move) {
      if (active) selection.extendFromEditor({ row: active.index, off: anchor }, { row: active.index, off: head }, move)
    }
  }

  /** 先结束段内编辑再动整段；整理时段号可能变，一并换算。正在编辑的空段整理后就没了，row 为 null。 */
  const settled = (i: number) => {
    const gone = active?.index === i && !blocks[i].trim()
    const done = finishEditing()
    return { blocks: done.blocks, order: done.order, row: gone ? null : done.map({ row: i, off: 0 }).row }
  }
  const merged = (list: string[], shown: number[], i: number) => {
    const r = list[i]?.trim() ? mergeUp(list, shown, i) : null
    return r && r.blocks !== list ? r : null
  }
  useImperativeHandle(actions, () => ({
    blocks,
    caret() {
      if (!active) return null
      const { index, cell } = active
      const map = settleRow(blocks, index).map
      const el = cell && wrap.current?.querySelector<HTMLElement>('.yi-cell')
      if (cell) {
        const now = tableCells(blocks[index])?.[cell.n]
        if (!now) return null
        const box = el?.getBoundingClientRect()
        const native = window.getSelection()
        const line = el && native?.rangeCount && el.contains(native.focusNode) ? native.getRangeAt(0).getClientRects()[0] : undefined
        return { row: index, off: cellOffset(blocks[index], now, el ? caretIn(el) : active.caret), y: line ? line.top + line.height / 2 : box ? box.top + Math.min(box.height / 2, 14) : null }
      }
      const off = view.current?.dom.isConnected ? view.current.state.selection.main.head : Math.min(Math.max(0, active.caret), blocks[index].length)
      const at = view.current?.dom.isConnected ? view.current.coordsAtPos(off) : null
      const pre = at ? null : wrap.current?.querySelector<HTMLElement>(`pre[data-pre="${index}"]`)
      const rect = at ?? (pre ? caretRect(pre, off) : null)
      const to = map({ row: index, off })
      return { ...to, y: rect && (rect.top + rect.bottom) / 2 }
    },
    focus() {
      const el = wrap.current?.querySelector<HTMLElement>('.yi-cell')
      if (el) { if (document.activeElement !== el) el.focus({ preventScroll: true }) }
      else if (view.current?.dom.isConnected && !view.current.hasFocus) view.current.focus()
    },
    editing: active && !active.cell ? active.index : null,
    canMerge: (i) => !!merged(blocks, order, i),
    edit(i) { activate(i, -1); scrollToRow(i) },
    insert(i, side) {
      const now = settled(i)
      const at = Math.min((now.row ?? i) + (now.row === null ? 0 : side), now.blocks.length)
      restructure([...now.blocks.slice(0, at), '', ...now.blocks.slice(at)], { row: at, off: 0 }, { index: i, caret: 0 })
    },
    merge(i) {
      const now = settled(i)
      const r = now.row === null ? null : merged(now.blocks, now.order, now.row)
      if (r) restructure(r.blocks, r.caret, { index: i, caret: 0 })
    },
    replace(i, text) {
      const now = settled(i)
      if (now.row === null) return
      record(null)
      const next = now.blocks.map((b, j) => (j === now.row ? text : b))
      setBlocks(next)
      emit(next)
    },
    relayout(next) {
      if (active) return
      selection.clear()
      record(null)
      setBlocks(next)
      emit(next)
    },
    remove(i) {
      selection.clear()
      const now = settled(i)
      if (now.row === null) return
      record(null)
      const next = tidyColumns(now.blocks.filter((_, j) => j !== now.row)).blocks
      setBlocks(next)
      emit(next)
    }
  }))
  // 从翻译页过来改某段原文
  useEffect(() => {
    if (!open) return
    const i = blocks.indexOf(open)
    if (i >= 0) { activate(i, -1); scrollToRow(i) }
    onOpened?.()
  }, [open])

  /** 结束编辑，回到渲染结果。 */
  const close = () => void finishEditing()
  const cellEditor = () => {
    const at = active?.cell
    if (!at) return undefined
    return {
      index: at.n,
      editor: <CellEditor
        key={`${generation}:${at.n}`} text={cellText(at.base, at.cells[at.n])} caret={active.caret} width={at.width} columns={at.columns}
        onChange={(v, before) => edit(active.index, replaceCell(at.base, at.cells[at.n], v), before)} onMove={moveCell}
      />
    }
  }
  const global = useRef({ active, travel, close, selectAll: selection.selectAll })
  global.current = { active, travel, close, selectAll: selection.selectAll }
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const mod = e.metaKey || e.ctrlKey
      if ((!mod && e.key !== 'Escape') || !documentOwnsKeys()) return // 普通打字不必往下查
      const c = global.current
      const cell = document.activeElement?.closest('.yi-cell')
      const inEditor = !!cell || !!document.activeElement?.closest('.yi-row-cm')
      if (mod && e.key.toLowerCase() === 'z') {
        // ⌘Z / ⇧⌘Z：整篇撤销与重做
        e.preventDefault()
        c.travel(!e.shiftKey)
      } else if (isSelectAll(e)) {
        // ⌘A：正在编辑时先选本段（交给编辑器），本段已经全选了再按一次选全文
        if (cell?.textContent && window.getSelection()?.toString().trim() !== cell.textContent.trim()) return
        const state = inEditor && !cell ? view.current?.state : undefined
        if (state && !(state.selection.main.from === 0 && state.selection.main.to === state.doc.length)) return
        e.preventDefault()
        e.stopPropagation()
        c.selectAll()
      } else if (e.key === 'Escape' && inline && c.active && inEditor) c.close()
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [inline])

  // 查找跳到某段：结束编辑，让要标出匹配的那段是纯文本
  useEffect(() => { if (reveal) { selection.clear(); close() } }, [reveal])
  useLayoutEffect(() => {
    const col = wrap.current
    if (destination && col && !inline) {
      // 左右两栏各自滚到这一段；逐段对齐时一行就是一个整体
      for (const el of col.querySelectorAll<HTMLElement>(`[data-row="${destination.row}"]${aligned ? '' : `, [data-src="${destination.row}"]`}`)) jumpTo(el)
      return
    }
    const target = destination && col?.querySelector<HTMLElement>('[data-block="' + destination.row + '"]')
    if (!destination || !col || !target) return
    return scrollToLocation(col, () => {
      const box = target.getBoundingClientRect()
      const viewport = col.getBoundingClientRect()
      const y = Math.max(viewport.top + 16, Math.min(viewport.bottom - 24, destination.screenY))
      return { top: col.scrollTop + box.top + Math.min(box.height / 2, 28) - y }
    }, () => flash(target))
  }, [destination])
  const start = () => {
    setBlocks([''])
    history.typing = null
    setActive({ index: 0, caret: 0 })
  }

  const source = (text: string, i: number) =>
    active?.index === i ? (
      Cell ? (
        <Cell key={generation} value={text} caret={active.caret} viewRef={view} onChange={(v, before) => edit(i, v, before)} edges={edges} />
      ) : (
        <pre data-pre={i} className="yi-row-src">{text}</pre>
      )
    ) : (
      <pre
        data-pre={i}
        className="yi-row-src cursor-text"
        onClick={(e) => clicks.current.plain(i, e)}
      >{text}</pre>
    )

  // 点在某一段上。段落元素没变就沿用，手里的回调不能是旧的，所以都从这里转一道
  const clicks = useRef<{ inline(i: number, e: React.MouseEvent<HTMLDivElement>): void; plain(i: number, e: React.MouseEvent<HTMLPreElement>): void; source(i: number, e: React.MouseEvent): void; preview(i: number, e: React.MouseEvent<HTMLDivElement>): void; right(i: number): void }>(null!)
  clicks.current = {
    inline(i, e) {
      if (selection.justDragged() || (e.target as HTMLElement).closest('a,button,input') || window.getSelection()?.isCollapsed === false) return
      const { clientX, clientY, currentTarget } = e
      const hit = e.target as HTMLElement
      if (hit.closest('.yi-cell')) return
      const td = hit.closest<HTMLTableCellElement>('.reading :is(td, th)')
      // 已经在这张表里编辑：换一格不必等着分辨双击
      if (td && active?.cell && active.index === i && openCell(i, td, { x: clientX, y: clientY })) return
      // 点在表格的缝隙、旁边的空白上：不展开源码
      const gap = !td && !!currentTarget.querySelector('.reading > .yi-table') && (!!hit.closest('table') || !hit.closest('.reading > *'))
      const reading = currentTarget.querySelector<HTMLElement>('.reading')
      const editor = view.current
      const caret = reading ? renderedOffset(reading, blocks[i], clientX, clientY)
        : editor && currentTarget.contains(editor.dom) ? editor.posAtCoords({ x: clientX, y: clientY }) ?? 0 : 0
      const enter = () => {
        if (gap || (td && openCell(i, td, { x: clientX, y: clientY }))) return
        if (active?.index !== i) activate(i, onLocation ? caret : -1)
      }
      if (!onLocation) { enter(); return }
      locationClick.schedule(e, () => {
        onLocation(i, caret / Math.max(1, blocks[i].length), clientY)
        enter()
      })
    },
    plain(i, e) { if (!selection.justDragged()) activate(i, caretFromPoint(e.currentTarget, e.clientX, e.clientY), { side: 'source', y: e.clientY }) },
    source(i, e) {
      const editor = view.current
      if (!clickLocation || active?.index !== i || !editor?.contentDOM.contains(e.target as Node) || selection.justDragged() || e.shiftKey || e.detail > 1 || !editor.state.selection.main.empty) return
      const caret = editor.posAtCoords({ x: e.clientX, y: e.clientY })
      if (caret !== null) jumpPreview(i, blocks[i], caret, e.clientY)
    },
    preview: jumpSource,
    right(i) { if (!selection.justDragged() && window.getSelection()?.isCollapsed !== false) activate(i, -1) }
  }
  // 长文档有上千段，打一个字只有一段在变：别的段沿用上次的元素，React 直接跳过
  const keep = useKept()

  if (!blocks.length)
    return (
      <div ref={attach} className="flex h-full items-center justify-center">
        <button className="text-muted-foreground hover:text-foreground text-sm underline underline-offset-4" onClick={start}>文档是空的，点这里开始写</button>
      </div>
    )

  const lazy = '[content-visibility:auto] [contain-intrinsic-size:auto_6rem]'
  const rowCls = 'border-b border-dashed last:border-0 ' + lazy // 对齐模式：每段以虚线分隔；独立滚动时没有对齐关系，不画横线
  // 阅读版式里被选中的段落显示源码
  const covered = new Set(selection.sel ? orderedRange(order, selection.sel).rows : [])
  if (inline)
    return (
      <div className="h-full">
        {/* 代理框是 fixed 定位，放在缩放层外面 */}
        {selection.element}
        <ZoomBadge zoom={zoom} />
        <Zoomable expandable onPointerDownCapture={locationClick.onPointerDownCapture} onDoubleClickCapture={locationClick.onDoubleClickCapture} ref={attach} zoom={zoom} data-place="src" className="yi-inline h-full" onClick={(e) => { if ((e.target === e.currentTarget || (e.target as Element).hasAttribute('data-stage')) && !selection.justDragged()) close() }}>
        <div className="reading-column px-6 py-6">
          {order.map((i) => keep(i, [docId, blocks[i], active?.index === i ? {} : null, reveal?.row === i || covered.has(i), near(i), layout.groups.get(i)], () => (
            <div
              key={i}
              data-src={i}
              data-block={i}
              className={cn('relative cursor-text rounded-md px-2 py-2', lazy, active?.index === i && '[content-visibility:visible]')}
              onClick={(e) => clicks.current.inline(i, e)}
            >
              <GroupLine at={layout.groups.get(i)} className="left-0" />
              {(active?.index === i && !active.cell) || reveal?.row === i || covered.has(i) ? <div className="yi-source" data-kind={sourceKind(blocks[i])} lang={readingLang(blocks[i])}>{source(blocks[i], i)}</div> : (near(i) || active?.index === i) && <Preview docId={docId} text={active?.index === i && active.cell ? active.cell.base : blocks[i]} cell={active?.index === i ? cellEditor() : undefined} />}
            </div>
          )))}
          <div className="h-24" />
        </div>
        </Zoomable>
      </div>
    )

  return (
    <div ref={attach} className="@container relative h-full" {...columnSelect}>
      {selection.element}
      {zoom.zoom === 1 && <SplitHandle split={split} />}
      <ZoomBadge zoom={zoom} />
      {aligned ? (
        <Zoomable zoom={zoom} data-place="src" className="h-full">
          {order.map((i) => [blocks[i], i] as const).map(([b, i]) => keep(i * 2, [docId, b, active?.index === i ? {} : null, near(i), layout.number(i), layout.groups.get(i), split.ratio], () => (
            <section key={i} data-row={i} style={split.rows} className={cn(rowCls, 'grid')}>
              <Gutter index={layout.number(i)} active={active?.index === i} group={layout.groups.get(i)} />
              <div data-src={i} data-col="a" className="min-w-0 px-6 py-4 @max-2xl:px-3">{source(b, i)}</div>
              <div data-col="b" className="min-w-0 cursor-text border-l px-6 py-4 @max-2xl:px-3" onClick={() => clicks.current.right(i)}>
                {near(i) && <Preview docId={docId} text={b} />}
              </div>
            </section>
          )))}
          <div className="h-24" />
        </Zoomable>
      ) : (
        <div className="grid h-full" style={split.columns}>
          <div ref={sourceCol} data-place="src" data-col="a" className="min-h-0 overflow-auto">
            {order.map((i) => [blocks[i], i] as const).map(([b, i]) => keep(i * 2, [docId, b, active?.index === i ? {} : null, layout.number(i), layout.groups.get(i), 'a'], () => (
              <div key={i} data-src={i} className={cn('flex pr-6', lazy)}>
                <Gutter index={layout.number(i)} active={active?.index === i} group={layout.groups.get(i)} />
                <div className="min-w-0 flex-1 py-4" onClick={(e) => clicks.current.source(i, e)}>{source(b, i)}</div>
              </div>
            )))}
            <div className="h-24" />
          </div>
          <Zoomable ref={previewCol} zoom={zoom} expandable data-place="row" data-col="b" className="min-h-0 border-l">
            {order.map((i) => [blocks[i], i] as const).map(([b, i]) => keep(i * 2 + 1, [docId, b, near(i), 'b'], () => (
              <div key={i} data-row={i} className={cn('cursor-text px-6 py-4', lazy)} onClick={(e) => clicks.current.preview(i, e)}>
                {near(i) && <Preview docId={docId} text={b} />}
              </div>
            )))}
            <div className="h-24" />
          </Zoomable>
        </div>
      )}
    </div>
  )
}
