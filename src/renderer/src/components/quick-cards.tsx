/** 划一处之后就地出来的两张小纸条：问 AI、记笔记。看完就收，不打开侧栏。 */
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { ArrowUp, ChevronDown, Loader2, MessageSquareText, NotebookPen, PanelRight, RotateCcw, Sparkles, Square, X } from 'lucide-react'
import { noteSections } from '@shared/notes'
import { Answer } from '@/components/answer'
import { CiteCard } from '@/components/cite'
import { FillArea } from '@/components/prompt-text'
import { PromptSaid } from '@/components/prompt-said'
import { Origin, useAsking } from '@/components/use-asking'
import { Button } from '@/components/ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { plainQuote } from '@shared/marks'
import type { Draft } from '@/lib/marks'
import { citePicked, useCites } from '@/lib/cites'
import { mathHtml } from '@/lib/inline-math'
import { hasCursor, placeOf, useNote, type NotePlace } from '@/lib/notes'
import { useNotesOpen } from '@/lib/note-page'
import { answered, ask, stopQuick, type Anchor, type Ask } from '@/lib/quick'
import { cn } from '@/lib/utils'

const CARD = 'bg-popover flex flex-col rounded-xl border'
/** 问到一半、写到一半关掉的，再打开还在 */
const unsent = new Map<string, string>()

export function AskCard({ docId, item, docked, draftNow, onQuote, onClose, onDrop, onNote, onKeep, onCarry, onTyping }: {
  docId: string
  item: Ask
  /** 在正文右侧那一列里展开，不是浮在文字旁边 */
  docked?: boolean
  draftNow(): Draft
  /** 点了回答里的出处 */
  onQuote(quote: string): void
  onClose(): void
  /** 这一问不要了 */
  onDrop(): void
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
  const send = (q: string, prompt?: string) => { if (!q.trim() || busy) return false; stuck.current = item.turns.length > 0; write(''); void ask(docId, item.key, q.trim(), draftNow(), prompt); return true }
  const asking = useAsking({ keep: item.key, mode: 'ask', value: text, onValue: write, input: box, past: item.turns.map((t) => t.q), inline: true, onSay: send })
  const jump = (e: React.MouseEvent) => {
    const link = (e.target as Element).closest('a[href^="#"]')
    if (!link) return
    e.preventDefault()
    e.stopPropagation()
    onQuote((link as HTMLAnchorElement).title || link.textContent || '')
  }
  return (
    <div role="dialog" aria-label="问 AI" data-ask="" className={cn(CARD, docked ? 'max-h-[min(30rem,70vh)] shadow-md' : 'max-h-(--room) shadow-lg')} style={docked ? undefined : { width: 'min(28rem, var(--wide))' }}>
      {last && (
        <div data-lane="" ref={list} className="min-h-0 flex-1 overflow-auto overscroll-contain px-3.5 pt-3 pb-2" onScroll={(e) => { const el = e.currentTarget; stuck.current = el.scrollHeight - el.scrollTop - el.clientHeight < 24 }}>
          <Button size="icon-xs" variant="ghost" className="text-muted-foreground sticky top-0 z-10 float-right -mt-1 -mr-1.5" aria-label="不留这一问" title="不留这一问" onClick={onDrop}><X /></Button>
          <div className="grid gap-3" onClickCapture={jump}>
            {item.turns.map((t, i) => (
              <div key={i} className="min-w-0">
                {t.prompt ? <div className="pr-6 font-medium"><PromptSaid name={t.prompt} text={t.q} /></div> : <p className="text-sm font-medium break-words whitespace-pre-wrap select-text">{t.q}</p>}
                {t.a && <div className="mt-1 select-text"><Answer docId={docId} live={t.state === 'busy'}>{t.a}</Answer></div>}
                {t.state === 'busy' && !t.a && <p className="text-muted-foreground mt-1 flex h-6 items-center gap-1.5 text-xs"><Loader2 className="size-3 animate-spin motion-reduce:animate-none" />正在看论文</p>}
                {t.state === 'stopped' && <p className="text-muted-foreground mt-1 text-xs">已停止</p>}
                {t.state === 'failed' && (
                  <div role="alert" className="mt-1 text-xs"><span className="text-destructive break-words select-text">{t.error}</span>{i === item.turns.length - 1 && <Button size="xs" variant="ghost" className="ml-1" onClick={() => send(t.q, t.prompt)}><RotateCcw /> 重试</Button>}</div>
                )}
              </div>
            ))}
          </div>
          <CiteCard float docId={docId} scroller={list} onGo={(_, quote) => onQuote(quote)} />
        </div>
      )}
      {asking.above && <div className={cn('flex min-h-0 flex-col', last && 'border-t')}>{asking.above}</div>}
      {asking.origin && <div className={cn(last && 'border-t')}><Origin name={asking.origin} onDrop={asking.drop} /></div>}
      <div className={cn('shrink-0 p-1.5', last && !asking.above && !asking.origin && 'border-t')}>
        <div className="flex items-end gap-1">
          <FillArea
            ref={box} fill={!!asking.origin} rows={1} {...asking.field} aria-label={last ? '接着问' : '问这一处'} placeholder={last ? '接着问' : '问这一处'} value={text} onChange={(e) => write(e.target.value)}
            className="placeholder:text-muted-foreground field-sizing-content max-h-32 min-h-7 px-2 py-1 text-sm leading-5"
            onKeyDown={(e) => { if (!asking.onKey(e) && e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); asking.send() } }}
          />
          {busy ? <Button size="icon-xs" variant="ghost" className="mb-0.5" aria-label="停止" onClick={() => stopQuick(docId, item.key)}><Square /></Button>
            : <Button size="icon-xs" className="mb-0.5 rounded-full" aria-label="发出" disabled={!text.trim()} onClick={asking.send}><ArrowUp /></Button>}
        </div>
      </div>
      {!busy && answered(item).length > 0 && (
        <div className="flex shrink-0 flex-wrap items-center border-t p-1">
          <Button size="xs" variant="ghost" onClick={onNote}><NotebookPen /> 记进笔记</Button>
          <Button size="xs" variant="ghost" onClick={onKeep}><MessageSquareText /> 留成评论</Button>
          {docked
            ? <Button size="icon-xs" variant="ghost" className="ml-auto" aria-label="到侧栏接着聊" title="到侧栏接着聊" onClick={onCarry}><PanelRight /></Button>
            : <Button size="xs" variant="ghost" className="ml-auto" onClick={onCarry}><PanelRight /> 到侧栏接着聊</Button>}
        </div>
      )}
    </div>
  )
}

