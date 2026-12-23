import { useEffect, useState, type CSSProperties } from 'react'
import { ArrowLeft, BookOpen, RotateCcw } from 'lucide-react'
import type { ConvertEvent, DocRecord } from '@shared/types'
import { AgentLine, ReviewSteps, reviewHeadline, Step, type StepState } from '@/components/review-steps'
import { Markdown } from '@/components/markdown'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'

/** 已经跑了多久。不报还剩多久：每一页要不要改、改几次，事先不知道。 */
function Elapsed({ since }: { since: number }) {
  const [, tick] = useState(0)
  useEffect(() => { const timer = setInterval(() => tick((n) => n + 1), 15_000); return () => clearInterval(timer) }, [])
  const minutes = Math.floor((Date.now() - since) / 60_000)
  return <span className="text-muted-foreground shrink-0 text-xs tabular-nums">{minutes < 1 ? '刚开始' : minutes < 60 ? `已用 ${minutes} 分钟` : `已用 ${Math.floor(minutes / 60)} 小时 ${minutes % 60} 分`}</span>
}

/** 复核时先读现在的稿子。只能看：这时改了稿子，复核结果就写不回去。 */
function Draft({ doc, headline, onBack }: { doc: DocRecord; headline: string; onBack(): void }) {
  const [text, setText] = useState<string | null>(null)
  const [error, setError] = useState(false)
  const file = doc.files[0]
  useEffect(() => {
    let alive = true
    void window.yi.library.read(doc.id, file).then((t) => alive && setText(t), () => alive && setError(true))
    return () => { alive = false }
  }, [doc.id, file])
  return (
    <div className="flex h-full flex-col">
      <div className="flex h-11 shrink-0 items-center gap-3 border-b px-3">
        <Button variant="ghost" size="sm" autoFocus onClick={onBack}><ArrowLeft /> 回到进度</Button>
        <p role="status" className="text-muted-foreground min-w-0 truncate text-xs">{headline}。这是复核前的稿子，只能看，复核完再改。</p>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto" data-draft="" tabIndex={0}>
        <div className="reading-column px-8 py-10" style={{ '--beside': 0 } as CSSProperties}>
          {error ? <p className="text-destructive text-sm">稿子没有读出来，回到进度再试一次。</p> : text !== null && <Markdown docId={doc.id}>{text}</Markdown>}
        </div>
      </div>
    </div>
  )
}

export function ConvertStatus({ doc, event }: { doc: DocRecord; event?: ConvertEvent }) {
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

  if (reading && doc.reviewing && !failed) return <Draft doc={doc} headline={headline} onBack={() => setReading(false)} />
  return (
    <div className="h-full overflow-y-auto" data-convert="">
      <div className="mx-auto flex w-full max-w-2xl flex-col px-8 pt-[clamp(2rem,7vh,6rem)]">
        <header className="mb-5">
          <div role="status"><h2 className="font-serif text-[1.75rem] leading-tight font-semibold text-balance tabular-nums">{headline}</h2></div>
          <div className="mt-2 flex items-baseline justify-between gap-6">
            <p className="text-muted-foreground min-w-0 text-sm">{sub || doc.title}</p>
            {!idle && !failed && event?.flow && <Elapsed since={event.flow.startedAt} />}
          </div>
        </header>
        {failed ? <p className="text-destructive text-sm break-words select-text">{doc.error}</p> : (
          <div className="border-t">
            {!doc.reviewing && (
              <ol className={cn('divide-y', at === 2 && 'border-b')}>
                <Step name="提取版面、公式与图片" state={state(0)} count={at === 0 && total ? `${current}/${total} 页` : ''} />
                <Step name="整理排版" state={state(1)} count={at === 1 && total ? `${current}/${total} 段` : ''} lines={at === 1 && agents.length ? agents.filter((a) => !a.done || a.failed).map((a) => <AgentLine key={a.name} agent={a} />) : undefined} />
                {at !== 2 && <Step name="Agent 复核" state="todo" />}
              </ol>
            )}
            {(doc.reviewing || at === 2) && <ReviewSteps flow={idle ? undefined : event?.flow} agents={idle ? [] : agents} />}
          </div>
        )}
        {/* 按钮贴着底边，内容再长也够得着 */}
        <footer className={cn('bg-background sticky bottom-0 flex gap-2 pt-4 pb-6', failed ? 'mt-2' : 'border-t')}>
          {failed ? doc.hasPdf && <Button onClick={() => void window.yi.convert.retry(doc.id)}><RotateCcw /> 重试</Button> : (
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
