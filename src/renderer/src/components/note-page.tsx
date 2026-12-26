/** 笔记页：和论文并排的一篇文档。你直接写，AI 也直接写在同一页上；底下一行说要它做什么。 */
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { ArrowUp, History, Loader2, Maximize2, Minimize2, Square, X } from 'lucide-react'
import { toast } from 'sonner'
import { redo, undo } from '@codemirror/commands'
import { EditorView } from '@codemirror/view'
import { Markdown, readingLang } from '@/components/markdown'
import type { ArrangeActions } from '@/components/arrange-layer'
import { NoteArrange } from '@/components/note-arrange'
import { CiteCard } from '@/components/cite'
import { NoteEditor } from '@/components/note-editor'
import { Button } from '@/components/ui/button'
import { NoteExportMenu } from '@/components/export-menu'
import { Lightbox } from '@/components/lightbox'
import { blockAt } from '@/components/note-block'
import { noteBlocks } from '@shared/note-blocks'
import { NoteMenu } from '@/components/note-menu'
import { NoteHistory } from '@/components/note-history'
import { askFrom, useChatState } from '@/components/chat-panel'
import { cleanNotes, flushNotes, hasCursor, keepAi, undoAi, useNote } from '@/lib/notes'
import { copyText } from '@/lib/copy'
import { imagesIn, insertImages, insertWidgets, widgetsIn } from '@/lib/note-insert'
import { exportNote } from '@/lib/export'
import { Outline, OutlineButton, sourceHeadings, usePinned } from '@/components/outline'
import { cn } from '@/lib/utils'

/** 选中笔记里的一段之后能让 AI 做的事 */
const REWORK = [
  ['改写', '把选中的这段改写得更清楚，意思不变。'],
  ['展开', '把选中的这段展开写，补上论文里的依据和出处。'],
  ['精简', '把选中的这段精简，只留要点。'],
  ['核实', '对照论文核实选中的这段：说得不对或没有依据的地方直接改正，补上出处；都对就不用改，告诉我一声。']
] as const

export interface NotePageProps {
  docId: string
  title: string
  file: string
  text: string | null
  /** 旁边的论文正显示译文时才有 */
  translated?: string
  /** 铺满整个阅读区 */
  full: boolean
  onFull(full: boolean): void
  /** 笔记里的链接：#quote 原话、#page-3 页码、#mark-… 批注 */
  onLink(link: HTMLAnchorElement): void
  /** AI 没写成：到「研究」里看原因 */
  onTrouble(): void
}

