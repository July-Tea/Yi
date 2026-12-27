import { useLayoutEffect, useRef } from 'react'
import { keepShrunk } from '@/lib/shrink'

export type CellMove = 'next' | 'prev' | 'up' | 'down'

/** 输入框里的文字；浏览器补的 <br> 也算换行，末尾占位的那个不算。 */
const read = (el: HTMLElement) => [...el.childNodes].map((n) => (n.nodeName === 'BR' ? '\n' : n.textContent ?? '')).join('').replace(/\n+$/, '')

export function caretIn(el: HTMLElement): number {
  const s = window.getSelection()
  if (!s?.rangeCount || !el.contains(s.focusNode)) return 0
  const r = document.createRange()
  r.selectNodeContents(el)
  r.setEnd(s.focusNode!, s.focusOffset)
  return r.toString().length
}

/** 光标在第一行 / 最后一行（自动折行也算）。 */
function onEdgeLine(el: HTMLElement, first: boolean): boolean {
  const caret = window.getSelection()!.getRangeAt(0).getClientRects()[0]
  const all = document.createRange()
  all.selectNodeContents(el)
  const lines = [...all.getClientRects()]
  if (!caret || !lines.length) return false
  const middle = caret.top + caret.height / 2
  return first ? middle < Math.min(...lines.map((r) => r.bottom)) : middle > Math.max(...lines.map((r) => r.top))
}

/** 表格里正在编辑的那一格：直接长在原来的格子里，其余格子照常渲染。 */
export function CellEditor({ text, caret, width, columns, onChange, onMove }: {
  text: string
  /** -1 为末尾 */
  caret: number
  /** 原内容的宽度，保持列宽不变 */
  width?: number
  /** 各格原来的宽度，键是 data-cell */
  columns?: Record<string, string>
  onChange(value: string, caretBefore: number): void
  onMove(move: CellMove, from: HTMLElement): void
}) {
  const box = useRef<HTMLDivElement>(null)
  const before = useRef(0)
  useLayoutEffect(() => {
    const el = box.current!
    keepShrunk(el)
    const cells = [...(el.closest('table')?.querySelectorAll<HTMLElement>('[data-cell]') ?? [])]
    for (const c of cells) c.style.minWidth = columns?.[c.dataset.cell!] ?? ''
    el.textContent = text
    // 表已经占满正文了，这一格就不再变宽，字多了往下折行
    const [table, frame] = [el.closest('table'), el.closest('.yi-table')]
    if (width !== undefined && table && frame) el.style.maxWidth = `min(max(${width}px, 12em), ${width + Math.max(0, frame.clientWidth / (Number(table.style.zoom) || 1) - table.offsetWidth)}px)`
    el.focus({ preventScroll: true })
    const node = el.firstChild
    if (node) window.getSelection()?.collapse(node, caret < 0 ? text.length : Math.min(caret, text.length))
    el.scrollIntoView({ block: 'nearest', inline: 'nearest' })
    return () => { for (const c of cells) c.style.minWidth = '' }
  }, [])
  const emit = () => onChange(read(box.current!), before.current)

  const onKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.nativeEvent.isComposing) return
    const el = e.currentTarget
    const go = (move: CellMove) => { e.preventDefault(); onMove(move, el) }
    if (e.key === 'Tab') return go(e.shiftKey ? 'prev' : 'next')
    if (e.key === 'Enter') {
      if (!e.shiftKey) return go('down')
      e.preventDefault()
      document.execCommand('insertLineBreak')
      return
    }
    if (e.shiftKey || e.metaKey || e.ctrlKey || e.altKey || !window.getSelection()?.isCollapsed) return
    const at = caretIn(el)
    const length = read(el).length
    if (e.key === 'ArrowLeft' && at === 0) go('prev')
    else if (e.key === 'ArrowRight' && at >= length) go('next')
    else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
      const up = e.key === 'ArrowUp'
      if (at === (up ? 0 : length) || onEdgeLine(el, up)) go(up ? 'up' : 'down')
    }
  }
  return (
    <div
      ref={box} className="yi-cell" contentEditable="plaintext-only" suppressContentEditableWarning spellCheck={false} role="textbox" aria-label="编辑单元格"
      style={{ minWidth: width, maxWidth: width === undefined ? undefined : `max(${width}px, 12em)` }}
      onBeforeInput={() => { before.current = caretIn(box.current!) }}
      onCompositionStart={() => { before.current = caretIn(box.current!) }}
      onInput={(e) => { if (!(e.nativeEvent as InputEvent).isComposing) emit() }}
      onCompositionEnd={emit}
      onKeyDown={onKeyDown}
    />
  )
}
