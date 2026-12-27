/**
 * 笔记里渲染好的一块：表格、公式、图片。表格点哪格改哪格，图片拖边改大小，公式点一下回到源码。
 * 每次只把变了的那几个字写回笔记，这一块以外的源码不动。
 */
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { isolateHistory, redo, undo } from '@codemirror/commands'
import type { EditorView } from '@codemirror/view'
import { imageLook, isImage, setImageWidth } from '@shared/columns'
import { cellText, replaceCell, tableCells, type TableCell } from '@shared/table-cells'
import { insertRow, pipeGrid, setLooks } from '@shared/table-layout'
import { CiteHome } from '@/lib/cite-home'
import { Markdown } from '@/components/markdown'
import { CellEditor, type CellMove } from '@/components/cell-editor'
import { renderedOffset } from '@/lib/caret'
import { changed } from '@/lib/changed'
import { isSecondary, isSelectAll } from '@/lib/keys'
import { rememberScroll, shrinkIn } from '@/lib/shrink'
import { cellIndex } from '@/lib/tables'

export interface NoteHost {
  docId: string
  onLink(href: string, text: string): void
  /** 点图片放大看 */
  onView(src: string): void
}
interface Held { root: Root; size: ResizeObserver; view: EditorView; host: NoteHost; text: string; open?: (cell: number) => void }
const roots = new WeakMap<HTMLElement, Held>()

export interface BlockApi {
  text: string
  /** 这一块换成新内容；笔记已经变了、对不上时不动 */
  replace(next: string, typing?: boolean): boolean
  remove(): void
  /** 回到源码；并排里点的是哪一段，光标就到哪一段 */
  source(piece?: Element | null): void
  /** 光标离开这一块：1 往下，-1 往上 */
  leave(dir: 1 | -1): void
  history(again: boolean): void
}
function apiOf(dom: HTMLElement, held: Held): BlockApi {
  const { view } = held
  const range = () => {
    if (!view.dom.isConnected || !dom.isConnected) return null
    const from = view.posAtDOM(dom)
    const to = from + held.text.length
    return view.state.sliceDoc(from, to) === held.text ? { from, to } : null
  }
  const put = (at: number) => { view.dispatch({ selection: { anchor: at }, scrollIntoView: true }); view.focus() }
  return {
    text: held.text,
    replace(next, typing) {
      const at = range()
      if (!at) return false
      const c = changed(held.text, next)
      if (c.from !== c.to || c.insert) view.dispatch({ changes: { from: at.from + c.from, to: at.from + c.to, insert: c.insert }, userEvent: typing ? 'input.type' : 'input', /* 加行、改版式自己算一步，不和前后打的字一起撤 */ annotations: typing ? [] : isolateHistory.of('full') })
      return true
    },
    remove() {
      const at = range()
      if (!at) return
      // 连同后面的空行一起去掉，前后两段照旧隔一行
      const gap = /^\n*/.exec(view.state.sliceDoc(at.to))![0].length
      view.dispatch({ changes: { from: at.from, to: at.to + gap }, userEvent: 'delete' })
    },
    source(piece) {
      const at = range()
      const n = Number(piece?.getAttribute('data-line'))
      if (at && n > 1) return put(at.from + held.text.split('\n').slice(0, n - 1).join('\n').length + 1)
      // 公式从 $$ 后面开始改
      if (at) put(at.from + (/^\s*\$\$\n?/.exec(held.text)?.[0].length ?? 0))
    },
    leave(dir) {
      const at = range()
      if (!at) return
      const { doc } = view.state
      const rest = dir > 0 ? doc.sliceString(at.to) : doc.sliceString(0, at.from)
      if (rest.trim()) return put(dir > 0 ? at.to + rest.search(/\S/) : rest.trimEnd().length)
      // 前后没有别的文字了：留出一行好接着写
      if (dir > 0) { const need = Math.max(0, 2 - rest.length); if (need) view.dispatch({ changes: { from: doc.length, insert: '\n'.repeat(need) } }); put(at.to + 2) }
      else { if (at.from < 2) view.dispatch({ changes: { from: 0, insert: '\n'.repeat(2 - at.from) } }); put(0) }
    },
    history(again) { (again ? redo : undo)(view) }
  }
}
/** 指针下的那一块，给右键菜单用。 */
export function blockAt(el: Element): { dom: HTMLElement; api: BlockApi } | null {
  const dom = el.closest<HTMLElement>('.yi-note-block')
  const held = dom && roots.get(dom)
  return held ? { dom, api: apiOf(dom, held) } : null
}
/** 点开从 pos 开始的那张表的第一格；刚插进来的要等它排出来。 */
export function openFirstCell(view: EditorView, pos: number, tries = 20) {
  for (const dom of view.contentDOM.querySelectorAll<HTMLElement>('.yi-note-block')) {
    const held = roots.get(dom)
    if (held?.open && view.posAtDOM(dom) === pos) return held.open(0)
  }
  if (tries) requestAnimationFrame(() => openFirstCell(view, pos, tries - 1))
}

