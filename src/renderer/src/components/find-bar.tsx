/** 文档内查找（⌘F）：在当前页面显示的文字里高亮匹配；纯源码编辑器按全文查找（它只渲染可见行）。 */
import { useCallback, useEffect, useRef, useState, type RefObject } from 'react'
import { EditorView } from '@codemirror/view'
import { ChevronDown, ChevronUp, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'

/** 不参与查找：段号与按钮、公式的隐藏副本、PDF 页面（只渲染了附近几页）。 */
const SKIP = '.select-none, button, .katex-mathml, .react-pdf__Document'

const indexes = (text: string, needle: string) => {
  const hay = text.toLowerCase()
  const key = needle.toLowerCase()
  const out: number[] = []
  for (let i = hay.indexOf(key); key && i >= 0; i = hay.indexOf(key, i + key.length)) out.push(i)
  return out
}

function domRanges(root: HTMLElement, needle: string): Range[] {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, { acceptNode: (n) => (n.parentElement?.closest(SKIP) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT) })
  const nodes: { node: Text; start: number }[] = []
  let text = ''
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    nodes.push({ node: n as Text, start: text.length })
    text += (n as Text).data
  }
  let k = 0
  const locate = (at: number, end: boolean) => {
    while (k > 0 && nodes[k].start > at) k--
    while (k < nodes.length - 1 && (end ? nodes[k + 1].start < at : nodes[k + 1].start <= at)) k++
    return [nodes[k].node, at - nodes[k].start] as const
  }
  return indexes(text, needle).map((i) => {
    const r = document.createRange()
    r.setStart(...locate(i, false))
    r.setEnd(...locate(i + needle.length, true))
    return r
  })
}

/** 整篇是一个 CodeMirror 的源码模式。 */
const sourceView = (root: HTMLElement) => {
  const el = root.querySelector<HTMLElement>('.yi-editor:not(.yi-row-cm) .cm-editor')
  return el ? EditorView.findFromDOM(el) : null
}

export function FindBar({ root, focusKey, onClose }: { root: RefObject<HTMLDivElement | null>; focusKey: number; onClose(): void }) {
  const [query, setQuery] = useState('')
  const [at, setAt] = useState(0)
  const [count, setCount] = useState(0)
  const [version, setVersion] = useState(0) // 页面内容变了
  const input = useRef<HTMLInputElement>(null)
  const hits = useRef<Range[] | number[]>([])
  const jump = useRef(false)

  useEffect(() => input.current?.select(), [focusKey])
  useEffect(() => {
    const el = root.current
    if (!el) return
    let timer = 0
    const observer = new MutationObserver(() => { window.clearTimeout(timer); timer = window.setTimeout(() => setVersion((v) => v + 1), 150) })
    observer.observe(el, { childList: true, subtree: true, characterData: true })
    return () => { window.clearTimeout(timer); observer.disconnect() }
  }, [root])

  const reveal = useCallback((i: number) => {
    const el = root.current
    const hit = hits.current[i]
    if (!el || hit === undefined) return
    if (typeof hit === 'number') {
      const view = sourceView(el)
      view?.dispatch({ selection: { anchor: hit, head: hit + query.length }, effects: EditorView.scrollIntoView(hit, { y: 'center' }) })
    } else {
      CSS.highlights.set('yi-find-now', new Highlight(hit))
      hit.startContainer.parentElement?.scrollIntoView({ block: 'center' })
    }
  }, [root, query])

  useEffect(() => {
    const el = root.current
    if (!el) return
    const view = sourceView(el)
    hits.current = view ? indexes(view.state.doc.toString(), query) : domRanges(el, query)
    CSS.highlights.delete('yi-find-now')
    CSS.highlights.delete('yi-find')
    if (!view) CSS.highlights.set('yi-find', new Highlight(...(hits.current as Range[])))
    setCount(hits.current.length)
    const i = jump.current ? 0 : Math.min(at, Math.max(0, hits.current.length - 1))
    setAt(i)
    // 只在用户改关键词时滚动；页面自己变化时原地更新高亮
    if (jump.current) reveal(i)
    else if (!view && hits.current[i]) CSS.highlights.set('yi-find-now', new Highlight(hits.current[i] as Range))
    jump.current = false
  }, [query, version, root])

  useEffect(() => () => { CSS.highlights.delete('yi-find'); CSS.highlights.delete('yi-find-now') }, [])

  const step = (d: number) => {
    if (!count) return
    const i = (at + d + count) % count
    setAt(i)
    reveal(i)
  }

  return (
    <div className="bg-popover absolute top-2 right-4 z-30 flex items-center gap-1 rounded-md border p-1 shadow-md">
      <Input
        ref={input} autoFocus value={query} placeholder="在文档中查找" aria-label="在文档中查找" className="h-7 w-52 text-sm"
        onChange={(e) => { jump.current = true; setQuery(e.target.value) }}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing) return
          if (e.key === 'Enter') { e.preventDefault(); step(e.shiftKey ? -1 : 1) }
          if (e.key === 'Escape') { e.preventDefault(); onClose() }
        }}
      />
      <span className="text-muted-foreground w-14 text-center text-xs tabular-nums">{query ? `${count ? at + 1 : 0}/${count}` : ''}</span>
      <Button size="icon" variant="ghost" className="size-7" aria-label="上一个" disabled={!count} onClick={() => step(-1)}><ChevronUp /></Button>
      <Button size="icon" variant="ghost" className="size-7" aria-label="下一个" disabled={!count} onClick={() => step(1)}><ChevronDown /></Button>
      <Button size="icon" variant="ghost" className="size-7" aria-label="关闭查找" onClick={onClose}><X /></Button>
    </div>
  )
}
