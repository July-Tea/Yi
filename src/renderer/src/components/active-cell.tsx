import { useMemo, useRef } from 'react'
import CodeMirror from '@uiw/react-codemirror'
import { EditorView } from '@codemirror/view'
import { Prec } from '@codemirror/state'
import { markdown } from '@codemirror/lang-markdown'
import { languages } from '@codemirror/language-data'
import { sourceHighlight } from '@/lib/source-theme'
import { inlineMath } from '@/lib/markdown-math'
import type { Edges } from '@/components/row-editor'

/** 正在编辑的那一段：真正的 CodeMirror，其余段落是同样排版的纯文本，点一下才切换。 */
export function ActiveCell({ value, caret, viewRef, onChange, edges }: { value: string; caret: number; viewRef: React.RefObject<EditorView | null>; onChange(v: string, caretBefore: number): void; edges: Edges }) {
  const outer = useRef(edges)
  outer.current = edges
  const extensions = useMemo(
    () => [
      markdown({ codeLanguages: languages, extensions: [inlineMath] }),
      EditorView.lineWrapping,
      sourceHighlight,
      Prec.highest(EditorView.domEventHandlers({
        keydown: (e, view) => {
          if (e.isComposing) return false
          const meta = e.metaKey || e.ctrlKey
          const sel = view.state.selection.main
          const length = view.state.doc.length
          if ((e.key === 'Backspace' || e.key === 'Delete') && sel.empty) {
            const dir = e.key === 'Backspace' ? -1 : 1
            if (sel.head !== (dir < 0 ? 0 : length)) return false
            e.preventDefault()
            outer.current.merge(dir)
            return true
          }
          if (!/^Arrow(Up|Down|Left|Right)$/.test(e.key)) return false
          const dir = e.key === 'ArrowUp' || e.key === 'ArrowLeft' ? -1 : 1
          const upDown = e.key === 'ArrowUp' || e.key === 'ArrowDown'
          // 光标在本段第一/最后一个视觉行（自动换行也算）时，↑↓ 才跨段
          const onEdgeLine = () => {
            const here = view.coordsAtPos(sel.head)
            const edge = view.coordsAtPos(dir < 0 ? 0 : length)
            return !!here && !!edge && (dir < 0 ? here.top <= edge.top + 2 : here.top >= edge.top - 2)
          }
          const atEnd = sel.head === (dir < 0 ? 0 : length)
          if (e.shiftKey) {
            if (!(upDown ? meta || onEdgeLine() : !meta && atEnd)) return false
            e.preventDefault()
            outer.current.extend(sel.anchor, sel.head, { key: e.key, alt: e.altKey, meta })
            return true
          }
          if (meta || e.altKey || !sel.empty || !(upDown ? onEdgeLine() : atEnd)) return false
          e.preventDefault()
          outer.current.nav(dir)
          return true
        }
      }))
    ],
    []
  )
  return (
    <CodeMirror
      value={value}
      theme="none"
      autoFocus
      basicSetup={{ lineNumbers: false, foldGutter: false, highlightActiveLine: false, highlightActiveLineGutter: false, syntaxHighlighting: false, history: false, historyKeymap: false }}
      className="yi-editor yi-row-cm"
      extensions={extensions}
      onChange={(v, update) => onChange(v, update.startState.selection.main.head)}
      onCreateEditor={(v) => {
        viewRef.current = v
        v.dispatch({ selection: { anchor: Math.min(caret < 0 ? v.state.doc.length : caret, v.state.doc.length) } })
      }}
    />
  )
}
