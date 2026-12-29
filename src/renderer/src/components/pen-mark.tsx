/** 「修改」的那支铅笔：正在改，笔下一直在划线；改好了等你采纳，线留着。 */
import { Pencil } from 'lucide-react'
import { cn } from '@/lib/utils'

export type PenState = 'idle' | 'busy' | 'waiting'

export const PenMark = ({ state, className }: { state: PenState; className?: string }) => (
  <span aria-hidden data-pen={state} data-waiting={state === 'waiting' ? '' : undefined} className={cn('relative block size-3.5 shrink-0', className)}>
    <Pencil className="size-full" />
    {state !== 'idle' && <span className={cn('bg-signal absolute inset-x-0 -bottom-[3px] h-[1.5px] origin-left rounded-full', state === 'busy' && 'yi-pen-line')} />}
  </span>
)
