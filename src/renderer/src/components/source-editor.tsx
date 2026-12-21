import { useLayoutEffect, useMemo, useRef } from 'react'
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
export function SourceEditor({ value, onChange, onLocation, destination }: {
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
  const extensions = useMemo(() => [markdown({ codeLanguages: languages }), EditorView.lineWrapping, sourceHighlight], [])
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
      }}
    />
    </div>
  )
}
