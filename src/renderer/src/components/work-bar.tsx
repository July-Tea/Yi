import { useEffect, useState } from 'react'
import { Check, ChevronRight, Circle, CircleAlert, CircleDot, ListTodo, Minus, Pause, Play, Target, X } from 'lucide-react'
import { currentStep, doneCount, workStatus, type WorkStep, type WorkView } from '@shared/work'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'

const ICONS: Record<WorkStep['status'], typeof Check> = { done: Check, active: CircleDot, blocked: CircleAlert, pending: Circle, skipped: Minus }
const SAID: Record<WorkStep['status'], string> = { done: '已完成', active: '进行中', blocked: '卡住了', pending: '还没做', skipped: '跳过' }

/** 输入框上方：正在做的目标或任务，做到哪一步，能暂停、继续、结束。做法参考 Rika 的 ExtensionBar。 */
export function WorkBar({ view, onPause, onResume, onEnd }: { view: WorkView; onPause(): void; onResume(): void; onEnd(): void }) {
  const [open, setOpen] = useState(false)
  const [now, setNow] = useState(Date.now)
  const running = view.state === 'running'
  useEffect(() => {
    if (!running) return
    setNow(Date.now())
    const timer = window.setInterval(() => setNow(Date.now()), 10_000) // 只显示到分钟
    return () => window.clearInterval(timer)
  }, [running])
  const { status, elapsed } = workStatus(view, now)
  const what = view.goal ? '目标' : '任务'
  const Icon = view.goal ? Target : ListTodo
  const step = currentStep(view.steps)
  return (
    <section data-work-bar="" aria-label={`${what}，${status}`} className="border-b text-xs">
      <div className="flex min-h-9 items-center gap-2 pt-1 pr-1 pl-3">
        <Icon role="img" aria-label={what} className="text-muted-foreground size-3.5 shrink-0" />
        <span className="min-w-0 flex-1 truncate text-sm font-medium" title={view.title}>{view.title}</span>
        <span className="flex shrink-0 items-center gap-1.5 tabular-nums">
          <span aria-hidden className={cn('size-1.5 rounded-full', running ? 'bg-foreground' : view.pausedBy === 'input' ? 'bg-signal' : view.pausedBy === 'error' ? 'bg-destructive' : 'bg-muted-foreground/50')} />
          <span className={cn(running ? 'agent-activity-shimmer' : view.pausedBy === 'input' && 'text-signal')}>{status}</span>
          {elapsed && <span className="text-muted-foreground">{elapsed}</span>}
        </span>
        <span className="flex shrink-0">
          {running
            ? <Button size="icon-xs" variant="ghost" aria-label={'暂停' + what} onClick={onPause}><Pause /></Button>
            : <Button size="icon-xs" variant="ghost" aria-label={'继续' + what} onClick={onResume}><Play /></Button>}
          <Button size="icon-xs" variant="ghost" className="text-muted-foreground" aria-label={'结束' + what} onClick={onEnd}><X /></Button>
        </span>
      </div>
      {view.steps.length > 0 && (
        <>
          <button type="button" aria-expanded={open} aria-label="任务步骤" onClick={() => setOpen((value) => !value)} className="hover:bg-muted/60 flex min-h-7 w-full items-center gap-2 pr-3 pb-1 pl-3 text-left">
            <span className="text-muted-foreground min-w-0 flex-1 truncate">{open ? '全部步骤' : step?.text ?? '步骤都做完了'}</span>
            <span className="text-muted-foreground shrink-0 tabular-nums">{doneCount(view.steps)}/{view.steps.length}</span>
            <ChevronRight aria-hidden className={cn('text-muted-foreground size-3.5 shrink-0 motion-safe:transition-transform', open && 'rotate-90')} />
          </button>
          <div className={cn('grid motion-safe:transition-[grid-template-rows] motion-safe:duration-200', open ? 'grid-rows-[1fr]' : 'grid-rows-[0fr]')}>
            <div className="min-h-0 overflow-hidden" inert={!open}>
              <ol data-lane="" className="max-h-52 overflow-auto overscroll-contain px-3 pb-2" aria-label="步骤">
                {view.steps.map((item) => {
                  const Mark = ICONS[item.status]
                  const over = item.status === 'done' || item.status === 'skipped'
                  return (
                    <li key={item.id} data-status={item.status} className="flex items-start gap-2 py-1 leading-relaxed">
                      <Mark role="img" aria-label={SAID[item.status]} className={cn('mt-0.5 size-3.5 shrink-0', item.status === 'blocked' ? 'text-signal' : item.status === 'active' ? 'text-foreground' : 'text-muted-foreground')} />
                      <span className={cn('min-w-0 break-words', over && 'text-muted-foreground', item === step && 'font-medium')}>{item.text}</span>
                    </li>
                  )
                })}
              </ol>
            </div>
          </div>
        </>
      )}
    </section>
  )
}
