/** 一条批注下面的评论：正文旁的浮层和右边的批注页共用。 */
import { useEffect, useRef, useState } from 'react'
import { ArrowUp, Loader2, Pencil, Sparkles, Square, Trash2 } from 'lucide-react'
import { COLORS, plainQuote, type Mark, type MarkColor } from '@shared/marks'
import { Answer } from '@/components/answer'
import { CiteCard } from '@/components/cite'
import { Button } from '@/components/ui/button'
import { askReply, changeMark, newComment, timeText, useTyping, type Draft } from '@/lib/marks'
import { cn } from '@/lib/utils'

export const COLOR_NAME: Record<MarkColor, string> = { yellow: '黄色', green: '绿色', blue: '蓝色', pink: '粉色' }

/** 「无颜色」：空心圆加一道斜线，和颜色圆点一样大 */
export function NoColor({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeLinecap="round" aria-hidden className={cn('size-4', className)}>
      <circle cx="8" cy="8" r="7.25" strokeWidth="1.25" /><path d="M3.2 12.8 12.8 3.2" strokeWidth="1.25" />
    </svg>
  )
}

/** onClear：已经划了颜色的，后面多一个「无颜色」 */
export function ColorDots({ value, onPick, onClear }: { value?: MarkColor; onPick(c: MarkColor): void; onClear?(): void }) {
  return (
    <div className="flex items-center">
      {COLORS.map((c) => (
        <button key={c} type="button" aria-label={`${COLOR_NAME[c]}高亮`} aria-pressed={value === c} className="group/dot grid size-7 place-items-center" onMouseDown={(e) => e.preventDefault()} onClick={() => onPick(c)}>
          <span data-mark-color={c} className={cn('yi-dot size-4 rounded-full transition-transform group-hover/dot:scale-115', value === c && 'yi-dot-on')} />
        </button>
      ))}
      {value && onClear && (
        <button type="button" aria-label="取消高亮" className="group/dot text-muted-foreground hover:text-foreground grid size-7 place-items-center" onMouseDown={(e) => e.preventDefault()} onClick={onClear}>
          <NoColor className="transition-transform group-hover/dot:scale-115" />
        </button>
      )}
    </div>
  )
}

/** 没发出的评论：卡片收起、换了显示方式也还在 */
const unsent = new Map<string, string>()

/** 写评论。回车发出；⌘ 回车发出并请 AI 回复。 */
export function Composer({ onSend, onCancel, autoFocus, label = '写评论', canAsk = true, onDraft, draftKey }: { draftKey: string; onSend(text: string, ask: boolean): void; onCancel?(): void; autoFocus?: boolean; label?: string; canAsk?: boolean; onDraft?(has: boolean): void }) {
  const [text, setText] = useState(() => unsent.get(draftKey) ?? '')
  const box = useRef<HTMLTextAreaElement>(null)
  const write = (value: string) => { setText(value); if (value.trim()) unsent.set(draftKey, value); else unsent.delete(draftKey); onDraft?.(!!value.trim()) }
  useEffect(() => { if (text) onDraft?.(true) }, [])
  useEffect(() => { if (autoFocus) box.current?.focus({ preventScroll: true }) }, [autoFocus])
  const send = (ask: boolean) => {
    if (!text.trim()) return
    onSend(text.trim(), ask)
    write('')
  }
  return (
    <div className="bg-muted/50 rounded-lg">
      <textarea
        ref={box} rows={1} aria-label={label} placeholder={label} value={text}
        className="placeholder:text-muted-foreground field-sizing-content block max-h-40 w-full resize-none bg-transparent px-2.5 pt-2 text-sm leading-relaxed outline-none"
        onChange={(e) => write(e.target.value)}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing) return
          if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(canAsk && (e.metaKey || e.ctrlKey)) }
          else if (e.key === 'Escape' && onCancel) { e.preventDefault(); e.stopPropagation(); write(''); onCancel() }
        }}
      />
      <div className="flex items-center justify-end gap-1 p-1">
        {canAsk && <Button size="xs" variant="ghost" className="text-muted-foreground" disabled={!text.trim()} onClick={() => send(true)}><Sparkles /> 发出并问 AI</Button>}
        <Button size="icon-xs" className="rounded-full" aria-label="发出评论" disabled={!text.trim()} onClick={() => send(false)}><ArrowUp /></Button>
      </div>
    </div>
  )
}

/** 收起的卡片：第一条评论，和后面还有几条。 */
export function Glance({ mark }: { mark: Mark }) {
  const typing = useTyping(mark.id)
  const [first, ...rest] = mark.comments
  return (
    <span className="block min-w-0">
      <span className="text-muted-foreground flex h-5 items-center gap-1.5 text-xs">
        <span className={cn('font-medium', first.by === 'ai' ? 'text-signal' : 'text-foreground')}>{first.by === 'ai' ? 'AI' : '我'}</span>
        <span>{timeText(first.at)}</span>
      </span>
      <span className="line-clamp-4 text-sm leading-relaxed break-words">{first.by === 'ai' ? plainQuote(first.text) : first.text}</span>
      {typing !== undefined ? <span className="text-muted-foreground mt-1 flex items-center gap-1.5 text-xs"><Loader2 className="size-3 animate-spin" />AI 正在回复</span>
        : rest.length > 0 && <span className="text-muted-foreground mt-1 block text-xs">{rest.length} 条回复</span>}
    </span>
  )
}