export function NotePage({ docId, title, file, text, translated, full, onFull, onLink, onTrouble }: NotePageProps) {
  const note = useNote(docId)
  const chat = useChatState(docId, 'ask')
  const [wish, setWish] = useState('')
  const [writing, setWriting] = useState(false)
  const [picked, setPicked] = useState<{ from: number; to: number } | null>(null)
  /** 附在要求上的那一段 */
  const [quote, setQuote] = useState<{ text: string; from: number } | null>(null)
  /** AI 这一轮只回答、没动笔记：把话放在输入框上面 */
  const [said, setSaid] = useState<string | null>(null)
  const [past, setPast] = useState(false)
  const [viewing, setViewing] = useState<{ src: string } | null>(null)
  const scroller = useRef<HTMLDivElement>(null)
  const view = useRef<EditorView | null>(null)
  const input = useRef<HTMLTextAreaElement>(null)
  const latest = useRef({ ai: 0, reply: '' })
  latest.current = { ai: note?.ai ?? 0, reply: [...chat.msgs].reverse().find((m) => m.role === 'agent')?.text ?? '' }
  const body = useRef<HTMLDivElement>(null)
  const toc = usePinned('note-toc', 'yi.noteOutline', body)
  const layout = useRef<ArrangeActions | null>(null)
  // 拖完一段、焦点不在哪个框里时，⌘Z 撤的是笔记，不是旁边的论文
  useEffect(() => {
    let mine = false
    const press = (e: PointerEvent) => { mine = !!(e.target as Element).closest?.('[data-note-page]') }
    const key = (e: KeyboardEvent) => {
      if (!mine || !view.current || !(e.metaKey || e.ctrlKey) || e.altKey || e.key.toLowerCase() !== 'z') return
      const at = document.activeElement
      if (at instanceof HTMLElement && (at.isContentEditable || at.closest('input, textarea, [role="menu"], [role="dialog"]'))) return
      e.preventDefault()
      e.stopImmediatePropagation()
      ;(e.shiftKey ? redo : undo)(view.current)
    }
    document.addEventListener('pointerdown', press, true)
    window.addEventListener('keydown', key, true)
    return () => { document.removeEventListener('pointerdown', press, true); window.removeEventListener('keydown', key, true) }
  }, [])
  const titled = useMemo(() => sourceHeadings(note?.text ?? '').length > 0, [note?.text])
  if (note === null) return null

  const write = async (message: string, picked?: { text: string; from: number }) => {
    if (text === null || chat.busy) return
    // 光标和选区一起给：AI 才知道「这里」是哪里。附上那一段之后又改过笔记，就按原话重新找
    const from = picked ? (note.text.startsWith(picked.text, picked.from) ? picked.from : note.text.indexOf(picked.text)) : hasCursor(docId) ? view.current?.state.selection.main.head ?? -1 : -1
    const seen = { text: note.text, ...(from >= 0 ? { from, to: from + (picked?.text.length ?? 0) } : {}) }
    const wrote = latest.current.ai
    setSaid(null)
    setWish('')
    setQuote(null)
    setPicked(null)
    setPast(false)
    keepAi(docId)
    flushNotes(docId) // AI 读到的要是眼前这份
    setWriting(true)
    const ok = await askFrom(docId, file, text, message, 'ask', picked?.text, seen, translated)
    if (!ok) onTrouble()
    else if (latest.current.ai === wrote) setSaid(latest.current.reply || null)
    setWriting(false)
  }
  const pickedText = () => ({ text: picked && view.current ? view.current.state.sliceDoc(picked.from, picked.to) : '', from: picked?.from ?? 0 })
  const follow = (href: string, label: string) => {
    if (/^https?:/.test(href)) { window.open(href, '_blank'); return }
    const a = document.createElement('a')
    a.setAttribute('href', href)
    a.textContent = label
    onLink(a)
  }
  /** 拖进来的是图片：归笔记管。别的（PDF）照旧交给外面导入 */
  const ours = (e: React.DragEvent) => {
    const list = [...e.dataTransfer.items]
    if (past || !list.some((i) => i.kind === 'file' && (i.type.startsWith('image/') || i.type === 'text/html'))) return false
    e.preventDefault()
    e.stopPropagation()
    return true
  }
  const empty = !note.text.trim() && !note.draft
  const busy = writing && chat.busy

  return (
    <aside
      data-note-page="" aria-label="笔记" onPaste={(e) => e.stopPropagation()} onDragEnter={ours} onDragOver={ours} onDragLeave={ours}
      onDrop={(e) => {
        if (!ours(e) || e.nativeEvent.defaultPrevented && (e.target as Element).closest('.cm-content')) return
        // 没拖到字上：放在末尾
        const v = view.current
        if (v) { v.dispatch({ selection: { anchor: v.state.doc.length } }); void insertImages(v, docId, imagesIn(e.dataTransfer)); void insertWidgets(v, docId, widgetsIn(e.dataTransfer)) }
      }}
      className="yi-paper bg-background relative flex h-full w-full min-w-0 flex-col">
      <div className="flex h-10 shrink-0 items-center gap-0.5 border-b pr-2 pl-4 select-none">
        <h2 className="text-sm font-medium">笔记</h2>
        <span className="flex-1" />
        {!empty && <>
          <Button size="icon" variant="ghost" className="size-7" aria-label="历史版本" onClick={() => { flushNotes(docId); setPicked(null); setPast(true) }}><History className="size-3.5" /></Button>
          <NoteExportMenu onCopy={() => void copyText(docId, cleanNotes(note.text)).then(() => toast.success('已复制笔记'), () => toast.error('复制失败'))} onSave={() => void exportNote(docId, cleanNotes(note.text))} />
        </>}
        <Button size="icon" variant="ghost" className="size-7" aria-label={full ? '和论文并排' : '铺满'} aria-pressed={full} onClick={() => onFull(!full)}>{full ? <Minimize2 className="size-3.5" /> : <Maximize2 className="size-3.5" />}</Button>
        {titled && <OutlineButton label="笔记目录" toc={toc} />}
      </div>

      {past && <NoteHistory docId={docId} now={note.text} onClose={() => setPast(false)} />}
      <div ref={body} className="relative flex min-h-0 flex-1 overflow-clip">
      {titled && !past && <Outline key={docId} label="笔记目录" root={scroller} pinned={toc.mounted} source={note.text} onMove={busy || note.draft ? undefined : (from, before) => {
        const spans = noteBlocks(note.text)
        const row = (at: number) => spans.findIndex((s) => at >= s.from && at < s.to)
        layout.current?.section(row(from), before === null ? null : row(before))
      }} />}
      <div className="relative min-w-0 flex-1">
        <div ref={scroller} className="h-full overflow-auto overscroll-contain" onMouseDown={(e) => {
          // 点在文字下面的空白处：光标放到末尾
          if (e.target !== e.currentTarget && !(e.target as Element).hasAttribute('data-note-sheet')) return
          const v = view.current
          if (!v || e.button) return
          e.preventDefault()
          // 末尾是表格、图片：在它下面另起一行，不是点进去改它
          const last = v.contentDOM.lastElementChild
          const block = last && blockAt(last)
          if (block) return block.api.leave(1)
          v.dispatch({ selection: { anchor: v.state.doc.length } })
          v.focus()
        }}>
          <NoteMenu docId={docId} view={view} layout={layout} onAsk={(text, from) => { setQuote({ text, from }); requestAnimationFrame(() => input.current?.focus()) }} onView={(src) => setViewing({ src })}>
            <div data-note-sheet="" className="yi-note-sheet min-h-full" lang={readingLang(note.text)}>
              <NoteEditor key={docId} docId={docId} note={note} scroller={scroller} view={view} onLink={follow} onView={(src) => setViewing({ src })} onSelect={setPicked} />
            </div>
          </NoteMenu>
        </div>
        {!past && <NoteArrange view={view} scroller={scroller} text={note.text} disabled={busy || !!note.draft} actions={layout} />}
        {!past && <CiteCard docId={docId} view={view} scroller={scroller} disabled={busy || !!note.draft} onGo={follow} />}
        {picked && !busy && (
          <Rework view={view} range={picked} scroller={scroller} disabled={chat.busy} onPick={(message) => void write(message, pickedText())} onAsk={() => { setQuote(pickedText()); setPicked(null); requestAnimationFrame(() => input.current?.focus()) }} />
        )}
      </div>
      </div>

      <div className="shrink-0 px-4 pb-4">
        <div className="mx-auto max-w-[40rem]">
          {note.base !== undefined && !busy && (
            <div className="text-muted-foreground mb-1.5 flex h-7 items-center gap-1 pl-2.5 text-xs">
              <span className="yi-note-fresh mr-auto rounded px-1.5 py-0.5">AI 改过的地方</span>
              <Button size="xs" variant="ghost" onClick={() => undoAi(docId)}>撤销</Button>
              <Button size="xs" variant="ghost" onClick={() => keepAi(docId)}>留下</Button>
            </div>
          )}
          {said && !busy && (
            <div role="status" className="bg-card mb-2 flex items-start gap-1 rounded-xl border py-2 pr-1.5 pl-3.5 shadow-sm">
              <div className="max-h-56 min-w-0 flex-1 overflow-auto text-sm" onClickCapture={(e) => { const a = (e.target as Element).closest('a'); if (a?.getAttribute('href')?.startsWith('#')) { e.preventDefault(); e.stopPropagation(); onLink(a) } }}>
                <Markdown docId={docId} className="yi-note yi-said max-w-none">{said}</Markdown>
              </div>
              <Button size="icon-xs" variant="ghost" className="text-muted-foreground" aria-label="收起回答" onClick={() => setSaid(null)}><X /></Button>
            </div>
          )}
          <form className="bg-card rounded-xl border p-1.5 shadow-sm" onSubmit={(e) => { e.preventDefault(); if (wish.trim()) void write(wish.trim(), quote ?? undefined) }}>
            {quote && (
              <div className="bg-muted/60 mb-1 flex items-start gap-1 rounded-md py-1 pr-1 pl-2.5 text-xs">
                <span className="line-clamp-2 min-w-0 flex-1 break-words">{quote.text}</span>
                <Button type="button" size="icon-xs" variant="ghost" className="size-5" aria-label="不带这一段" onClick={() => setQuote(null)}><X /></Button>
              </div>
            )}
            {busy ? (
              <div className="text-muted-foreground flex h-8 items-center gap-2 pr-0.5 pl-2 text-sm">
                <Loader2 className="size-3.5 shrink-0 animate-spin" />
                <span className="min-w-0 flex-1 truncate">{note.draft ? 'AI 正在写' : chat.doing || 'AI 正在看论文'}</span>
                <Button type="button" size="icon-xs" variant="ghost" aria-label="停止" onClick={() => void window.yi.chat.cancel(docId, 'ask')}><Square /></Button>
              </div>
            ) : (
              <div className="flex items-end gap-1">
                <textarea
                  ref={input} rows={1} value={wish} aria-label="让 AI 改笔记" placeholder={quote ? '这一段怎么改' : '让 AI 写、改，或者问它'} onChange={(e) => setWish(e.target.value)}
                  onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); e.currentTarget.form!.requestSubmit() } }}
                  className="placeholder:text-muted-foreground field-sizing-content max-h-40 min-h-8 min-w-0 flex-1 resize-none bg-transparent px-2 py-1.5 text-sm leading-5 outline-none"
                />
                <Button type="submit" size="icon-xs" className="mb-1 rounded-full" aria-label="发给 AI" disabled={!wish.trim() || chat.busy || text === null}><ArrowUp /></Button>
              </div>
            )}
          </form>
        </div>
      </div>
    <Lightbox root={scroller} enabled={false} view={viewing} />
    </aside>
  )
}

