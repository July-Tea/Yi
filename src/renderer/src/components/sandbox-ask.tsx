import { Globe, ShieldAlert } from 'lucide-react'
import type { SandboxAsk } from '@shared/types'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'

/** 沙箱要联网或提权，等用户点头。转录页和「研究」共用 */
export function SandboxAskCard({ ask, onAnswer, className }: { ask: SandboxAsk; onAnswer(allow: boolean): void; className?: string }) {
  return (
    <section role="alertdialog" aria-label={ask.outside ? '提权请求' : '联网请求'} className={cn('rounded-lg border p-3 shadow-sm', className)}>
      <h3 className="flex items-center gap-2 text-sm font-medium">{ask.outside ? <ShieldAlert aria-hidden className="text-destructive size-4 shrink-0" /> : <Globe aria-hidden className="text-signal size-4 shrink-0" />}<span className="min-w-0 break-all">{ask.outside ? '允许在沙箱外运行吗？' : ask.host ? `允许访问 ${ask.host} 吗？` : '允许这条命令联网吗？'}</span></h3>
      {ask.reason && <p className="mt-2 text-xs break-words select-text">{ask.reason}</p>}
      {ask.command && <pre className="bg-muted/50 mt-2 max-h-28 overflow-auto rounded-md px-2.5 py-2 font-mono text-xs break-words whitespace-pre-wrap select-text">{ask.command}</pre>}
      <p className="text-muted-foreground mt-2 text-xs">{ask.outside ? '这条命令能读写你电脑上的任何文件、访问任何网站。只放行这一次。' : `${ask.host ? '允许后，这一篇再访问它不用再问。' : '只放行这一条命令。'}能读写的仍只有工作文件夹。`}</p>
      <div className="mt-3 flex justify-end gap-2">
        <Button size="sm" variant="outline" onClick={() => onAnswer(false)}>不允许</Button>
        <Button size="sm" onClick={() => onAnswer(true)}>允许</Button>
      </div>
    </section>
  )
}
