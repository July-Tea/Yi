/** 右边的批注页：按在文中的先后列出所有高亮和评论，点一条就到原处。 */
import { useEffect, useMemo, useState } from 'react'
import { MessageSquareText, NotebookPen, Trash2 } from 'lucide-react'
import { COLORS, plainQuote, type Mark, type MarkColor } from '@shared/marks'
import { COLOR_NAME, Thread, NoColor } from '@/components/thread'
import { Button } from '@/components/ui/button'
import { clearColor, removeMark, useFocusedMark, useLost, useMarks, type Draft } from '@/lib/marks'
import { cn } from '@/lib/utils'

type Filter = 'all' | 'talk' | MarkColor

export function marksMarkdown(marks: Mark[]): string {
  return [...marks].sort((a, b) => a.pos - b.pos).map((m) => ['> ' + m.quote.replace(/\s*\n\s*/g, ' '), ...m.comments.map((c) => `${c.by === 'ai' ? 'AI：' : ''}${c.text}`)].join('\n\n')).join('\n\n')
}

export function MarksPanel({ docId, draftOf, onOpen, onQuote, onNote }: { onNote(mark: Mark): void; docId: string; draftOf(side: Mark['side']): Draft; onOpen(mark: Mark): void; onQuote(quote: string): void }) {
  const marks = useMarks(docId)
  const lostSource = useLost(docId, 'source')
  const lostTranslated = useLost(docId, 'translated')
  const [filter, setFilter] = useState<Filter>('all')
  const [open, setOpen] = useState<string | null>(null)
  const focused = useFocusedMark()
  useEffect(() => { if (focused) { setFilter('all'); setOpen(focused.id) } }, [focused])
  const used = COLORS.filter((c) => marks.some((m) => m.color === c))
  const talks = marks.filter((m) => m.comments.length)
  const list = useMemo(() => marks.filter((m) => filter === 'all' || (filter === 'talk' ? m.comments.length > 0 : m.color === filter)).sort((a, b) => a.pos - b.pos), [marks, filter])
  if (!marks.length) return <p className="text-muted-foreground px-6 pt-9 text-center text-sm leading-relaxed">在预览页选中文字，就能高亮或写评论</p>
  const chip = (value: Filter, label: React.ReactNode, name: string) => (
    <button key={value} type="button" aria-label={name} aria-pressed={filter === value} onClick={() => setFilter(value)}
      className={cn('text-muted-foreground hover:text-foreground flex h-6 items-center rounded-md px-1.5 text-xs', filter === value && 'bg-accent text-foreground')}>{label}</button>
  )
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {(used.length > 1 || (talks.length > 0 && talks.length < marks.length)) && (
        <div className="flex shrink-0 items-center gap-0.5 px-2 pt-2 select-none">
          {chip('all', '全部', '全部批注')}
          {talks.length > 0 && chip('talk', '有评论', '有评论的')}
          {used.length > 1 && used.map((c) => chip(c, <span data-mark-color={c} className="yi-dot size-3 rounded-full" />, `${COLOR_NAME[c]}高亮`))}
        </div>
      )}
      <ul data-lane="" className="min-h-0 flex-1 overflow-auto overscroll-contain px-2 py-2" aria-label="批注">
        {list.map((m) => {
          const missing = (m.side === 'source' ? lostSource : lostTranslated).has(m.id)
          return (
            <li key={m.id} className={cn('group/mark rounded-md', open === m.id ? 'bg-muted/40' : 'hover:bg-accent/60')} style={{ contentVisibility: 'auto', containIntrinsicSize: 'auto 72px' }}>
              <div className="flex items-start gap-1 pr-1">
                <button type="button" className="min-w-0 flex-1 py-2 pl-2 text-left" onClick={() => { if (!missing) onOpen(m); if (m.comments.length || missing) setOpen(open === m.id ? null : m.id) }}>
                  <span data-mark-color={m.color} className="yi-quote line-clamp-3 border-l-[3px] pl-2.5">{m.quote}</span>
                  {(m.comments.length > 0 || missing) && (
                    <span className="text-muted-foreground mt-1 flex items-center gap-1.5 pl-[13px] text-xs">
                      {m.comments.length > 0 && open !== m.id && <><MessageSquareText className="size-3 shrink-0" /><span className="truncate">{plainQuote(m.comments.at(-1)!.text)}</span></>}
                      {missing && <span className="text-warn shrink-0">稿子改过，找不到原处</span>}
                    </span>
                  )}
                </button>
                <Button size="icon-xs" variant="ghost" aria-label="放进笔记" className="text-muted-foreground mt-1.5 opacity-0 group-hover/mark:opacity-100 focus-visible:opacity-100" onClick={() => onNote(m)}><NotebookPen /></Button>
                {(m.comments.length > 0 || !m.color) && <Button size="icon-xs" variant="ghost" aria-label="删除批注" className="text-muted-foreground mt-1.5 opacity-0 group-hover/mark:opacity-100 focus-visible:opacity-100" onClick={() => removeMark(docId, m)}><Trash2 /></Button>}
                {m.color && <Button size="icon-xs" variant="ghost" aria-label="取消高亮" className="text-muted-foreground mt-1.5" onClick={() => clearColor(docId, m)}><NoColor className="size-3.5" /></Button>}
              </div>
              {open === m.id && (
                <div className="px-2 pb-2 pl-[21px]">
                  <Thread docId={docId} mark={m} draft={() => draftOf(m.side)} onQuote={onQuote} />
                </div>
              )}
            </li>
          )
        })}
      </ul>
    </div>
  )
}
