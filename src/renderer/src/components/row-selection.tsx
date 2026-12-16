/**
 * 按段编辑里的跨段选择。
 * 选区按（段号, 偏移）记，用 CSS 高亮画出来；焦点放在一个隐藏的 textarea 上，它的内容就是选中的文字：
 * 打字、输入法、复制、剪切、粘贴都走浏览器原生行为，焦点一离开选区即作废——不在全局监听按键改文档。
 */
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type RefObject } from 'react'
import { caretRect, lineHeight, offsetAt, scrollerOf, showCaret, stepOffset } from '@/lib/caret'
import { documentOwnsKeys } from '@/lib/keys'
import { sourceOffset } from '@shared/source-offset'
import { orderedRange, selectionText, type Point, type Sel } from '@shared/rows'

type Move = { key: string; alt: boolean; meta: boolean }

export interface Rows {
  wrap: RefObject<HTMLDivElement | null>
  blocks: string[]
  /** 显示顺序 */
  order: number[]
  /** 正在段内编辑的位置（CodeMirror 的 anchor） */
  editing(): Point | null
  /** 结束段内编辑并整理；返回整理后的段落、顺序和位置换算 */
  finishEditing(): { blocks: string[]; order: number[]; map(p: Point): Point }
  edit(at: Point): void
  replace(sel: Sel, insert: string): void
}

const HIGHLIGHT = 'yi-select'
const preIn = (wrap: HTMLElement | null, row: number) => wrap?.querySelector<HTMLElement>(`pre[data-pre="${row}"]`) ?? null
const same = (a: Point, b: Point) => a.row === b.row && a.off === b.off

/** 阅读版式里渲染结果上的一点 → 源码偏移。 */
function renderedOffset(el: HTMLElement, source: string, x: number, y: number): number {
  const hit = document.caretRangeFromPoint(x, y)
  const box = el.getBoundingClientRect()
  if (!hit || !el.contains(hit.startContainer)) return y < box.top + box.height / 2 ? 0 : source.length
  const visible = (set: (r: Range) => void) => {
    const r = document.createRange()
    r.selectNodeContents(el)
    set(r)
    const part = r.cloneContents()
    part.querySelectorAll('.katex').forEach((k) => k.remove())
    return part.textContent ?? ''
  }
  return sourceOffset(source, visible((r) => r.setEnd(hit.startContainer, hit.startOffset)), visible((r) => r.setStart(hit.startContainer, hit.startOffset)), 'end')
}

