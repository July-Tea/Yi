/** 笔记的编辑器：一直是同一个，排好版直接写；外面来的改动（AI、放进来的引文）只动变了的那一截，光标不乱跳。 */
import { useEffect, useRef, type RefObject } from 'react'
import { Annotation, EditorState } from '@codemirror/state'
import { EditorView, keymap, placeholder } from '@codemirror/view'
import { defaultKeymap, history, historyKeymap } from '@codemirror/commands'
import { markdown, markdownLanguage } from '@codemirror/lang-markdown'
import { flashNote, livePreview, markFresh, setDraft } from '@/lib/note-live'
import { changed } from '@/lib/changed'
import { imagesIn, insertImages, insertWidgets, takePaste, widgetsIn } from '@/lib/note-insert'
import { indentItems } from '@shared/note-blocks'
import { inlineMath } from '@/lib/markdown-math'
import { sourceHighlight } from '@/lib/source-theme'
import { placeEdit } from '@shared/notes'
import { rememberCursor, setNotes, type Note } from '@/lib/notes'

const outside = Annotation.define<boolean>()

/** ⌘B、⌘I：给选中的字加上或去掉记号。 */
/** 列表里按 Tab 进一级、⇧Tab 退一级；不在列表里时 Tab 照常（移走焦点） */
const indent = (dir: 1 | -1) => (view: EditorView): boolean => {
  const { doc, selection: { main } } = view.state
  const text = doc.toString()
  const next = indentItems(text.split('\n'), doc.lineAt(main.from).number - 1, doc.lineAt(main.to).number - 1, dir)
  if (!next) return false
  const c = changed(text, next.join('\n'))
  if (c.from !== c.to || c.insert) {
    // 光标留在原来那个字前面
    const spot = (pos: number) => { const l = doc.lineAt(pos); return next.slice(0, l.number - 1).reduce((n, x) => n + x.length + 1, 0) + Math.max(0, next[l.number - 1].length - (l.to - pos)) }
    view.dispatch({ changes: c, selection: { anchor: spot(main.anchor), head: spot(main.head) }, userEvent: 'input.indent' })
  }
  return true
}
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

/**
 * 光标在紧挨着表格、图片的空行上，马上要打字：先空开一行，不然写的字会被 Markdown 算成表格的一行、图片的同一段。
 * 自己接着写表格（打竖线）的不管。
 */
function stepAway(view: EditorView, first: string): boolean {
  const { state } = view
  const { head, empty } = state.selection.main
  const line = state.doc.lineAt(head)
  if (!empty || line.length || line.number < 2 || first === '|') return false
  if (!/^\s*(?:\|.*|<!--.*-->|!\[[^\]]*\]\([^)]*\))\s*$/.test(state.doc.line(line.number - 1).text)) return false
  const more = line.number < state.doc.lines && state.doc.line(line.number + 1).length > 0
  view.dispatch({ changes: { from: head, insert: more ? '\n\n' : '\n' }, selection: { anchor: head + 1 }, userEvent: 'input.type' })
  return true
}

export function NoteEditor({ docId, note, scroller, view: handle, onLink, onView, onSelect }: {
  docId: string
  note: Note
  scroller: RefObject<HTMLElement | null>
  view: RefObject<EditorView | null>
  onLink(href: string, text: string): void
  onView(src: string): void
  /** 选中了一段（松手以后）；null 是没有选中 */
  onSelect(range: { from: number; to: number } | null): void
}) {
  const host = useRef<HTMLDivElement>(null)
  const latest = useRef({ onLink, onView, onSelect })
  latest.current = { onLink, onView, onSelect }
  const seen = useRef({ ai: note.ai, reveal: note.reveal && Date.now() - note.reveal.when > 5000 ? note.reveal.n : undefined /* 刚打开笔记就是为了看那一段 */ })

  useEffect(() => {
    let pressed = false
    const tell = (v: EditorView) => { const { from, to, empty } = v.state.selection.main; latest.current.onSelect(empty || pressed ? null : { from, to }) }
    const live = livePreview({ docId, onLink: (href, text) => latest.current.onLink(href, text), onView: (src) => latest.current.onView(src) })
    const view = new EditorView({
      parent: host.current!,
      state: EditorState.create({
        doc: note.text,
        extensions: [
          history(),
          markdown({ base: markdownLanguage, extensions: [inlineMath, /* 脚注的 [^1]…[^2] 不是上标，[^1]: 也不是链接定义 */ { remove: ['Superscript', 'LinkReference'] }] }),
          keymap.of([{ key: 'Tab', run: indent(1), shift: indent(-1) }, { key: 'Mod-b', run: wrap('**') }, { key: 'Mod-i', run: wrap('*') }, { key: 'Escape', run: (v) => { v.contentDOM.blur(); return true } }, ...defaultKeymap, ...historyKeymap]),
          EditorView.lineWrapping, sourceHighlight, live, placeholder('开始写'),
          EditorView.contentAttributes.of({ 'aria-label': '笔记', spellcheck: 'false' }),
          EditorView.inputHandler.of((v, _from, _to, text) => {
            if (v.composing || !stepAway(v, text[0])) return false
            v.dispatch(v.state.replaceSelection(text), { userEvent: 'input.type' })
            return true
          }),
          EditorView.domEventHandlers({
            // 输入法一开始拼字就不能再动别处了，所以在按键时先挪好
            keydown: (e, v) => { if (e.keyCode === 229 && !v.composing) stepAway(v, ''); return false },
            paste: (e, v) => {
              const data = e.clipboardData
              if (!data || !takePaste(v, docId, { text: data.getData('text/plain'), html: data.getData('text/html'), files: imagesIn(data) })) return false
              e.preventDefault()
              return true
            },
            drop: (e, v) => {
              const files = imagesIn(e.dataTransfer)
              const widgets = widgetsIn(e.dataTransfer)
              if (!files.length && !widgets.length) return false
              e.preventDefault()
              const at = v.posAtCoords({ x: e.clientX, y: e.clientY })
              if (at !== null) { v.dispatch({ selection: { anchor: at } }); rememberCursor(docId, at) }
              void insertImages(v, docId, files)
              void insertWidgets(v, docId, widgets)
              return true
            },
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
      const [end, { at, to }] = [view.state.doc.length, note.reveal]
      view.dispatch({ effects: [EditorView.scrollIntoView(Math.min(at, end), { y: 'center' }), ...(to === undefined ? [] : [flashNote.of({ from: Math.min(at, end), to: Math.min(to, end) })])] })
      if (to !== undefined) window.setTimeout(() => { if (view.dom.isConnected) view.dispatch({ effects: flashNote.of(null) }) }, 2300)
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