/** 选中一段后浮在上方的几个动作。 */
function Rework({ view, range, scroller, disabled, onPick, onAsk }: { view: React.RefObject<EditorView | null>; range: { from: number; to: number }; scroller: React.RefObject<HTMLElement | null>; disabled: boolean; onPick(message: string): void; onAsk(): void }) {
  const el = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const [box, node] = [scroller.current, el.current]
    if (!box || !node) return
    const place = () => {
      const v = view.current
      const a = v?.coordsAtPos(range.from, 1)
      const b = v?.coordsAtPos(range.to, -1)
      const frame = box.getBoundingClientRect()
      if (!a || !b || b.bottom < frame.top || a.top > frame.bottom) { node.style.visibility = 'hidden'; return }
      const above = a.top - frame.top - node.offsetHeight - 6
      const y = above >= 4 ? above : Math.min(b.bottom - frame.top + 6, frame.height - node.offsetHeight - 4)
      const x = Math.max(8, Math.min(a.left - frame.left, frame.width - node.offsetWidth - 8))
      node.style.transform = `translate(${Math.round(x)}px, ${Math.round(y)}px)`
      node.style.visibility = ''
    }
    place()
    box.addEventListener('scroll', place, { passive: true })
    const size = new ResizeObserver(place)
    size.observe(box)
    return () => { box.removeEventListener('scroll', place); size.disconnect() }
  }, [range, scroller, view])
  return (
    <div ref={el} role="toolbar" aria-label="改这一段" className="bg-popover absolute top-0 left-0 z-10 flex items-center rounded-lg border p-0.5 shadow-md select-none" onMouseDown={(e) => e.preventDefault()}>
      {REWORK.map(([label, message]) => <Button key={label} size="xs" variant="ghost" disabled={disabled} onClick={() => onPick(message)}>{label}</Button>)}
      <span className="bg-border mx-0.5 h-4 w-px" />
      <Button size="xs" variant="ghost" disabled={disabled} onClick={onAsk}>让 AI 改…</Button>
    </div>
  )
}
