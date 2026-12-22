import { useEffect, useState, type ReactNode } from 'react'
import { Brain, Check, ChevronRight, CircleAlert, FilePen, FileText, Search, Square, Wrench } from 'lucide-react'
import type { ChatActivity } from '@shared/types'
import { cn } from '@/lib/utils'

// Adapted from Rika's messenger RunActivity and Disclosure for Yi's chat events.
function Disclosure({ lead, label, meta, live, children }: { lead?: ReactNode; label: string; meta?: string; live?: boolean; children?: ReactNode }) {
  const [open, setOpen] = useState(false)
  return (
    <div className="w-full min-w-0">
      <button type="button" aria-expanded={children ? open : undefined} disabled={!children} onClick={() => setOpen((value) => !value)}
        className="text-muted-foreground hover:text-foreground focus-visible:ring-ring flex max-w-full items-center gap-2 rounded px-1 py-1 text-left text-xs outline-none focus-visible:ring-2">
        {lead && <span className="flex shrink-0">{lead}</span>}
        <span className={cn('min-w-0 break-words', live && 'agent-activity-shimmer')}>{label}</span>
        {meta && <span className="shrink-0 tabular-nums opacity-75">{meta}</span>}
        {children && <ChevronRight aria-hidden className={cn('size-3 shrink-0 motion-safe:transition-transform', open && 'rotate-90')} />}
      </button>
      {open && children && <div className="border-border/70 ml-2.5 mt-1 grid gap-1 border-l pl-3">{children}</div>}
    </div>
  )
}

const stateLabel = { running: '进行中', succeeded: '完成', failed: '失败', interrupted: '已中断' }

function ToolRow({ step }: { step: ChatActivity }) {
  const Icon = !step.tool ? Brain : step.tool === 'read' ? FileText : step.tool === 'edit' ? FilePen : step.tool === 'find_page' ? Search : Wrench
  return (
    <div className="text-muted-foreground flex items-start gap-2 py-1 text-xs">
      <Icon aria-hidden className="size-3.5 shrink-0" />
      <span className="min-w-0 flex-1 break-words"><span className={cn(step.status === 'running' && 'agent-activity-shimmer')}>{step.label}</span></span>
      <span className={cn('shrink-0', step.status === 'failed' && 'text-destructive')}>{stateLabel[step.status]}</span>
    </div>
  )
}

export function RunActivity({ steps, live, doing, failed, stopped }: { steps: ChatActivity[]; live?: boolean; doing: string; failed?: boolean; stopped?: boolean }) {
  const [, tick] = useState(0)
  useEffect(() => {
    if (!live) return
    const timer = window.setInterval(() => tick((value) => value + 1), 1000)
    return () => window.clearInterval(timer)
  }, [live])
  if (!live && !steps.length) return null
  const toolCount = steps.filter((step) => step.tool).length
  if (failed && !toolCount) return null // 什么都没做成：下面的出错原因已经说清楚了
  const failures = steps.filter((step) => step.status === 'failed').length
  const start = steps[0]?.startedAt
  const end = live ? Date.now() : Math.max(0, ...steps.map((step) => step.finishedAt ?? step.startedAt))
  const elapsed = start === undefined ? undefined : Math.max(0, Math.floor((end - start) / 1000))
  const activeTool = steps.find((step) => step.tool && step.status === 'running')
  const label = live ? activeTool?.label || doing || '正在生成回复' : stopped ? '已停止' : failed ? '执行失败' : failures ? failures + ' 项执行失败' : toolCount ? '完成了 ' + toolCount + ' 次工具调用' : '执行完成'
  const Icon = failed || failures ? CircleAlert : stopped ? Square : Check
  return (
    <div className="mb-1 w-full min-w-0" aria-label="Agent 执行过程">
      <Disclosure lead={live ? undefined : <Icon aria-hidden className="size-3.5" />} label={label} live={live} meta={elapsed === undefined ? undefined : elapsed + ' 秒'}>
        {steps.length > 0 && steps.map((step) => <ToolRow key={step.key} step={step} />)}
      </Disclosure>
    </div>
  )
}
