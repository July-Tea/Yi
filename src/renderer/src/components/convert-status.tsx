import { motion } from 'motion/react'
import { AlertCircle, Check, Clock, Loader2, RotateCcw, X } from 'lucide-react'
import type { ConvertEvent, DocRecord } from '@shared/types'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from '@/components/ui/card'
import { Progress } from '@/components/ui/progress'

export function ConvertStatus({ doc, event }: { doc: DocRecord; event?: ConvertEvent }) {
  const failed = doc.stage === 'failed'
  const queued = doc.stage === 'queued'
  /** 上一段做完了，在等下一段的名额 */
  const waiting = !queued && !!event?.waiting
  const total = event?.total ?? 0
  const all = [['extracting', '提取版面、公式与图片'], ['cleaning', '整理 Markdown 排版'], ['reviewing', 'Agent 复核']] as const
  const steps = doc.reviewing ? all.slice(2) : all
  const at = steps.findIndex(([k]) => k === event?.stage)
  const fraction = total ? (event?.current ?? 0) / total : 0
  const value = queued ? 0 : event?.stage === 'extracting' ? (total ? 2 + 8 * fraction : 5) : event?.stage === 'reviewing' ? 80 + 20 * fraction : total ? 10 + 70 * fraction : 10

  return (
    <div className="flex h-full items-center justify-center p-8">
      <motion.div initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }} className="w-full max-w-md">
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              {failed ? <AlertCircle className="text-destructive size-5" /> : <Loader2 className="size-5 animate-spin" />}
              {failed ? '转换失败' : queued ? '排队中' : event?.message ?? '准备中…'}
            </CardTitle>
            <CardDescription className="truncate">{doc.title}</CardDescription>
          </CardHeader>
          <CardContent className="space-y-2">
            {failed ? (
              <p className="text-destructive text-sm break-words select-text">{doc.error}</p>
            ) : (
              <>
                <ol className="text-muted-foreground mb-3 space-y-1.5 text-sm">
                  {steps.map(([k, label], i) => {
                    const state = queued ? 'todo' : i === at ? 'now' : i < at ? 'done' : 'todo'
                    return (
                      <li key={k} className={state === 'now' ? 'text-foreground flex items-center gap-2' : 'flex items-center gap-2'}>
                        {state === 'done' ? <Check className="text-signal size-4" /> : state === 'now' ? (waiting ? <Clock className="text-muted-foreground size-4" /> : <Loader2 className="size-4 animate-spin" />) : <span className="size-4 rounded-full border" />}
                        {label}
                      </li>
                    )
                  })}
                </ol>
                <Progress value={value} className="*:data-[slot=progress-indicator]:bg-signal" />
                <p className="text-muted-foreground text-xs">
                  {queued || waiting ? '前面的文档处理完后会自动开始' : event?.stage === 'extracting' ? (total ? `已提取 ${event.current}/${total} 页` : '通常需要一到两分钟，可以先做别的事') : event?.stage === 'reviewing' ? (total ? `已完成 ${event?.current}/${total} 个 Agent` : '正在准备页面') : total ? `整理段落 ${event?.current}/${total}` : '正在准备'}
                </p>
                {!queued && !waiting && !!event?.agents?.length && (
                  <ul className="yi-agents max-h-40 space-y-1 overflow-auto border-t pt-2 text-xs" aria-label="进展">
                    {/* 正在跑的排前面：列表有高度限制，新开始的不能被压在下面 */}
                    {[...event.agents.filter((a) => !a.done), ...event.agents.filter((a) => a.done).reverse()].map((a) => (
                      <li key={a.name} className="flex items-start gap-2 [&>svg]:mt-0.5">
                        {a.failed ? <AlertCircle className="text-destructive size-3 shrink-0" /> : a.done ? <Check className="text-signal size-3 shrink-0" /> : <Loader2 className="size-3 shrink-0 animate-spin" />}
                        <span className="w-16 shrink-0">{a.name}</span>
                        <span className={a.failed ? 'min-w-0 break-words' : 'text-muted-foreground line-clamp-2 min-w-0 break-words'}>{a.doing}</span>
                      </li>
                    ))}
                  </ul>
                )}
              </>
            )}
          </CardContent>
          <CardFooter className="gap-2">
            {failed ? (
              doc.hasPdf && <Button onClick={() => void window.yi.convert.retry(doc.id)}><RotateCcw /> 重试</Button>
            ) : (
              <Button variant="outline" onClick={() => void window.yi.convert.cancel(doc.id)}><X /> 取消</Button>
            )}
          </CardFooter>
        </Card>
      </motion.div>
    </div>
  )
}
