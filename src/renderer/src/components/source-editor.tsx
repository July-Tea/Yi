import { useImperativeHandle, useLayoutEffect, useMemo, useRef, type RefObject } from 'react'
import { hold, inView, type Arrival, type Caret, type Place } from '@/lib/place'
import CodeMirror from '@uiw/react-codemirror'
import { EditorView } from '@codemirror/view'
import { markdown } from '@codemirror/lang-markdown'
import { languages } from '@codemirror/language-data'
import { splitParagraphs } from '@shared/paragraphs'
import { useLocationClick } from '@/hooks/use-location-click'
import { flash } from '@/lib/flash'
import { scrollToLocation } from '@/lib/location-scroll'
import { sourceHighlight } from '@/lib/source-theme'

/** 整篇源码编辑器（原文页的源码模式）。 */
/** 与段落编辑同一套位置：现在的光标（没点过就没有）和顶上那一段。 */
export interface SourceHandle { take(moved: (caret: Caret | null, scroller: HTMLElement) => boolean): Place | null }

export function SourceEditor({ value, onChange, onLocation, destination, arrival, hold: keep, handle }: {
  arrival?: Arrival | null
  /** 只对齐一次，不持续跟（查找开着时） */
  hold?: boolean
  handle?: RefObject<SourceHandle | null>
  value: string
  onChange(v: string): void
  onLocation?(row: number, fraction: number, y: number): void
  destination?: { row: number; screenY: number } | null
}) {
  const viewRef = useRef<EditorView | null>(null)
  const stopJump = useRef<(() => void) | undefined>(undefined)
  const click = useLocationClick()
  const ranges = useMemo(() => {
    const normalized = value.replace(/\r\n/g, '\n')
    let cursor = 0
    return splitParagraphs(normalized).map((text) => {
      const from = normalized.indexOf(text, cursor)
      cursor = from + text.length
      return { from, to: cursor }
    })
  }, [value])
  const jump = (view: EditorView, target: NonNullable<typeof destination>) => {
    const from = ranges[target.row]?.from
    if (from === undefined || from < 0 || from > view.state.doc.length) return
    const scroller = view.scrollDOM
    stopJump.current?.()
    stopJump.current = scrollToLocation(scroller, () => {
      const box = scroller.getBoundingClientRect()
      const y = Math.max(12, Math.min(box.height - 24, target.screenY - box.top))
      return { top: scroller.scrollTop + view.documentTop + view.lineBlockAt(from).top - box.top - y }
    }, () => view.requestMeasure({ read: () => view.domAtPos(from).node, write: (node) => {
      const line = (node instanceof Element ? node : node.parentElement)?.closest('.cm-line')
      if (line) flash(line)
    } }))
  }
  useLayoutEffect(() => {
    if (destination && viewRef.current) jump(viewRef.current, destination)
    return () => stopJump.current?.()
  }, [destination])
  const touched = useRef(!!arrival?.place.cursor) // 有没有真的放过光标
  const stopHold = useRef<(() => void) | undefined>(undefined)
  useLayoutEffect(() => () => stopHold.current?.(), [])
  const yOf = (view: EditorView, pos: number) => {
    const at = view.coordsAtPos(pos)
    return at ? (at.top + at.bottom) / 2 : view.documentTop + view.lineBlockAt(pos).top + 10
  }
  const arrive = (view: EditorView, { place, rest }: Arrival) => {
    const range = ranges[place.row]
    if (!range) return
    const pos = Math.min(range.to, range.from + (place.off ?? 0))
    if (place.cursor) { view.dispatch({ selection: { anchor: pos } }); view.focus() }
    const measure = () => {
      if (place.cursor) return yOf(view, pos)
      const top = view.lineBlockAt(range.from).top
      return view.documentTop + top + place.d * (view.lineBlockAt(range.to).bottom - top)
    }
    stopHold.current?.()
    stopHold.current = hold(view.scrollDOM, measure, place.y, rest, { once: !keep, selfScrolling: true })
    if (place.cursor) requestAnimationFrame(() => { if (view.dom.isConnected && !view.hasFocus) view.focus() })
  }
  // 编辑器已经开着时又来了新位置（点了全局查找的另一条结果）；刚打开时由 onCreateEditor 处理
  const arrived = useRef(arrival)
  useLayoutEffect(() => {
    if (arrived.current === arrival) return
    arrived.current = arrival
    if (arrival && viewRef.current) arrive(viewRef.current, arrival)
  }, [arrival])
  useImperativeHandle(handle, () => ({
    take(moved) {
      const view = viewRef.current
      if (!view || !ranges.length) return null
      const scroller = view.scrollDOM
      const top = scroller.getBoundingClientRect().top
      const at = (pos: number) => Math.max(0, ranges.reduce((last, r, i) => (r.from <= pos ? i : last), 0))
      const head = view.state.selection.main.head
      const y = touched.current ? yOf(view, head) : 0
      const row = at(head)
      const caret = touched.current && inView(scroller, y) ? { row, off: Math.min(head, ranges[row].to) - ranges[row].from } : null
      if (!moved(caret, scroller)) return null
      if (caret) return { ...caret, d: 0, y: y - top, cursor: true }
      const first = at(view.lineBlockAtHeight(top - view.documentTop).from)
      const from = view.documentTop + view.lineBlockAt(ranges[first].from).top - top
      const height = view.lineBlockAt(ranges[first].to).bottom - view.lineBlockAt(ranges[first].from).top
      return { row: first, y: Math.max(0, from), d: from < 0 ? Math.min(1, -from / height) : 0, cursor: false }
    }
  }))
  const extensions = useMemo(() => [markdown({ codeLanguages: languages }), EditorView.lineWrapping, sourceHighlight, EditorView.updateListener.of((u) => { if (u.selectionSet || u.docChanged) touched.current = true })], [])
  return (
    <div className="h-full" onPointerDownCapture={click.onPointerDownCapture} onDoubleClickCapture={click.onDoubleClickCapture} onClick={(event) => {
      const view = viewRef.current
      if (!onLocation || !view || !view.contentDOM.contains(event.target as Node)) return
      const pos = view.posAtCoords({ x: event.clientX, y: event.clientY })
      if (pos === null) return
      const row = ranges.findIndex(({ from, to }) => pos >= from && pos <= to)
      if (row < 0) return
      const { from, to } = ranges[row]
      const y = event.clientY
      click.schedule(event, () => onLocation(row, (pos - from) / Math.max(1, to - from), y))
    }}>
    <CodeMirror
      value={value}
      height="100%"
      className="yi-editor h-full text-sm"
      theme="none"
      basicSetup={{ highlightActiveLine: false, highlightActiveLineGutter: false, foldGutter: false, syntaxHighlighting: false }}
      extensions={extensions}
      onChange={onChange}
      onCreateEditor={(view) => {
        viewRef.current = view
        if (destination) jump(view, destination)
        else if (arrival) arrive(view, arrival)
      }}
    />
    </div>
  )
}
