/** 划一处之后就地出来的两张小纸条：问 AI、记笔记。看完就关，不打开侧栏。 */
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { ArrowUp, ChevronDown, Loader2, MessageSquareText, NotebookPen, PanelRight, RotateCcw, Sparkles, Square, X } from 'lucide-react'
import { noteSections, sectionNear } from '@shared/notes'
import { Markdown } from '@/components/markdown'
import { Button } from '@/components/ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { errorText, useMarks, type Draft } from '@/lib/marks'
import { flushNotes, hasCursor, placeOf, useNote, type NotePlace } from '@/lib/notes'
import { useNotesOpen } from '@/lib/note-page'
import { answered, ask, quick, stopQuick, type Anchor, type Ask } from '@/lib/quick'
import { cn } from '@/lib/utils'

const CARD = 'bg-popover flex max-h-(--room) flex-col rounded-xl border shadow-lg'
const CHIPS = [['讲明白些', '用更直白的话讲明白这一处。'], ['为什么', '为什么会这样？给出论文里的依据。'], ['举个例子', '举个具体的例子说明这一处。']] as const
/** 问到一半、写到一半关掉的，再打开还在 */
const unsent = new Map<string, string>()

export function AskCard({ docId, item, draftNow, onQuote, onClose, onNote, onKeep, onCarry, onTyping }: {
  docId: string
  item: Ask
  draftNow(): Draft
  /** 点了回答里的出处 */
  onQuote(quote: string): void
  onClose(): void
  onNote(): void
  onKeep(): void
  onCarry(): void
  /** 框里有没发出的字：点到别处先不收 */
  onTyping(has: boolean): void
}) {
  const [text, setText] = useState(() => unsent.get(item.key) ?? '')
  const box = useRef<HTMLTextAreaElement>(null)
  const list = useRef<HTMLDivElement>(null)
  const last = item.turns.at(-1)
  const busy = last?.state === 'busy'
  const write = (v: string) => { setText(v); if (v.trim()) unsent.set(item.key, v); else unsent.delete(item.key); onTyping(!!v.trim()) }
  useEffect(() => { box.current?.focus({ preventScroll: true }); onTyping(!!text.trim()) }, [])
  // 答着的时候跟到底，往上翻了就不抢
  const stuck = useRef(true)
  useLayoutEffect(() => { const el = list.current; if (el && stuck.current) el.scrollTop = el.scrollHeight }, [last?.a])
  const send = (q: string) => { if (!q.trim() || busy) return; stuck.current = item.turns.length > 0; write(''); void ask(docId, item.key, q.trim(), draftNow()) }
  const jump = (e: React.MouseEvent) => {
    const link = (e.target as Element).closest('a[href^="#"]')
    if (!link) return
    e.preventDefault()
    e.stopPropagation()
    onQuote(link.textContent ?? '')
  }
  return (
    <div role="dialog" aria-label="问 AI" data-ask="" className={CARD} style={{ width: 'min(28rem, var(--wide))' }}>
      {last && (
        <div ref={list} className="min-h-0 flex-1 overflow-auto overscroll-contain px-3.5 pt-3 pb-2" onScroll={(e) => { const el = e.currentTarget; stuck.current = el.scrollHeight - el.scrollTop - el.clientHeight < 24 }}>
          <Button size="icon-xs" variant="ghost" className="text-muted-foreground sticky top-0 z-10 float-right -mt-1 -mr-1.5" aria-label="关掉" onClick={onClose}><X /></Button>
          <div className="grid gap-3" onClickCapture={jump}>
            {item.turns.map((t, i) => (
              <div key={i} className="min-w-0">
                <p className="text-sm font-medium break-words whitespace-pre-wrap select-text">{CHIPS.find(([, q]) => q === t.q)?.[0] ?? t.q}</p>
                {t.a && <div className="mt-1 select-text"><Markdown docId={docId} sidebar>{t.a}</Markdown></div>}
                {t.state === 'busy' && !t.a && <p className="text-muted-foreground mt-1 flex h-6 items-center gap-1.5 text-xs"><Loader2 className="size-3 animate-spin motion-reduce:animate-none" />正在看论文</p>}
                {t.state === 'stopped' && <p className="text-muted-foreground mt-1 text-xs">已停止</p>}
                {t.state === 'failed' && (
                  <div role="alert" className="mt-1 text-xs"><span className="text-destructive break-words select-text">{t.error}</span>{i === item.turns.length - 1 && <Button size="xs" variant="ghost" className="ml-1" onClick={() => send(t.q)}><RotateCcw /> 重试</Button>}</div>
                )}
              </div>
            ))}
          </div>
        </div>
      )}
      <div className={cn('shrink-0 p-1.5', last && 'border-t')}>
        <div className="flex items-end gap-1">
          <textarea
            ref={box} rows={1} aria-label={last ? '接着问' : '问这一处'} placeholder={last ? '接着问' : '问这一处'} value={text} onChange={(e) => write(e.target.value)}
            className="placeholder:text-muted-foreground field-sizing-content max-h-32 min-h-7 min-w-0 flex-1 resize-none bg-transparent px-2 py-1 text-sm leading-5 outline-none"
            onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); send(text) } }}
          />
          {busy ? <Button size="icon-xs" variant="ghost" className="mb-0.5" aria-label="停止" onClick={() => stopQuick(docId, item.key)}><Square /></Button>
            : <Button size="icon-xs" className="mb-0.5 rounded-full" aria-label="发出" disabled={!text.trim()} onClick={() => send(text)}><ArrowUp /></Button>}
        </div>
        {!last && <div className="flex flex-wrap gap-1.5 px-1 pt-1.5 pb-0.5">{CHIPS.map(([name, q]) => <Button key={name} size="xs" variant="outline" onClick={() => send(q)}>{name}</Button>)}</div>}
      </div>
      {!busy && answered(item).length > 0 && (
        <div className="flex shrink-0 flex-wrap items-center border-t p-1">
          <Button size="xs" variant="ghost" onClick={onNote}><NotebookPen /> 记进笔记</Button>
          <Button size="xs" variant="ghost" onClick={onKeep}><MessageSquareText /> 留成评论</Button>
          <Button size="xs" variant="ghost" className="ml-auto" onClick={onCarry}><PanelRight /> 到侧栏接着聊</Button>
        </div>
      )}
    </div>
  )
}