/** 问过、收起来的一处，排在正文右侧时的样子：问的是什么，答的头几行。 */
export function AskGlance({ item }: { item: Ask }) {
  const last = item.turns.at(-1)!
  return (
    <span className="block min-w-0">
      <span className="flex items-start gap-1.5 pr-5 text-sm">
        <Sparkles className="text-muted-foreground mt-[3px] size-3.5 shrink-0" />
        <span className="line-clamp-2 min-w-0 font-medium break-words">{last.prompt ?? last.q}</span>
      </span>
      {last.a && <span className="text-muted-foreground mt-0.5 line-clamp-3 text-sm leading-relaxed break-words">{plainQuote(last.a)}</span>}
      {last.state === 'busy' ? <span className="text-muted-foreground mt-1 flex items-center gap-1.5 text-xs"><Loader2 className="size-3 animate-spin motion-reduce:animate-none" />{last.a ? '正在回答' : '正在看论文'}</span>
        : last.state === 'failed' ? <span className="text-destructive mt-1 block text-xs">没答成</span>
          : item.turns.length > 1 && <span className="text-muted-foreground mt-1 block text-xs">问了 {item.turns.length} 句</span>}
    </span>
  )
}

export function NoteSlip({ docId, anchor, onSave, onClose, onTyping }: { docId: string; anchor: Anchor; onSave(mine: string, place: NotePlace, quote: string): void; onClose(): void; onTyping(has: boolean): void }) {
  const note = useNote(docId)
  const open = useNotesOpen()
  const draftKey = `${docId}/${anchor.side}/${anchor.pos}/${anchor.quote.length}`
  const [text, setText] = useState(() => unsent.get(draftKey) ?? '')
  const [place, setPlace] = useState<number | 'end' | 'cursor'>('end')
  const box = useRef<HTMLTextAreaElement>(null)
  useCites() // 页码是现问的
  const { whole } = citePicked(docId, anchor)
  const [exact, setExact] = useState(false)
  const quote = whole && !exact ? whole : anchor.quote.trim()
  const write = (v: string) => { setText(v); if (v.trim()) unsent.set(draftKey, v); else unsent.delete(draftKey); onTyping(!!v.trim()) }
  useEffect(() => { box.current?.focus({ preventScroll: true }); onTyping(!!text.trim()) }, [])
  const sections = noteSections(note?.text ?? '')
  const cursor = open && hasCursor(docId)
  const named = typeof place === 'number' ? sections[place] : undefined
  const save = () => {
    if (!note) return
    unsent.delete(draftKey)
    onSave(text, typeof place === 'number' ? placeOf(sections, place) : place, quote)
  }
  const top = Math.min(...sections.map((s) => s.level))
  return (
    <div role="dialog" aria-label="记笔记" data-slip="" className={cn(CARD, 'max-h-(--room) shadow-lg')} style={{ width: 'min(27rem, var(--wide))' }}>
      <div data-lane="" className="min-h-0 flex-1 overflow-auto overscroll-contain px-3.5 pt-3 pb-2">
        <textarea
          ref={box} rows={2} aria-label="你的理解" placeholder="写一句你的理解。空着就只存原文" value={text} onChange={(e) => write(e.target.value)}
          className="placeholder:text-muted-foreground field-sizing-content block w-full resize-none bg-transparent text-sm leading-relaxed outline-none"
          onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); save() } }}
        />
        <div className="yi-cite-text text-muted-foreground mt-2" lang={/[\u3400-\u9fff]/.test(quote) ? 'zh-CN' : 'en'} data-slip-quote=""><span className="line-clamp-4" dangerouslySetInnerHTML={{ __html: mathHtml(quote) }} /></div>
        {whole && <Button size="xs" variant="ghost" className="text-muted-foreground mt-0.5 -ml-2" onMouseDown={(e) => e.preventDefault()} onClick={() => setExact(!exact)}>{exact ? '补成整句' : '只要选中的'}</Button>}
      </div>
      <div className="flex shrink-0 items-center gap-1 border-t p-1.5">
        {sections.length || cursor ? (
          <DropdownMenu>
            <DropdownMenuTrigger asChild><Button size="xs" variant="ghost" className="text-muted-foreground min-w-0 shrink" aria-label="放在哪"><span className="truncate">{place === 'cursor' ? '放在光标处' : named ? `放在「${named.title}」下` : '放在笔记末尾'}</span><ChevronDown /></Button></DropdownMenuTrigger>
            <DropdownMenuContent align="start" className="max-h-72 max-w-72 overflow-auto" onCloseAutoFocus={(e) => { e.preventDefault(); box.current?.focus({ preventScroll: true }) }}>
              <DropdownMenuItem onSelect={() => setPlace('end')}>笔记末尾</DropdownMenuItem>
              {cursor && <DropdownMenuItem onSelect={() => setPlace('cursor')}>光标处</DropdownMenuItem>}
              {sections.length > 0 && <DropdownMenuSeparator />}
              {sections.map((s, i) => <DropdownMenuItem key={i} onSelect={() => setPlace(i)}><span className="truncate" style={{ paddingLeft: `${(s.level - top) * 0.75}rem` }}>{s.title}</span></DropdownMenuItem>)}
            </DropdownMenuContent>
          </DropdownMenu>
        ) : <span className="text-muted-foreground px-2 text-xs">放在笔记里</span>}
        <span className="flex-1" />
        <Button size="xs" variant="ghost" onClick={onClose}>取消</Button>
        <Button size="xs" disabled={note === null} onClick={save}>记下</Button>
      </div>
    </div>
  )
}