export function useRowSelection(rows: Rows) {
  const [sel, setSel] = useState<Sel | null>(null)
  const [tick, setTick] = useState(0)
  const proxy = useRef<HTMLTextAreaElement>(null)
  const move = useRef<Move | null>(null) // 等段落变成源码后再执行的方向键
  const goal = useRef<number | null>(null) // 上下移动时保持的横坐标
  const vertical = useRef<{ dir: -1 | 1; x: number } | null>(null) // 跨段后在新段里找落点
  const keep = useRef<{ row: number; top: number } | null>(null) // 段落换成源码时钉住这一段
  const dragging = useRef(false)
  const dragged = useRef(false) // 刚拖选完：随后的 click 不进入编辑
  const latest = useRef({ rows, sel })
  latest.current = { rows, sel }

  const rowEl = (row: number) => latest.current.rows.wrap.current?.querySelector<HTMLElement>(`[data-src="${row}"]`) ?? null

  const clear = useCallback(() => {
    move.current = vertical.current = null
    setSel(null)
  }, [])

  /** 进入（或更新）跨段选择；返回换算后的选区。 */
  const select = useCallback((next: Sel, pin = next.anchor.row) => {
    const r = latest.current.rows
    const before = rowEl(pin)?.getBoundingClientRect().top
    let value = next
    let row = pin
    if (r.editing()) {
      const done = r.finishEditing()
      value = { anchor: done.map(next.anchor), focus: done.map(next.focus) }
      row = done.map({ row: pin, off: 0 }).row
    }
    keep.current = before === undefined ? null : { row, top: before }
    latest.current.sel = value
    setSel(value)
    return value
  }, [])

  const selectAll = useCallback(() => {
    const r = latest.current.rows
    const list = r.editing() ? r.finishEditing() : r
    if (!list.order.length) return
    const last = list.order[list.order.length - 1]
    const top = r.wrap.current?.getBoundingClientRect().top ?? 0
    const seen = list.order.find((i) => (rowEl(i)?.getBoundingClientRect().bottom ?? 0) > top)
    select({ anchor: { row: list.order[0], off: 0 }, focus: { row: last, off: list.blocks[last].length } }, seen)
  }, [select])

  /** 方向键的落点；段落此时一定是源码。 */
  const target = useCallback((m: Move, from: Point): Point => {
    const { blocks, order, wrap } = latest.current.rows
    const at = order.indexOf(from.row)
    const text = blocks[from.row]
    const dir = m.key === 'ArrowLeft' || m.key === 'ArrowUp' || m.key === 'Home' ? -1 : 1
    const neighbor = order[at + dir]
    const jump = (off: 'start' | 'end') => {
      const row = order[off === 'start' ? 0 : order.length - 1]
      return { row, off: off === 'start' ? 0 : blocks[row].length }
    }
    const cross = neighbor === undefined ? { row: from.row, off: dir < 0 ? 0 : text.length } : { row: neighbor, off: dir < 0 ? blocks[neighbor].length : 0 }
    const pre = preIn(wrap.current, from.row)
    if (!pre) return cross
    showCaret(pre, from.off)
    const box = pre.getBoundingClientRect()
    const caret = caretRect(pre, from.off)
    const middle = caret.top + caret.height / 2
    if (m.key === 'Home' || m.key === 'End' || (m.meta && (m.key === 'ArrowLeft' || m.key === 'ArrowRight'))) return { row: from.row, off: offsetAt(pre, dir < 0 ? box.left : box.right, middle) }
    if (m.meta) return jump(dir < 0 ? 'start' : 'end')
    if (m.key === 'ArrowLeft' || m.key === 'ArrowRight') {
      const off = stepOffset(text, from.off, dir, m.alt ? 'word' : 'grapheme')
      return off === null ? cross : { row: from.row, off }
    }
    goal.current ??= caret.left
    const y = middle + dir * lineHeight(pre)
    if (y > box.top && y < box.bottom) return { row: from.row, off: offsetAt(pre, goal.current, y) }
    if (neighbor !== undefined) vertical.current = { dir, x: goal.current }
    return cross
  }, [])

  // 画高亮、同步代理框；需要等段落变成源码的动作也在这里做
  useLayoutEffect(() => {
    CSS.highlights.delete(HIGHLIGHT)
    const { wrap, blocks, order } = latest.current.rows
    const ta = proxy.current
    if (!sel) {
      if (ta) ta.value = ''
      if (ta && document.activeElement === ta) ta.blur()
      return
    }
    if (order.indexOf(sel.anchor.row) < 0 || order.indexOf(sel.focus.row) < 0) return clear()
    const pinned = keep.current
    keep.current = null
    if (pinned) {
      const el = rowEl(pinned.row)
      const box = scrollerOf(el)
      if (el && box) box.scrollTop += el.getBoundingClientRect().top - pinned.top
    }
    if (move.current && preIn(wrap.current, sel.focus.row)) {
      const next = target(move.current, sel.focus)
      move.current = null
      if (!same(next, sel.focus)) return setSel({ anchor: sel.anchor, focus: next })
    }
    const pre = preIn(wrap.current, sel.focus.row)
    if (vertical.current && pre) {
      const { dir, x } = vertical.current
      vertical.current = null
      showCaret(pre, sel.focus.off)
      const box = pre.getBoundingClientRect()
      const next = { row: sel.focus.row, off: offsetAt(pre, x, (dir > 0 ? box.top : box.bottom) + (dir * lineHeight(pre)) / 2) }
      if (!same(next, sel.focus)) return setSel({ anchor: sel.anchor, focus: next })
    }
    const { from, to, rows: covered } = orderedRange(order, sel)
    const ranges = covered.flatMap((row) => {
      const node = preIn(wrap.current, row)?.firstChild
      if (!node) return []
      const range = document.createRange()
      const length = node.textContent?.length ?? 0
      range.setStart(node, Math.min(row === from.row ? from.off : 0, length))
      range.setEnd(node, Math.min(row === to.row ? to.off : length, length))
      return [range]
    })
    if (ranges.length) CSS.highlights.set(HIGHLIGHT, new Highlight(...ranges))
    if (!ta || dragging.current) return
    ta.value = selectionText(blocks, order, sel)
    if (document.activeElement !== ta) ta.focus({ preventScroll: true })
    ta.select()
    // 输入法候选窗跟着选区起点走
    const head = preIn(wrap.current, from.row)
    const at = head && caretRect(head, from.off)
    if (at) Object.assign(ta.style, { left: `${at.left}px`, top: `${Math.max(0, Math.min(at.top, window.innerHeight - 32))}px` })
  }, [sel, tick, rows.blocks])

  useEffect(() => () => { CSS.highlights.delete(HIGHLIGHT) }, [])

  // ── 鼠标：拖选与 Shift 点击 ──
  useEffect(() => {
    type Drag = { kind: 'source' | 'editor' | 'rendered'; row: number; x: number; y: number; anchor: Point | null }
    let drag: Drag | null = null
    let at = { x: 0, y: 0 }
    let frame = 0

    const sourceRows = () => [...(latest.current.rows.wrap.current?.querySelectorAll<HTMLElement>('[data-src]') ?? [])]
    /** 屏幕坐标 → 最近的源码位置；横向超出源码栏（右侧预览、段号栏）按栏边算。 */
    const pointAt = (x: number, y: number): Point | null => {
      const list = sourceRows()
      if (!list.length) return null
      let lo = 0
      let hi = list.length - 1
      while (lo < hi) {
        const mid = (lo + hi) >> 1
        if (list[mid].getBoundingClientRect().bottom < y) lo = mid + 1
        else hi = mid
      }
      const el = list[lo]
      const row = Number(el.dataset.src)
      const source = latest.current.rows.blocks[row] ?? ''
      const column = el.getBoundingClientRect()
      const cx = Math.max(column.left + 1, Math.min(x, column.right - 1))
      const pre = el.querySelector<HTMLElement>('pre[data-pre]')
      if (pre) return { row, off: offsetAt(pre, cx, y) }
      if (y < column.top) return { row, off: 0 }
      if (y > column.bottom) return { row, off: source.length }
      const cm = el.querySelector<HTMLElement>('.cm-content')
      if (cm) {
        const box = cm.getBoundingClientRect()
        return { row, off: y < box.top ? 0 : y > box.bottom ? source.length : offsetAt(cm, cx, y) }
      }
      return { row, off: renderedOffset(el, source, cx, y) }
    }

    const extend = () => {
      if (!drag?.anchor) return
      const box = scrollerOf(sourceRows()[0] ?? null)?.getBoundingClientRect()
      const focus = pointAt(at.x, box ? Math.max(box.top + 2, Math.min(at.y, box.bottom - 2)) : at.y)
      const current = latest.current.sel
      if (focus && (!current || !same(current.focus, focus))) drag.anchor = select({ anchor: drag.anchor, focus }, drag.anchor.row).anchor
    }
    /** 拖到上下边缘时自动滚动。 */
    const autoscroll = () => {
      frame = requestAnimationFrame(autoscroll)
      const box = scrollerOf(sourceRows()[0] ?? null)
      if (!box) return
      const r = box.getBoundingClientRect()
      const speed = at.y < r.top + 32 ? at.y - r.top - 32 : at.y > r.bottom - 32 ? at.y - r.bottom + 32 : 0
      if (!speed) return
      const before = box.scrollTop
      box.scrollTop += Math.max(-24, Math.min(24, speed / 2))
      if (box.scrollTop !== before) extend()
    }
    const begin = (anchor: Point) => {
      if (!drag) return
      drag.anchor = anchor
      dragging.current = true
      latest.current.rows.wrap.current?.setAttribute('data-dragging', '')
      window.getSelection()?.removeAllRanges()
      frame = requestAnimationFrame(autoscroll)
    }

    const down = (e: MouseEvent) => {
      const { rows: r, sel: current } = latest.current
      dragged.current = false
      const el = (e.target as Element).closest<HTMLElement>('[data-src]')
      if (e.button !== 0 || !el || !r.wrap.current?.contains(el) || (e.target as Element).closest('a')) return
      const row = Number(el.dataset.src)
      const inEditor = !!(e.target as Element).closest('.yi-row-cm')
      if (e.shiftKey) {
        const anchor = current?.anchor ?? r.editing()
        if (anchor && !(inEditor && !current)) {
          const focus = pointAt(e.clientX, e.clientY)
          if (!focus) return
          e.preventDefault()
          e.stopPropagation()
          dragged.current = true
          goal.current = null
          select({ anchor, focus })
          setTick((t) => t + 1)
          return
        }
      }
      at = { x: e.clientX, y: e.clientY }
      if (current) clear()
      goal.current = null
      if (inEditor) drag = { kind: 'editor', row, x: e.clientX, y: e.clientY, anchor: null }
      else if (el.querySelector('pre[data-pre]')) {
        e.preventDefault() // 源码段落里的选择全部自己画
        window.getSelection()?.removeAllRanges()
        let anchor = pointAt(e.clientX, e.clientY)
        if (r.editing()) {
          const done = r.finishEditing()
          anchor = anchor && done.map(anchor)
        } else (document.activeElement as HTMLElement | null)?.blur()
        drag = { kind: 'source', row: anchor?.row ?? row, x: e.clientX, y: e.clientY, anchor }
      } else drag = { kind: 'rendered', row, x: e.clientX, y: e.clientY, anchor: null }
    }
    const moveTo = (e: MouseEvent) => {
      if (!drag || !(e.buttons & 1)) return
      at = { x: e.clientX, y: e.clientY }
      if (!dragging.current) {
        if (drag.kind === 'source') {
          if (drag.anchor && Math.hypot(e.clientX - drag.x, e.clientY - drag.y) > 3) begin(drag.anchor)
        } else {
          // 段内拖选交给编辑器 / 浏览器；拖出本段才接手
          if ((pointAt(e.clientX, e.clientY)?.row ?? drag.row) === drag.row) return
          const anchor = drag.kind === 'editor' ? latest.current.rows.editing() : pointAt(drag.x, drag.y)
          if (anchor) begin(anchor)
        }
      }
      if (!dragging.current) return
      e.preventDefault()
      extend()
    }
    const up = () => {
      cancelAnimationFrame(frame)
      drag = null
      if (!dragging.current) return
      dragging.current = false
      dragged.current = true
      latest.current.rows.wrap.current?.removeAttribute('data-dragging')
      const current = latest.current.sel
      if (current && same(current.anchor, current.focus)) {
        clear()
        latest.current.rows.edit(current.focus)
      } else setTick((t) => t + 1) // 松手后把焦点交给代理框
    }
    /** 菜单里的「全选」等原生选区盖住了整篇：换成段落选区。 */
    const native = () => {
      const native = window.getSelection()
      const list = sourceRows()
      if (dragging.current || latest.current.sel || !native || native.isCollapsed || !native.rangeCount || list.length < 2 || !documentOwnsKeys()) return
      const range = native.getRangeAt(0)
      if (range.intersectsNode(list[0]) && range.intersectsNode(list[list.length - 1])) {
        native.removeAllRanges()
        selectAll()
      }
    }
    document.addEventListener('mousedown', down, true)
    document.addEventListener('mousemove', moveTo)
    document.addEventListener('mouseup', up)
    document.addEventListener('selectionchange', native)
    return () => {
      cancelAnimationFrame(frame)
      document.removeEventListener('mousedown', down, true)
      document.removeEventListener('mousemove', moveTo)
      document.removeEventListener('mouseup', up)
      document.removeEventListener('selectionchange', native)
    }
  }, [select, selectAll, clear])

  // ── 键盘与输入：只在代理框拿着焦点时 ──
  const commit = () => {
    const current = latest.current.sel
    const value = proxy.current?.value ?? ''
    if (!current) return
    clear()
    latest.current.rows.replace(current, value.replace(/\r\n?/g, '\n'))
  }
  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    const current = latest.current.sel
    if (!current || e.nativeEvent.isComposing) return
    const { order, edit } = latest.current.rows
    const meta = e.metaKey || e.ctrlKey
    const collapsed = same(current.anchor, current.focus)
    const { from, to } = orderedRange(order, current)
    const collapse = (point: Point) => { clear(); edit(point) }
    if (e.key === 'Escape') { e.preventDefault(); clear(); return }
    if (e.key === 'Tab') { e.preventDefault(); return } // 别让焦点跳走把选区丢了
    if (e.key === 'PageUp' || e.key === 'PageDown') {
      e.preventDefault()
      const box = scrollerOf(preIn(latest.current.rows.wrap.current, current.focus.row))
      if (box) box.scrollTop += (e.key === 'PageUp' ? -0.9 : 0.9) * box.clientHeight
      return
    }
    if (/^(Arrow(Left|Right|Up|Down)|Home|End)$/.test(e.key)) {
      e.preventDefault()
      const m = { key: e.key, alt: e.altKey, meta }
      if (e.shiftKey) {
        if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') goal.current = null
        move.current = m
        const next = target(m, current.focus)
        move.current = null
        setSel({ anchor: current.anchor, focus: next })
        setTick((t) => t + 1)
      } else collapse(/Left|Up|Home/.test(e.key) ? from : to)
      return
    }
    if (collapsed && (e.key === 'Backspace' || e.key === 'Delete')) { e.preventDefault(); collapse(current.focus) }
  }

  const element = (
    <textarea
      ref={proxy} data-selection="" tabIndex={-1} aria-label="已选内容" spellCheck={false}
      className="yi-selection-proxy"
      onKeyDown={onKeyDown}
      onInput={(e) => { if (!(e.nativeEvent as InputEvent).isComposing) commit() }}
      onCompositionStart={(e) => e.currentTarget.setAttribute('data-composing', '')}
      onCompositionEnd={(e) => {
        e.currentTarget.removeAttribute('data-composing')
        if (e.data) commit()
        else setTick((t) => t + 1) // 取消了输入：选中内容原样放回
      }}
      // 窗口切走时焦点元素不变，选区保留；焦点真去了别处才作废
      onBlur={(e) => { if (document.activeElement !== e.currentTarget && !dragging.current) clear() }}
    />
  )

  return {
    sel,
    element,
    clear,
    selectAll,
    /** 从段内编辑扩选出去（Shift + 方向键在段落边上）。 */
    extendFromEditor(anchor: Point, focus: Point, m: Move) {
      goal.current = null
      move.current = m
      select({ anchor, focus })
    },
    justDragged: () => dragged.current
  }
}
