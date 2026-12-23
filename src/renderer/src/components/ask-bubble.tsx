/** 从按钮上冒出来的一句问话：删东西之前确认一下。样子是聊天气泡，尾巴指着刚才点的按钮。 */
import { useRef, type ReactNode } from 'react'
import { Popover } from 'radix-ui'
import { Button } from '@/components/ui/button'

interface Props {
  open: boolean
  onOpenChange(open: boolean): void
  title: string
  /** 会丢什么、留什么 */
  children: ReactNode
  action: string
  onConfirm(): void
  /** 点了会冒出气泡的按钮 */
  trigger: ReactNode
}

export function AskBubble({ open, onOpenChange, title, children, action, onConfirm, trigger }: Props) {
  const keep = useRef<HTMLButtonElement>(null)
  return (
    <Popover.Root open={open} onOpenChange={onOpenChange}>
      <Popover.Trigger asChild>{trigger}</Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          side="bottom" align="end" sideOffset={0} collisionPadding={8} arrowPadding={4} aria-label={title}
          // 按钮靠着窗口右边：右上角收小，尾巴才放得下，不然会被自动藏掉
          // 先停在「留着」上：连按回车不会误删
          onOpenAutoFocus={(e) => { e.preventDefault(); keep.current?.focus() }}
          className="bg-popover text-popover-foreground z-50 w-64 origin-(--radix-popover-content-transform-origin) rounded-2xl rounded-tr-sm border px-4 pt-3 pb-3 text-sm shadow-lg outline-none select-none data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=closed]:zoom-out-90 data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=open]:zoom-in-75"
        >
          <p className="font-medium">{title}</p>
          <div className="text-muted-foreground mt-1 leading-relaxed">{children}</div>
          <div className="mt-3 flex justify-end gap-1.5">
            <Button ref={keep} variant="ghost" size="sm" className="h-7 rounded-full px-3" onClick={() => onOpenChange(false)}>留着</Button>
            <Button size="sm" className="h-7 rounded-full px-3" onClick={() => { onOpenChange(false); onConfirm() }}>{action}</Button>
          </div>
          <Popover.Arrow asChild width={18} height={9}>
            {/* 往上压 1px 盖住气泡的边线，尾巴和气泡连成一体 */}
            <svg viewBox="0 0 18 9" className="block -translate-y-px overflow-visible"><path d="M0 0C5 0 6.5 3 8 7.2c.4 1.1 1.6 1.1 2 0C11.5 3 13 0 18 0" className="fill-popover stroke-border" /></svg>
          </Popover.Arrow>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  )
}
