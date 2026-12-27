import { useEffect, useState } from 'react'
import { ChevronRight } from 'lucide-react'
import type { ChatActivity } from '@shared/types'
import { cn } from '@/lib/utils'

/** 工具在做什么：正在做时说「正在看论文」，做完了说「看了论文」 */
const WORDS: [RegExp, string, string][] = [
  [/^read_notes$/, '看笔记', '看了笔记'],
  [/^write_notes$/, '写笔记', '写了笔记'],
  [/_notes$/, '排笔记', '排了笔记'],
  [/^read_marks$/, '看批注', '看了批注'],
  [/^add_mark$/, '标原文', '标了原文'],
  [/^(?:make|edit|read)_widget$/, '做组件', '做了组件'],
  [/^edit$/, '改稿子', '改了稿子'],
  [/^(?:arrange|unarrange|set_image_width|move_blocks|style_blocks|style_table)$/, '排版面', '排了版面'],
  [/^(?:crop|trim|rotate|flip|resize|undo)_image$/, '改图片', '改了图片'],
  [/^capture_figure$/, '截图', '截了图'],
  [/^remember$/, '记偏好', '记了偏好'],
  [/goal$|^task_|^yi_/, '理步骤', '理了步骤'],
  [/^(?:read|find_|view_|list_|zoom_)/, '看论文', '看了论文']
]
const wordOf = (tool: string) => WORDS.find(([r]) => r.test(tool)) ?? [null, '做事', '用了工具']
const timeOf = (ms: number) => { const s = Math.max(0, Math.floor(ms / 1000)); return s < 60 ? `${s} 秒` : `${Math.floor(s / 60)} 分${s % 60 ? ` ${s % 60} 秒` : ''}` }

/** 一段过程收成一行：做了什么、用了多久；点开看每一步。什么工具都没用的不占地方。 */
export function RunActivity({ steps, live, doing }: { steps: ChatActivity[]; live?: boolean; /** 现在在做什么 */ doing: string }) {
  const [open, setOpen] = useState(false)
  const [, tick] = useState(0)
  useEffect(() => {
    if (!live) return
    const timer = window.setInterval(() => tick((value) => value + 1), 1000)
    return () => window.clearInterval(timer)
  }, [live])
  const shown = steps.filter((step) => step.tool || (step.key.startsWith('retry:') && step.label))
  if (!live && !shown.length) return null
  const active = steps.find((step) => step.tool && step.status === 'running')
  const did = [...new Set(shown.filter((s) => s.tool).map((s) => wordOf(s.tool!)[2]))]
  const failed = shown.filter((step) => step.status === 'failed').length
  const start = steps[0]?.startedAt
  const spent = start === undefined ? 0 : (live ? Date.now() : Math.max(...steps.map((step) => step.finishedAt ?? step.startedAt))) - start
  const label = live ? (active && (!doing || doing === active.label) ? `正在${wordOf(active.tool!)[1]}` : doing || '正在想')
    : [...did.slice(0, 3), ...(did.length > 3 ? ['还有别的'] : []), ...(failed ? [`${failed} 步没做成`] : [])].join('，') || '重新连接过'
  return (
    <div className="w-full min-w-0 text-xs" aria-label="Agent 执行过程">
      <button type="button" aria-expanded={shown.length ? open : undefined} disabled={!shown.length} onClick={() => setOpen((value) => !value)}
        className="text-muted-foreground not-disabled:hover:text-foreground focus-visible:ring-ring flex max-w-full items-center gap-1 rounded text-left leading-5 outline-none focus-visible:ring-2">
        <span className={cn('min-w-0 break-words tabular-nums', live && 'agent-activity-shimmer')}>{label}{spent >= 1000 && `，${timeOf(spent)}`}</span>
        {shown.length > 0 && <ChevronRight aria-hidden className={cn('size-3 shrink-0 motion-safe:transition-transform', open && 'rotate-90')} />}
      </button>
      {open && (
        <ul className="text-muted-foreground mt-0.5 grid gap-0.5 leading-5">
          {shown.map((step) => (
            <li key={step.key} className="flex items-start justify-between gap-3">
              <span className={cn('min-w-0 break-words', step.status === 'running' && 'agent-activity-shimmer')}>{step.label}</span>
              <span className={cn('shrink-0 tabular-nums', step.status === 'failed' && 'text-destructive')}>{step.status === 'failed' ? '没做成' : step.status === 'interrupted' ? '中断了' : step.finishedAt ? timeOf(step.finishedAt - step.startedAt) : ''}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