export function NoteSlip({ docId, anchor, draftNow, onSave, onClose, onTyping }: { docId: string; anchor: Anchor; draftNow(): Draft; onSave(mine: string, place: NotePlace): void; onClose(): void; onTyping(has: boolean): void }) {
  const note = useNote(docId)
  const marks = useMarks(docId)
  const open = useNotesOpen()
  const draftKey = `${docId}/${anchor.side}/${anchor.pos}/${anchor.quote.length}`
  const [text, setText] = useState(() => unsent.get(draftKey) ?? '')
  const [chosen, setChosen] = useState<number | 'end' | 'cursor' | null>(null)
  const [busy, setBusy] = useState<'brief' | 'link' | null>(null)
  /** 上一次是 AI 拟的：拟的什么、拟之前框里是什么 */
  const [drafted, setDrafted] = useState<{ kind: 'brief' | 'link'; before: string } | null>(null)
  const [error, setError] = useState('')
  const box = useRef<HTMLTextAreaElement>(null)
  const key = useRef('')
  const write = (v: string) => { setText(v); if (v.trim()) unsent.set(draftKey, v); else unsent.delete(draftKey); onTyping(!!v.trim()) }
  useEffect(() => {
    box.current?.focus({ preventScroll: true })
    onTyping(!!text.trim())
    return () => { if (key.current) stopQuick(docId, key.current) } // 关掉了就不用再拟
  }, [])
  const now = note?.text ?? ''
  const sections = noteSections(now)
  // 光标停在笔记里就放光标处；不然接在附近原文以前记的那一节
  const near = sectionNear(now, marks, anchor.pos)
  const cursor = open && hasCursor(docId)
  const place = chosen ?? (cursor ? 'cursor' : near >= 0 ? near : 'end')
  const named = typeof place === 'number' ? sections[place] : undefined
  const save = () => {
    if (busy) return
    unsent.delete(draftKey)
    onSave(text, typeof place === 'number' ? placeOf(sections, place) : place)
  }
  const draft = async (kind: 'brief' | 'link') => {
    if (busy) return
    const before = drafted?.before ?? text
    const mine = text
    key.current = 'quick-' + crypto.randomUUID()
    setBusy(kind); setError(''); onTyping(true)
    flushNotes(docId) // 让它看到眼前这份笔记
    try {
      const { side: _, ...at } = anchor
      const said = await quick(docId, { key: key.current, kind, anchor: at, mine, ...draftNow() }, (t) => setText(t))
      if (!box.current) return
      if (said) { write(said); setDrafted({ kind, before }) } else write(mine)
    } catch (e) { if (box.current) { write(mine); setError(errorText(e)) } }
    key.current = ''
    setBusy(null)
    requestAnimationFrame(() => { const el = box.current; el?.focus({ preventScroll: true }); el?.setSelectionRange(el.value.length, el.value.length) })
  }
  return (
    <div role="dialog" aria-label="记笔记" data-slip="" className={CARD} style={{ width: 'min(27rem, var(--wide))' }}>
      <div className="min-h-0 flex-1 overflow-auto overscroll-contain px-3.5 pt-3 pb-2">
        <textarea
          ref={box} rows={2} aria-label="你的理解" placeholder={busy ? '正在写' : '写一句你的理解。空着就只存原文'} value={text} readOnly={!!busy} aria-busy={!!busy} onChange={(e) => write(e.target.value)}
          className="placeholder:text-muted-foreground field-sizing-content block w-full resize-none bg-transparent text-sm leading-relaxed outline-none"
          onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); save() } }}
        />
        {error && <p role="alert" className="text-destructive mt-1 text-xs break-words select-text">{error}</p>}
        <div className="-ml-1 flex min-h-7 flex-wrap items-center gap-1 pt-1.5">
          {busy ? <><span className="text-muted-foreground ml-1 flex items-center gap-1.5 text-xs"><Loader2 className="size-3 animate-spin motion-reduce:animate-none" />AI 正在写</span><Button size="icon-xs" variant="ghost" aria-label="停止" onClick={() => stopQuick(docId, key.current)}><Square /></Button></>
            : drafted ? <><Button size="xs" variant="ghost" onClick={() => void draft(drafted.kind)}><RotateCcw /> 换个说法</Button><Button size="xs" variant="ghost" onClick={() => { write(drafted.before); setDrafted(null); box.current?.focus() }}>{drafted.before.trim() ? '用回我写的' : '清空'}</Button></>
            : <><Button size="xs" variant="outline" onClick={() => void draft('brief')}><Sparkles /> 替我概括</Button>{now.trim() && <Button size="xs" variant="outline" onClick={() => void draft('link')}><Sparkles /> 和之前的笔记连起来</Button>}</>}
        </div>
      </div>
      <div className="flex shrink-0 items-center gap-1 border-t p-1.5">
        {sections.length || cursor ? (
          <DropdownMenu>
            <DropdownMenuTrigger asChild><Button size="xs" variant="ghost" className="text-muted-foreground min-w-0 shrink" aria-label="放在哪"><span className="truncate">{place === 'cursor' ? '放在光标处' : named ? `放在「${named.title}」下` : '放在笔记末尾'}</span><ChevronDown /></Button></DropdownMenuTrigger>
            <DropdownMenuContent align="start" className="max-h-72 max-w-72 overflow-auto" onCloseAutoFocus={(e) => { e.preventDefault(); box.current?.focus({ preventScroll: true }) }}>
              {sections.map((s, i) => <DropdownMenuItem key={i} onSelect={() => setChosen(i)}><span className="truncate" style={{ paddingLeft: `${(s.level - Math.min(...sections.map((x) => x.level))) * 0.75}rem` }}>{s.title}</span></DropdownMenuItem>)}
              {sections.length > 0 && <DropdownMenuSeparator />}
              {cursor && <DropdownMenuItem onSelect={() => setChosen('cursor')}>光标处</DropdownMenuItem>}
              <DropdownMenuItem onSelect={() => setChosen('end')}>笔记末尾</DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        ) : <span className="text-muted-foreground px-2 text-xs">放在笔记里</span>}
        <span className="flex-1" />
        <Button size="xs" variant="ghost" onClick={onClose}>取消</Button>
        <Button size="xs" disabled={!!busy || note === null} onClick={save}>记下</Button>
      </div>
    </div>
  )
}
