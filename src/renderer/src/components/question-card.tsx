/** 整理和复核都拿不准的地方：一次看一处，两种读法上下对着，当场定下来就到下一处。 */
import { useState } from 'react'
import { ArrowUpRight, ChevronDown, ChevronLeft, ChevronRight } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'
import { plainReading, readingOf } from '@shared/questions'
import type { ReviewQuestion } from '@shared/types'

/** 折起来的，换标签、换文档回来还是折着 */
let folded = false

/** 把和另一种读法不同的那几个字标出来 */
function Reading({ text, other }: { text: string; other: string }) {
  if (!text) return <span className="text-muted-foreground">空着</span>
  let from = 0
  while (from < text.length && text[from] === other[from]) from++
  let tail = 0
  while (tail < text.length - from && tail < other.length - from && text[text.length - 1 - tail] === other[other.length - 1 - tail]) tail++
  const to = text.length - tail
  return <>{text.slice(0, from)}{to > from && <mark className="bg-signal/20 rounded-[3px] text-inherit">{text.slice(from, to)}</mark>}{text.slice(to)}</>
}

export function QuestionCard({ list, canTake, busy, onTake, onKeep, onKeepAll, onAsk, onLocate, onPage, onStep }: {
  list: ReviewQuestion[]
  /** 能直接照原页改的 */
  canTake(q: ReviewQuestion): boolean
  busy: boolean
  onTake(q: ReviewQuestion): void
  onKeep(q: ReviewQuestion): void
  onKeepAll(): void
  onAsk(q: ReviewQuestion): void
  onLocate(q: ReviewQuestion): void
  onPage?(q: ReviewQuestion): void
  /** 换到这一处：正开着的页面跟过去 */
  onStep(q: ReviewQuestion): void
}) {
  const [open, setOpen] = useState(!folded)
  const [index, setIndex] = useState(0)
  const at = Math.min(index, list.length - 1)
  const q = list[at]
  const reading = readingOf(q)
  const [draft, seen] = reading ? [plainReading(reading.draft), plainReading(reading.seen)] : ['', '']
  const take = canTake(q)
  const step = (by: number) => { const next = (at + by + list.length) % list.length; setIndex(next); onStep(list[next]) }
  /** 定下一处，后面那条补上来；连点两下只算一下 */
  const settle = (e: React.MouseEvent, act: (q: ReviewQuestion) => void) => {
    if (e.detail > 1) return
    act(q)
    const next = list[at + 1] ?? list[0]
    setIndex(at + 1 < list.length ? at : 0)
    if (next !== q) onStep(next)
  }
  const line = 'hover:bg-accent -mx-1.5 grid w-[calc(100%+0.75rem)] grid-cols-[2.25rem_minmax(0,1fr)_auto] items-baseline gap-x-2 rounded-md px-1.5 py-1 text-left'
  return (
    <section aria-label="需要确认的地方" className="mx-3 mt-3 shrink-0 rounded-lg border text-xs" onKeyDown={(e) => {
      if (!open || list.length < 2 || (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight')) return
      e.preventDefault()
      step(e.key === 'ArrowLeft' ? -1 : 1)
    }}>
      <header className="flex h-9 items-center gap-1 pr-1.5 pl-1">
        <button type="button" aria-expanded={open} className="flex min-w-0 flex-1 items-center gap-1 rounded-md px-1.5 py-1 text-left font-medium" onClick={() => { folded = open; setOpen(!open) }}>
          <ChevronDown aria-hidden className={cn('text-muted-foreground size-3.5 shrink-0 motion-safe:transition-transform', !open && '-rotate-90')} />
          <span className="truncate">有 {list.length} 处需要你确认</span>
        </button>
        {open && list.length > 1 && (
          <div className="flex shrink-0 items-center">
            <Button size="icon-xs" variant="ghost" aria-label="上一处" onClick={() => step(-1)}><ChevronLeft /></Button>
            <span className="text-muted-foreground min-w-8 text-center tabular-nums" aria-live="polite">{at + 1}/{list.length}</span>
            <Button size="icon-xs" variant="ghost" aria-label="下一处" onClick={() => step(1)}><ChevronRight /></Button>
          </div>
        )}
      </header>
      {open && (
        <div className="px-3 pb-2.5">
          <div data-no-scrollbar="" className="flex max-h-36 min-h-14 flex-col overflow-x-hidden overflow-y-auto overscroll-contain">
            {!reading && <p className="pb-1 text-[13px] leading-relaxed break-words">{q.question}</p>}
            <button type="button" className={line} title="在稿子里看" onClick={() => onLocate(q)}>
              <span className="text-muted-foreground">稿子</span>
              <span className={cn('break-words tabular-nums', reading ? 'text-[13px] leading-5' : 'line-clamp-2')}>{reading ? <Reading text={draft} other={seen} /> : q.where}</span>
              <span className="text-muted-foreground max-w-28 truncate">{reading?.column && `「${plainReading(q.where)}」那行`}</span>
            </button>
            {(reading || (q.page && onPage)) && (
              <button type="button" className={line} title="打开原 PDF 的这一页" disabled={!q.page || !onPage} onClick={() => onPage?.(q)}>
                <span className="text-muted-foreground">原页</span>
                <span className="text-[13px] leading-5 break-words tabular-nums">{reading ? <Reading text={seen} other={draft} /> : <span className="text-xs">打开对照</span>}</span>
                {q.page && <span className="text-signal flex items-center gap-0.5 tabular-nums">第 {q.page} 页{onPage && <ArrowUpRight aria-hidden className="size-3" />}</span>}
              </button>
            )}
          </div>
          <footer className="mt-2 flex flex-wrap items-center gap-1.5">
            {take && <Button size="xs" disabled={busy} onClick={(e) => settle(e, onTake)}>改成原页的</Button>}
            {!take && <Button size="xs" onClick={() => onAsk(q)}>让 Agent 改</Button>}
            <Button size="xs" variant="outline" onClick={(e) => settle(e, onKeep)}>{reading ? '稿子没错' : '不用改'}</Button>
            {take && <Button size="xs" variant="ghost" className="text-muted-foreground" onClick={() => onAsk(q)}>让 Agent 改</Button>}
            {list.length > 1 && <Button size="xs" variant="ghost" className="text-muted-foreground -mr-1.5 ml-auto" onClick={onKeepAll}>全部忽略</Button>}
          </footer>
        </div>
      )}
    </section>
  )
}
