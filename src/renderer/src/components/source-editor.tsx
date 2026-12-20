import { useMemo } from 'react'
import CodeMirror from '@uiw/react-codemirror'
import { EditorView } from '@codemirror/view'
import { markdown } from '@codemirror/lang-markdown'
import { languages } from '@codemirror/language-data'
import { sourceHighlight } from '@/lib/source-theme'

/** 整篇源码编辑器（原文页的源码模式）。 */
export function SourceEditor({ value, onChange }: { value: string; onChange(v: string): void }) {
  const extensions = useMemo(() => [markdown({ codeLanguages: languages }), EditorView.lineWrapping, sourceHighlight], [])
  return (
    <CodeMirror
      value={value}
      height="100%"
      className="yi-editor h-full text-sm"
      theme="none"
      basicSetup={{ highlightActiveLine: false, highlightActiveLineGutter: false, foldGutter: false, syntaxHighlighting: false }}
      extensions={extensions}
      onChange={onChange}
    />
  )
}