function render(dom: HTMLElement, held: Held, live: boolean) {
  held.root.render(<CiteHome.Provider value={held.host.docId}>{live ? <NoteBlock text={held.text} dom={dom} held={held} /> : <Markdown docId={held.host.docId} fragment className="yi-note">{held.text}</Markdown>}</CiteHome.Provider>)
}
/** live：能就地改；不然只是显示（AI 正在写的、改公式时底下的样子） */
export function mountBlock(view: EditorView, host: NoteHost, text: string, className: string, live = false) {
  const dom = document.createElement('div')
  dom.className = className
  // 渲染完才有高度：告诉编辑器重新量
  const size = new ResizeObserver(() => { shrinkIn(dom); view.requestMeasure() })
  size.observe(dom)
  rememberScroll(dom)
  const held: Held = { root: createRoot(dom), size, view, host, text }
  roots.set(dom, held)
  render(dom, held, live)
  return dom
}
export function updateBlock(dom: HTMLElement, text: string, live = false): boolean {
  const held = roots.get(dom)
  if (!held) return false
  held.text = text
  render(dom, held, live)
  return true
}
export function unmountBlock(dom: HTMLElement) {
  const held = roots.get(dom)
  held?.size.disconnect()
  if (held) queueMicrotask(() => held.root.unmount())
}

const LEAST = 0.1
interface Editing { n: number; base: string; cells: TableCell[]; caret: number; key: number; width?: number; columns?: Record<string, string> }
/** 表格里两列之间的那条线：c 是左边那一列 */
type Rule = { c: number; x: number; top: number; height: number }
type Edge = { left: number; right: number; y: number; height: number }

