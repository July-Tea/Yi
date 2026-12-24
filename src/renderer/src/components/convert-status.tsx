import { useEffect, useState } from 'react'
import { BookOpen, RotateCcw } from 'lucide-react'
import type { ConvertEvent, DocRecord, ClaudeLimit } from '@shared/types'
import { AgentLine, ReviewSteps, reviewHeadline, Step, type StepState } from '@/components/review-steps'
import { LiveDraft } from '@/components/live-draft'
import { Button } from '@/components/ui/button'
import { leftOf, useClaude, whenOf } from '@/lib/claude'
import { cn } from '@/lib/utils'

/** 已经跑了多久。不报还剩多久：每一页要不要改、改几次，事先不知道。 */
function Elapsed({ since }: { since: number }) {
  const [, tick] = useState(0)
  useEffect(() => { const timer = setInterval(() => tick((n) => n + 1), 15_000); return () => clearInterval(timer) }, [])
  const minutes = Math.floor((Date.now() - since) / 60_000)
  return <span className="text-muted-foreground shrink-0 text-xs tabular-nums">{minutes < 1 ? '刚开始' : minutes < 60 ? `已用 ${minutes} 分钟` : `已用 ${Math.floor(minutes / 60)} 小时 ${minutes % 60} 分`}</span>
}

/** Claude Code 各项额度还剩多少 */
export const Left = ({ limits }: { limits?: ClaudeLimit[] }) => !!limits?.length && (
  <div data-left="" title={limits.map((l) => `${l.name}额度剩 ${leftOf(l)}%${l.resets ? `，${whenOf(l.resets)} 恢复` : ''}`).join('\n')} className="flex gap-3">
    {limits.map((l) => <span key={l.name} className={cn(leftOf(l) < 10 && 'text-destructive')}>{l.name}剩 {leftOf(l)}%</span>)}
  </div>
)

/** 靠右两行：上面是模型和用时，下面是 Claude Code 还剩多少额度。用接口模型时只有上面一行 */
function Using({ name = '', since }: { name?: string; since: number }) {
  const { status } = useClaude(name.startsWith('Claude Code'))
  return (
    <div className="text-muted-foreground grid shrink-0 justify-items-end gap-y-1 text-xs leading-5 tabular-nums">
      <div className="flex items-center gap-3">
        {name && <span className="max-w-56 truncate" data-using="" title="正在用的模型">{name}</span>}
        <Elapsed since={since} />
      </div>
      <Left limits={status?.limits} />
    </div>
  )
}

export function ConvertStatus({ doc, event, onAgain }: { doc: DocRecord; event?: ConvertEvent; onAgain(): void }) {
  const [reading, setReading] = useState(false)
  const failed = doc.stage === 'failed'
  const queued = doc.stage === 'queued'
  /** 上一段做完了，在等下一段的名额 */
  const waiting = !queued && !!event?.waiting
  const idle = queued || waiting
  const total = event?.total ?? 0
  const current = event?.current ?? 0
  const at = queued ? -1 : ['extracting', 'cleaning', 'reviewing'].indexOf(event?.stage ?? '')
  const agents = event?.agents ?? []

  const [headline, sub] = failed ? ['转换失败', '']
    : idle ? ['排队中', '前面的文档处理完后会自动开始']
    : at === 0 ? ['正在提取版面、公式与图片', total ? '' : '通常要一到两分钟，可以先做别的事']
    : at === 1 ? ['正在整理排版', '接上断开的段落，理顺标题和注释']
    : at === 2 ? reviewHeadline(event)
    : [event?.message ?? '准备中', '']
  const state = (i: number): StepState => (at > i ? 'done' : at === i && !idle ? 'now' : 'todo')

  if (reading && doc.reviewing && !failed) return <LiveDraft doc={doc} headline={headline} onBack={() => setReading(false)} />
  return (
    <div className="h-full overflow-y-auto" data-convert="">
      <div className="mx-auto flex w-full max-w-2xl flex-col px-8 pt-[clamp(2rem,7vh,6rem)]">
        <header className="mb-5">
          <div role="status"><h2 className="font-serif text-[1.75rem] leading-tight font-semibold text-balance tabular-nums">{headline}</h2></div>
          <div className="mt-2 flex items-start justify-between gap-6">
            <p className="text-muted-foreground min-w-0 text-sm">{sub || doc.title}</p>
            {!idle && !failed && event?.flow && <Using key={event.flow.using} name={event.flow.using} since={event.flow.startedAt} />}
          </div>
        </header>
        {failed ? <p className="text-destructive text-sm break-words select-text">{doc.error}</p> : (
          <div className="border-t">
            {!doc.reviewing && (
              <ol className={cn('divide-y', at === 2 && 'border-b')}>
                <Step name="提取版面、公式与图片" state={state(0)} count={at === 0 && total ? `${current}/${total} 页` : ''} />
                <Step name="整理排版" state={state(1)} count={at === 1 && total ? `${current}/${total} 段` : ''} lines={at === 1 && agents.length ? agents.filter((a) => !a.done || a.failed).map((a) => <AgentLine key={a.name} agent={a} />) : undefined} />
              </ol>
            )}
            {(doc.reviewing || at === 2) && <ReviewSteps flow={idle ? undefined : event?.flow} agents={idle ? [] : agents} />}
          </div>
        )}
        {/* 按钮贴着底边，内容再长也够得着 */}
        <footer className={cn('bg-background sticky bottom-0 flex gap-2 pt-4 pb-6', failed ? 'mt-2' : 'border-t')}>
          {failed ? doc.hasPdf && <Button onClick={onAgain}><RotateCcw /> 重新识别</Button> : (
            <>
              {doc.reviewing && !!doc.files.length && <Button variant="outline" onClick={() => setReading(true)}><BookOpen /> 先读现在的稿子</Button>}
              <Button variant={doc.reviewing && doc.files.length ? 'ghost' : 'outline'} className="text-muted-foreground" onClick={() => void window.yi.convert.cancel(doc.id)}>{doc.reviewing ? '取消复核' : '取消'}</Button>
            </>
          )}
        </footer>
      </div>
    </div>
  )
}
