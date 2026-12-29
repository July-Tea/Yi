/** 「指令」页的标题栏：和左边「设置」同一条横带，右头是关闭。里面放页签，或者返回和这一条的操作。 */
import type { ReactNode } from 'react'
import { X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { DialogClose } from '@/components/ui/dialog'
import { cn } from '@/lib/utils'

export const RuleHead = ({ className, children }: { className?: string; children: ReactNode }) => (
  <header className={cn('flex h-12 shrink-0 items-center justify-between gap-2 border-b pr-3', className)}>
    {children}
    <DialogClose asChild>
      <Button variant="ghost" size="icon" className="text-muted-foreground hover:text-foreground size-7" aria-label="关闭设置"><X className="size-4" /></Button>
    </DialogClose>
  </header>
)
