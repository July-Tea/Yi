import { useEffect, useMemo } from 'react'
import katex from 'katex'
import { liveExtras } from '@/lib/live-extras'
import CodeMirror from '@uiw/react-codemirror'
import { EditorView } from '@codemirror/view'
import { markdown } from '@codemirror/lang-markdown'
import { GFM } from '@lezer/markdown'
import {
  blockMathField,
  codeBlockField,
  collapseOnSelectionFacet,
  editorTheme,
  imageField,
  initHighlighter,
  linkPlugin,
  livePreviewPlugin,
  markdownStylePlugin,
  mathPlugin,
  mouseSelectingField,
  setMouseSelecting,
  tableEditorPlugin
} from 'codemirror-live-markdown'

// 库通过 window.katex 渲染公式
;(window as unknown as { katex: typeof katex }).katex = katex

/**
 * 实时编辑（类似 Obsidian 的 Live Preview）：光标所在的块显示 Markdown 源码，
 * 其余部分渲染成标题、粗体、公式、表格、图片等。文档内容始终是原始 Markdown，不会被改写。
 */
export function LiveEditor({ docId, value, onChange }: { docId: string; value: string; onChange(v: string): void }) {
  useEffect(() => { void initHighlighter() }, [])

  const extensions = useMemo(
    () => [
      markdown({ extensions: [GFM] }),
      EditorView.lineWrapping,
      collapseOnSelectionFacet.of(true),
      mouseSelectingField,
      livePreviewPlugin,
      markdownStylePlugin,
      editorTheme,
      mathPlugin,
      blockMathField,
      liveExtras,
      tableEditorPlugin(),
      codeBlockField({ copyButton: true }),
      imageField({ basePath: `yi-asset://doc/${encodeURIComponent(docId)}` }),
      linkPlugin({ openInNewTab: true }),
      // 库要求：拖选期间暂停折叠，避免选区跳动
      EditorView.domEventHandlers({
        mousedown: (_e, view) => {
          view.dispatch({ effects: setMouseSelecting.of(true) })
          document.addEventListener('mouseup', () => requestAnimationFrame(() => view.dispatch({ effects: setMouseSelecting.of(false) })), { once: true })
          return false
        }
      })
    ],
    [docId]
  )

  return (
    <CodeMirror
      value={value}
      height="100%"
      className="yi-editor yi-live h-full"
      theme="none"
      basicSetup={{ lineNumbers: false, foldGutter: false, highlightActiveLine: false, highlightActiveLineGutter: false, syntaxHighlighting: false }}
      extensions={extensions}
      onChange={onChange}
    />
  )
}