/** 就地改一条评论。回车存下，Esc 放弃；清空了不算删，删有删的按钮。 */
function EditComment({ value, onSave, onCancel }: { value: string; onSave(text: string): void; onCancel(): void }) {
  const [text, setText] = useState(value)
  const box = useRef<HTMLTextAreaElement>(null)
  useEffect(() => { const el = box.current; el?.focus({ preventScroll: true }); el?.setSelectionRange(el.value.length, el.value.length) }, [])
  const save = () => { const next = text.trim(); if (!next) return; if (next === value) onCancel(); else onSave(next) }
  return (
    <div className="bg-muted/50 mt-0.5 rounded-lg">
      <textarea
        ref={box} rows={1} aria-label="修改评论" value={text} onChange={(e) => setText(e.target.value)}
        className="field-sizing-content block max-h-60 w-full resize-none bg-transparent px-2.5 pt-2 text-sm leading-relaxed outline-none"
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing) return
          if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); save() }
          else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); onCancel() }
        }}
      />
      <div className="flex justify-end gap-1 p-1">
        <Button size="xs" variant="ghost" className="text-muted-foreground" onClick={onCancel}>取消</Button>
        <Button size="xs" disabled={!text.trim()} onClick={save}>保存</Button>
      </div>
    </div>
  )
}

const ACTION = 'hover:text-foreground opacity-0 group-hover/comment:opacity-100 focus-visible:opacity-100'

export function Thread({ docId, mark, draft, onQuote, autoFocus, onDraft }: { docId: string; mark: Mark; draft(): Draft; onQuote(quote: string): void; autoFocus?: boolean; onDraft?(has: boolean): void }) {
  const typing = useTyping(mark.id)
  const last = mark.comments.at(-1)
  const [editing, setEditing] = useState<string | null>(null)
  const edit = (id: string | null) => { setEditing(id); onDraft?.(!!id) } // 改到一半，点到别处也不收起卡片
  const send = (value: string, ask: boolean) => {
    void changeMark(docId, { type: 'comment', id: mark.id, comment: newComment(value) }).then(() => { if (ask) void askReply(docId, mark.id, draft()) })
  }
  const jump = (e: React.MouseEvent) => {
    const link = (e.target as Element).closest('a[href^="#"]')
    if (!link) return
    e.preventDefault()
    e.stopPropagation()
    onQuote((link as HTMLAnchorElement).title || link.textContent || '')
  }
  const box = useRef<HTMLDivElement>(null)
  return (
    <div ref={box} className="grid gap-2.5">
      <CiteCard float docId={docId} scroller={box} onGo={(_, quote) => onQuote(quote)} />
      {mark.comments.map((c) => (
        <div key={c.id} className="group/comment min-w-0" onClick={jump}>
          <div className="text-muted-foreground flex h-5 items-center gap-1.5 text-xs">
            <span className={cn('font-medium', c.by === 'ai' ? 'text-signal' : 'text-foreground')}>{c.by === 'ai' ? 'AI' : '我'}</span>
            <span>{timeText(c.at)}</span>
            {editing !== c.id && <button type="button" aria-label="修改这条评论" className={cn('ml-auto', ACTION)} onClick={(e) => { e.stopPropagation(); edit(c.id) }}><Pencil className="size-3.5" /></button>}
            <button type="button" aria-label="删除这条评论" className={cn(editing === c.id && 'ml-auto', ACTION)} onClick={(e) => { e.stopPropagation(); void changeMark(docId, { type: 'uncomment', id: mark.id, comment: c.id }); if (editing === c.id) edit(null) }}><Trash2 className="size-3.5" /></button>
          </div>
          {editing === c.id ? <EditComment value={c.text} onCancel={() => edit(null)} onSave={(value) => { void changeMark(docId, { type: 'comment', id: mark.id, comment: { ...c, text: value } }); edit(null) }} />
            : c.by === 'ai' ? <Answer docId={docId}>{c.text}</Answer> : <p className="text-sm leading-relaxed break-words whitespace-pre-wrap select-text">{c.text}</p>}
        </div>
      ))}
      {typing !== undefined && (
        <div className="min-w-0">
          <div className="flex h-5 items-center gap-1.5 text-xs">
            <span className="text-signal font-medium">AI</span>
            <Loader2 className="text-muted-foreground size-3 animate-spin" />
            <button type="button" aria-label="停止回复" className="text-muted-foreground hover:text-foreground ml-auto" onClick={() => void window.yi.marks.stop(docId, mark.id)}><Square className="size-3" /></button>
          </div>
          {typing && <Answer docId={docId} live>{typing}</Answer>}
        </div>
      )}
      {typing === undefined && last?.by === 'me' && (
        <button type="button" className="text-muted-foreground hover:text-foreground flex w-fit items-center gap-1 text-xs" onClick={() => void askReply(docId, mark.id, draft())}><Sparkles className="size-3" /> 请 AI 回复</button>
      )}
      <Composer draftKey={mark.id} autoFocus={autoFocus} onSend={send} canAsk={typing === undefined} label={mark.comments.length ? '回复' : '写评论'} onDraft={onDraft} />
    </div>
  )
}
