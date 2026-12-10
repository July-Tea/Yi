import { motion } from 'motion/react'
import { AlertCircle, Check, Loader2, RotateCcw, X } from 'lucide-react'
import type { ConvertEvent, DocRecord } from '@shared/types'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from '@/components/ui/card'
import { Progress } from '@/components/ui/progress'

export function ConvertStatus({ doc, event }: { doc: DocRecord; event?: ConvertEvent }) {
  const failed = doc.stage === 'failed'
  const total = event?.total ?? 0
  const value = event?.stage === 'extracting' ? 5 : total ? 10 + (90 * (event?.current ?? 0)) / total : 10

  return (
    <div className="flex h-full items-center justify-center p-8">
      <motion.div initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }} className="w-full max-w-md">
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              {failed ? <AlertCircle className="text-destructive size-5" /> : <Loader2 className="size-5 animate-spin" />}
              {failed ? '转换失败' : event?.message ?? '准备中…'}
            </CardTitle>
            <CardDescription className="truncate">{doc.title}</CardDescription>
          </CardHeader>
          <CardContent className="space-y-2">
            {failed ? (
              <p className="text-destructive text-sm break-words">{doc.error}</p>
            ) : (
              <>
                <ol className="text-muted-foreground mb-3 space-y-1.5 text-sm">
                  {[['extracting', '提取版面、公式与图片'], ['cleaning', '整理 Markdown 排版']].map(([k, label]) => {
                    const state = event?.stage === k ? 'now' : k === 'extracting' ? 'done' : 'todo'
                    return (
                      <li key={k} className={state === 'now' ? 'text-foreground flex items-center gap-2' : 'flex items-center gap-2'}>
                        {state === 'done' ? <Check className="text-signal size-4" /> : state === 'now' ? <Loader2 className="size-4 animate-spin" /> : <span className="size-4 rounded-full border" />}
                        {label}
                      </li>
                    )
                  })}
                </ol>
                <Progress value={value} className="*:data-[slot=progress-indicator]:bg-signal" />
                <p className="text-muted-foreground text-xs">
                  {event?.stage === 'extracting' ? '通常需要一到两分钟，可以先做别的事' : total ? `整理段落 ${event?.current}/${total}` : '正在准备'}
                </p>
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
