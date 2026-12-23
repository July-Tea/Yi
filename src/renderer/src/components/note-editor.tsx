/** 笔记的编辑器：一直是同一个，排好版直接写；外面来的改动（AI、放进来的引文）只动变了的那一截，光标不乱跳。 */
import { useEffect, useRef, type RefObject } from 'react'
import { Annotation, EditorState } from '@codemirror/state'
import { EditorView, keymap, placeholder } from '@codemirror/view'
import { defaultKeymap, history, historyKeymap } from '@codemirror/commands'
import { markdown, markdownLanguage } from '@codemirror/lang-markdown'
import { livePreview, markFresh, setDraft } from '@/lib/note-live'
import { inlineMath } from '@/lib/markdown-math'
import { sourceHighlight } from '@/lib/source-theme'
import { placeEdit } from '@shared/notes'
import { rememberCursor, setNotes, type Note } from '@/lib/notes'

const outside = Annotation.define<boolean>()

/** 两份文字变了的那一截。 */
export function changed(a: string, b: string) {
  let from = 0
  while (from < a.length && from < b.length && a[from] === b[from]) from++
  let end = 0
  while (end < a.length - from && end < b.length - from && a[a.length - 1 - end] === b[b.length - 1 - end]) end++
  return { from, to: a.length - end, insert: b.slice(from, b.length - end) }
}

/** ⌘B、⌘I：给选中的字加上或去掉记号。 */
const wrap = (mark: string) => (view: EditorView) => {
  const { from, to } = view.state.selection.main
  const n = mark.length
  const { doc } = view.state
  const on = doc.sliceString(from - n, from) === mark && doc.sliceString(to, to + n) === mark
  view.dispatch(on
    ? { changes: [{ from: from - n, to: from }, { from: to, to: to + n }], selection: { anchor: from - n, head: to - n } }
    : { changes: [{ from, insert: mark }, { from: to, insert: mark }], selection: { anchor: from + n, head: to + n } })
  return true
}

export function NoteEditor({ docId, note, scroller, view: handle, onLink, onSelect }: {
  docId: string
  note: Note
  scroller: RefObject<HTMLElement | null>
  view: RefObject<EditorView | null>
  onLink(href: string, text: string): void
  /** 选中了一段（松手以后）；null 是没有选中 */
  onSelect(range: { from: number; to: number } | null): void
}) {
  const host = useRef<HTMLDivElement>(null)
  const latest = useRef({ onLink, onSelect })
  latest.current = { onLink, onSelect }
  const seen = useRef({ ai: note.ai, reveal: note.reveal?.n })

  useEffect(() => {
    let pressed = false
    const tell = (v: EditorView) => { const { from, to, empty } = v.state.selection.main; latest.current.onSelect(empty || pressed ? null : { from, to }) }
    const view = new EditorView({
      parent: host.current!,
      state: EditorState.create({
        doc: note.text,
        extensions: [
          history(),
          markdown({ base: markdownLanguage, extensions: [inlineMath] }),
          keymap.of([{ key: 'Mod-b', run: wrap('**') }, { key: 'Mod-i', run: wrap('*') }, { key: 'Escape', run: (v) => { v.contentDOM.blur(); return true } }, ...defaultKeymap, ...historyKeymap]),
          EditorView.lineWrapping, sourceHighlight, livePreview(docId), placeholder('开始写'),
          EditorView.contentAttributes.of({ 'aria-label': '笔记', spellcheck: 'false' }),
          EditorView.domEventHandlers({
            mousedown: (e) => {
              const link = (e.target as Element).closest<HTMLElement>('.yi-note-link')
              if (!link || e.button || e.altKey) return false
              e.preventDefault() // 点链接是去那里；要改链接文字，用方向键或按住 ⌥ 点
              latest.current.onLink(link.dataset.href ?? '', link.textContent ?? '')
              return true
            }
          }),
          EditorView.updateListener.of((u) => {
            if (u.docChanged && !u.transactions.some((t) => t.annotation(outside))) setNotes(docId, u.state.doc.toString())
            if (u.view.hasFocus && (u.selectionSet || u.docChanged || u.focusChanged)) rememberCursor(docId, u.state.selection.main.head)
            if (u.selectionSet || u.docChanged) tell(u.view)
          })
        ]
      })
    })
    handle.current = view
    const down = () => { pressed = true }
    const up = () => { if (pressed) { pressed = false; setTimeout(() => { if (view.dom.isConnected) tell(view) }, 10) } }
    view.dom.addEventListener('pointerdown', down, true)
    window.addEventListener('pointerup', up, true)
    return () => { window.removeEventListener('pointerup', up, true); view.destroy(); handle.current = null }
  }, [docId])

  useEffect(() => {
    const view = handle.current
    if (!view) return
    const byAi = note.ai !== seen.current.ai
    seen.current.ai = note.ai
    const old = view.state.doc.toString()
    if (old !== note.text) {
      const c = changed(old, note.text)
      view.dispatch({ changes: c, annotations: outside.of(true), effects: byAi ? markFresh.of({ from: c.from, to: c.from + c.insert.length }) : [] })
    }
    if (note.base === undefined) view.dispatch({ effects: markFresh.of(null) })
    if (note.reveal && note.reveal.n !== seen.current.reveal) {
      seen.current.reveal = note.reveal.n
      view.dispatch({ effects: EditorView.scrollIntoView(Math.min(note.reveal.at, view.state.doc.length), { y: 'center' }) })
    }
  }, [note.text, note.ai, note.base, note.reveal])

  // AI 边写边显示；人停在末尾附近时跟着往下滚
  const following = useRef(true)
  useEffect(() => {
    const view = handle.current
    if (!view) return
    const { draft } = note
    if (!draft) { following.current = true; view.dispatch({ effects: setDraft.of(null) }); return }
    // 要写到哪里和真正落笔时用同一套算法，写完那一刻不挪地方
    const spot = placeEdit(note.text, draft)
    const at = draft.type === 'append' || 'error' in spot ? -1 : spot.from
    const range = at >= 0 && !('error' in spot) ? { from: at, to: spot.to, above: draft.type === 'before' } : { from: note.text.length, to: note.text.length }
    const box = scroller.current
    const first = !view.dom.querySelector('[data-note-draft]')
    if (box && !first) following.current = box.scrollHeight - box.scrollTop - box.clientHeight < 160
    view.dispatch({ effects: setDraft.of({ text: draft.text, ...range }) })
    if (first && at >= 0) view.dispatch({ effects: EditorView.scrollIntoView(range.to, { y: 'center' }) })
    else if (box && at < 0 && following.current) requestAnimationFrame(() => { box.scrollTop = box.scrollHeight })
  }, [note.draft])

  return <div ref={host} className="yi-note-editor reading yi-note max-w-none" data-note="" />
}