function NoteBlock({ text, dom, held }: { text: string; dom: HTMLElement; held: Held }) {
  const { host } = held
  const wrap = useRef<HTMLDivElement>(null)
  const [cell, setCell] = useState<Editing | null>(null)
  const [edge, setEdge] = useState<Edge | null>(null)
  /** 最近一次自己写回去的；和收到的不一样，就是别处改的（撤销、AI） */
  const sent = useRef(text)
  /** 加了一行之后要接着点开的那格 */
  const want = useRef<number | null>(null)
  const dragging = useRef(false)
  const [rule, setRule] = useState<Rule | null>(null)
  const api = () => apiOf(dom, held)
  const els = () => [...(wrap.current?.querySelectorAll<HTMLTableCellElement>('[data-cell]') ?? [])].sort((a, b) => Number(a.dataset.cell) - Number(b.dataset.cell))

  const open = (td: HTMLTableCellElement, at: 'start' | 'end' | { x: number; y: number }) => {
    const now = held.text
    const cells = tableCells(now)
    const found = cellIndex(wrap.current!, td)
    // 渲染出来的格子和源码对不上（表中表之类）：改源码
    if (!found || cells?.length !== found.count) return api().source(td.closest('.yi-column > [data-line]'))
    const style = getComputedStyle(td)
    const value = cellText(now, cells[found.n])
    setCell((was) => ({
      n: found.n, base: now, cells, key: (was?.key ?? 0) + 1,
      caret: at === 'start' ? 0 : at === 'end' ? -1 : renderedOffset(td, value, at.x, at.y),
      width: Math.ceil(td.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight)),
      columns: Object.fromEntries(els().filter((c) => c.colSpan === 1).map((c) => [c.dataset.cell!, getComputedStyle(c).width]))
    }))
  }
  useLayoutEffect(() => { held.open = (n) => { const td = els()[n]; if (td) open(td, 'end') } })
  useLayoutEffect(() => {
    if (text === sent.current) return
    sent.current = text
    if (want.current !== null) return setCell(null) // 先照新的样子排出来，下面再点开
    if (!cell) return
    const cells = tableCells(text)
    setCell(cells?.length === cell.cells.length ? { ...cell, base: text, cells, caret: -1, key: cell.key + 1 } : null)
  }, [text])
  useLayoutEffect(() => {
    if (cell || want.current === null) return
    const td = els().find((c) => Number(c.dataset.cell) === want.current)
    want.current = null
    if (td) open(td, 'start')
  }, [text, cell])

  // 换了内容、改完一格，高度不一定变：自己再量一次
  useLayoutEffect(() => shrinkIn(dom), [text, !cell])

  const change = (value: string) => {
    if (!cell) return
    const next = replaceCell(cell.base, cell.cells[cell.n], value)
    const was = sent.current
    sent.current = next
    if (!api().replace(next, true)) { sent.current = was; setCell(null) }
  }
  const move = (to: CellMove, from: HTMLElement) => {
    const td = from.closest<HTMLTableCellElement>('td, th')
    const table = td?.closest('table')
    if (!td || !table) return
    if (to === 'next' || to === 'prev') {
      const list = els()
      const next = list[list.indexOf(td) + (to === 'next' ? 1 : -1)]
      if (next) return open(next, to === 'next' ? 'start' : 'end')
      // 最后一格再按 Tab：加一行
      const grid = to === 'next' ? pipeGrid(held.text) : null
      const more = grid && insertRow(held.text, grid.length)
      if (more) { want.current = grid.length * grid[0].length; api().replace(more) }
      return
    }
    // 上下：隔壁行里横向正对着的那一格
    const box = td.getBoundingClientRect()
    const x = box.left + Math.min(box.width / 2, 24)
    const row = (td.parentElement as HTMLTableRowElement).rowIndex
    const line = table.rows[to === 'up' ? row - 1 : row + td.rowSpan]
    const next = line && ([...line.cells].filter((c) => c.dataset.cell !== undefined).find((c) => { const r = c.getBoundingClientRect(); return x >= r.left && x < r.right }) ?? line.cells[0])
    if (next) return open(next, 'end')
    setCell(null)
    api().leave(to === 'up' ? -1 : 1)
  }

  const single = isImage(text)
  const measure = () => {
    const img = single && !dragging.current ? wrap.current?.querySelector('img') : null
    const base = wrap.current?.getBoundingClientRect()
    if (!img || !base || img.clientWidth < 40) return
    const r = img.getBoundingClientRect()
    setEdge((was) => { const now = { left: r.left - base.left, right: r.right - base.left, y: r.top - base.top + r.height / 2, height: Math.min(56, r.height / 2) }; return was && was.left === now.left && was.right === now.right && was.y === now.y ? was : now })
  }
  const stretch = (e: React.PointerEvent<HTMLDivElement>, side: -1 | 1) => {
    const img = wrap.current?.querySelector('img')
    if (e.button || !img) return
    e.preventDefault()
    e.stopPropagation()
    const handle = e.currentTarget
    handle.setPointerCapture(e.pointerId)
    const room = img.closest('.reading')!.getBoundingClientRect().width
    const [start, x0, was] = [img.getBoundingClientRect().width, e.clientX, { css: img.style.cssText, name: img.className }]
    // 居中的图两边一起动；靠边的只动拖的那一边
    const both = imageLook(held.text).align === 'center' ? 2 : 1
    let width = 0
    dragging.current = true
    const go = (m: PointerEvent) => {
      width = Math.min(1, Math.max(LEAST, (start + (m.clientX - x0) * side * both) / room))
      if (width > 0.985) width = 1
      img.classList.add('yi-sized')
      img.style.width = `${width * 100}%`
      dragging.current = false; measure(); dragging.current = true
    }
    const done = (m: PointerEvent) => {
      handle.removeEventListener('pointermove', go)
      handle.removeEventListener('pointerup', done)
      handle.removeEventListener('pointercancel', done)
      dragging.current = false
      const next = m.type === 'pointerup' && width ? setImageWidth(held.text, width * 100) : null
      if (!next || !api().replace(next)) { img.style.cssText = was.css; img.className = was.name }
      setEdge(null)
    }
    handle.addEventListener('pointermove', go)
    handle.addEventListener('pointerup', done)
    handle.addEventListener('pointercancel', done)
  }
  useEffect(() => { if (!single) setEdge(null) }, [single])

  /** 各列右边那条线的位置，照渲染出来的格子量 */
  const edges = () => {
    const width = pipeGrid(held.text)?.[0].length
    const tds = els()
    const table = tds[0]?.closest('table')
    if (!width || !table || Number(table.dataset.cells) % width) return null
    const first = Number(tds[0].dataset.cell)
    const at: number[] = []
    for (const td of tds) at[((Number(td.dataset.cell) - first) % width) + td.colSpan - 1] ??= td.getBoundingClientRect().right
    const box = table.getBoundingClientRect()
    return Array.from({ length: width }, (_, c) => at[c]).every((x) => x !== undefined) ? { at, box } : null
  }
  const findRule = (e: React.PointerEvent) => {
    if (dragging.current) return
    const found = !single && !cell && !(e.target as Element).closest('[data-rule]') ? (e.target as Element).closest('table') && edges() : undefined
    if (found === undefined) return
    const base = wrap.current!.getBoundingClientRect()
    const c = found ? found.at.slice(0, -1).findIndex((x) => Math.abs(x - e.clientX) < 5) : -1
    setRule((was) => (!found || c < 0 ? null : was?.c === c ? was : { c, x: found.at[c] - base.left, top: found.box.top - base.top, height: found.box.height }))
  }
  const slide = (e: React.PointerEvent<HTMLDivElement>) => {
    const found = edges()
    if (e.button || !rule || !found) return
    e.preventDefault()
    e.stopPropagation()
    const handle = e.currentTarget
    handle.setPointerCapture(e.pointerId)
    const [x0, { c }] = [e.clientX, rule]
    const lines = [found.box.left, ...found.at]
    const [low, high] = [lines[c] + 28, lines[c + 2] - 28]
    let to = lines[c + 1]
    dragging.current = true
    const go = (m: PointerEvent) => {
      to = Math.max(low, Math.min(high, lines[c + 1] + m.clientX - x0))
      handle.style.transform = `translateX(${to - lines[c + 1]}px)`
    }
    const done = (m: PointerEvent) => {
      handle.removeEventListener('pointermove', go)
      handle.removeEventListener('pointerup', done)
      handle.removeEventListener('pointercancel', done)
      dragging.current = false
      handle.style.transform = ''
      setRule(null)
      if (m.type !== 'pointerup' || Math.abs(to - lines[c + 1]) < 2) return
      lines[c + 1] = to
      const next = setLooks(held.text, { widths: found.at.map((_, i) => ((lines[i + 1] - lines[i]) / found.box.width) * 100) })
      if (next) api().replace(next)
    }
    handle.addEventListener('pointermove', go)
    handle.addEventListener('pointerup', done)
    handle.addEventListener('pointercancel', done)
  }

  return (
    <div
      ref={wrap} className="relative" onPointerMove={(e) => { measure(); findRule(e) }} onPointerLeave={() => { if (!dragging.current) { setEdge(null); setRule(null) } }}
      onMouseDown={(e) => {
        const el = e.target as Element
        if (e.button || isSecondary(e.nativeEvent) || el.closest('.yi-cell, a, [data-edge], [data-rule], .yi-widget')) return
        e.preventDefault()
        const td = el.closest<HTMLTableCellElement>('[data-cell]')
        if (td) open(td, { x: e.clientX, y: e.clientY })
        else if (el instanceof HTMLImageElement) return
        else api().source(el.closest('.yi-column > [data-line]'))
      }}
      onClick={(e) => {
        const el = e.target as Element
        const link = el.closest('a')
        if (link) { e.preventDefault(); host.onLink(link.getAttribute('href') ?? '', link.textContent ?? '') }
        else if (el instanceof HTMLImageElement && el.naturalWidth && !el.closest('[data-cell]')) host.onView(el.currentSrc || el.src)
      }}
      onKeyDownCapture={(e) => {
        if (!cell || e.nativeEvent.isComposing) return
        const key = e.key.toLowerCase()
        // 撤销走笔记自己的那一份，不然输入框和笔记各撤各的
        if ((e.metaKey || e.ctrlKey) && key === 'z') { e.preventDefault(); e.stopPropagation(); api().history(e.shiftKey) }
        // 浏览器的全选会越过格子选中整份笔记，再打字就全没了：只选这一格
        else if (isSelectAll(e.nativeEvent)) { e.preventDefault(); e.stopPropagation(); const box = wrap.current?.querySelector('.yi-cell'); if (box) window.getSelection()?.selectAllChildren(box) }
        else if (key === 'escape') { e.preventDefault(); e.stopPropagation(); setCell(null) }
      }}
      onBlur={() => window.setTimeout(() => { if (document.hasFocus() && !wrap.current?.contains(document.activeElement)) setCell(null) })}
    >
      <Markdown docId={host.docId} fragment className="yi-note" cell={cell ? { index: cell.n, editor: <CellEditor key={cell.key} text={cellText(cell.base, cell.cells[cell.n])} caret={cell.caret} width={cell.width} columns={cell.columns} onChange={change} onMove={move} /> } : undefined}>{cell ? cell.base : text}</Markdown>
      {rule && !cell && (
        <div data-rule={rule.c} title="拖动改列宽，双击恢复" onPointerDown={slide} onDoubleClick={() => { const next = setLooks(held.text, { widths: [] }); if (next) api().replace(next) }}
          style={{ left: rule.x - 5, top: rule.top, height: rule.height }} className="absolute flex w-2.5 cursor-col-resize justify-center">
          <span className="bg-signal h-full w-0.5 rounded-full" />
        </div>
      )}
      {edge && ([-1, 1] as const).map((side) => (
        <div key={side} data-edge={side} title="拖动改大小，双击恢复" onPointerDown={(e) => stretch(e, side)} onDoubleClick={() => { const next = setImageWidth(held.text, null); if (next) api().replace(next) }}
          style={{ left: side > 0 ? edge.right - 14 : edge.left + 2, top: edge.y, height: edge.height }} className="absolute flex w-3 -translate-y-1/2 cursor-ew-resize items-center justify-center">
          <span className="bg-foreground/60 ring-background/80 h-full w-1 rounded-full ring-2" />
        </div>
      ))}
    </div>
  )
}
