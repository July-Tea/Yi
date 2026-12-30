/** 面板最底下跟 AI 说话的框：对话栏和笔记页用同一个。要用户决定的事、引用的一段，都收在它的上沿。 */
import type { ComponentProps, ReactNode, RefObject } from 'react'
import { ArrowUp, Square, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { FillArea } from '@/components/prompt-text'
import { mathHtml } from '@/lib/inline-math'

const clean = (s: string) => s.replace(/\s+/g, ' ').trim()
/** 引用的一段论文：正文字体，最多两行 */
export function Quoted({ text }: { text: string }) {
  return <p className="yi-serif text-muted-foreground line-clamp-2 text-[.8125rem] leading-5" lang={/[\u3400-\u9fff]/.test(text) ? 'zh-CN' : 'en'} dangerouslySetInnerHTML={{ __html: mathHtml(clean(text).slice(0, 400)) }} />
}

/** 上沿的一行 */
export const Notice = ({ children }: { children: ReactNode }) => <div className="flex min-h-9 items-center gap-1 border-b py-1 pr-1.5 pl-3 text-xs">{children}</div>

export function AskBox({ input, value, onValue, onSend, sendable, sendLabel = '发送', onStop, action, quote, onUnquote, menu, fill = false, onKey, children, ...field }: {
  input: RefObject<HTMLTextAreaElement | null>
  value: string
  onValue(value: string): void
  onSend(): void
  sendable: boolean
  sendLabel?: string
  /** 正在答、能停下时才给：发送键换成停止 */
  onStop?(): void
  /** 发送键这会儿是别的用处：暂停、继续 */
  action?: { label: string; icon: ReactNode; disabled?: boolean; onClick(): void }
  quote?: string
  onUnquote?(): void
  /** 框上面弹出来的命令菜单 */
  menu?: ReactNode
  /** 框里是提示词：空显示成色块 */
  fill?: boolean
  /** 按键先问它；用掉了返回 true */
  onKey?(e: React.KeyboardEvent): boolean
  /** 上沿的几行 */
  children?: ReactNode
} & Omit<ComponentProps<'textarea'>, 'ref' | 'value' | 'onChange' | 'onKeyDown'>) {
  return (
    <div className="shrink-0 px-3 pt-1 pb-3">
      <div className="relative mx-auto max-w-[40rem]">
        {menu}
        <form data-ask-box="" className="bg-card focus-within:border-foreground/35 overflow-hidden rounded-xl border shadow-xs" onSubmit={(e) => { e.preventDefault(); onSend() }}>
          {children}
          {quote && (
            <div data-quoted="" className="flex items-start gap-1.5 pt-2 pr-1.5 pl-3">
              <div className="min-w-0 flex-1"><Quoted text={quote} /></div>
              <Button type="button" size="icon-xs" variant="ghost" className="text-muted-foreground -mt-0.5" aria-label="不引用这段" title="不引用这段" onClick={onUnquote}><X /></Button>
            </div>
          )}
          <div className="flex items-end p-1">
            <FillArea
              ref={input} fill={fill} rows={1} value={value} onChange={(e) => onValue(e.target.value)}
              onKeyDown={(e) => {
                if (onKey?.(e)) return
                // 输入法选词时的回车不算发送
                if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); onSend() }
              }}
              className="placeholder:text-muted-foreground field-sizing-content max-h-36 min-h-8 py-1.5 pr-1 pl-2 text-sm leading-5"
              {...field}
            />
            {action
              ? <Button key={action.label} type="button" size="icon-sm" className="m-0.5 size-7 rounded-full" aria-label={action.label} title={action.label} disabled={action.disabled} onClick={action.onClick}>{action.icon}</Button>
              : onStop
              ? <Button key="stop" type="button" size="icon-sm" className="m-0.5 size-7 rounded-full" aria-label="停止" onClick={onStop}><Square className="size-3 fill-current" /></Button>
              : <Button key="send" type="submit" size="icon-sm" className="m-0.5 size-7 rounded-full" aria-label={sendLabel} disabled={!sendable}><ArrowUp className="size-4" /></Button>}
          </div>
        </form>
      </div>
    </div>
  )
}
