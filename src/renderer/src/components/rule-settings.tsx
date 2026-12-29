/** 设置里的「指令」：转录是一直生效的偏好，提问是打「/」才用的提示词。 */
import { useState } from 'react'
import { PreferenceSettings } from '@/components/preference-settings'
import { PromptEditor, PromptList } from '@/components/prompt-settings'
import { ScrollArea } from '@/components/ui/scroll-area'
import { RuleHead } from '@/components/rule-head'
import { cn } from '@/lib/utils'

export type RuleSide = 'scribe' | 'ask'
const SIDES = [['scribe', '转录'], ['ask', '提问']] as const

export function RuleSettings({ side, onSide }: { side: RuleSide; onSide(side: RuleSide): void }) {
  /** 正在写的那条提示词 */
  const [open, setOpen] = useState<string>()
  /** 刚从哪条回来：焦点还给它 */
  const [last, setLast] = useState<string>()
  if (side === 'ask' && open) return <PromptEditor id={open} onBack={() => { setLast(open); setOpen(undefined) }} />
  return (
    <div data-rules="" className="flex min-h-0 flex-1 flex-col">
      <h3 className="sr-only">指令</h3>
      <RuleHead className="pl-8">
        <div role="radiogroup" aria-label="指令" className="flex h-full gap-5">
          {SIDES.map(([id, title]) => (
            <button key={id} type="button" role="radio" aria-checked={side === id} onClick={() => { setLast(undefined); onSide(id) }}
              className={cn('focus-visible:ring-ring relative text-sm outline-none after:absolute after:inset-x-0 after:-bottom-px after:h-0.5 focus-visible:ring-2 focus-visible:ring-inset', side === id ? 'after:bg-foreground font-semibold' : 'text-muted-foreground hover:text-foreground')}>
              {title}
            </button>
          ))}
        </div>
      </RuleHead>
      <ScrollArea className="min-h-0 flex-1">
        <div className="px-8 pt-5 pb-8">{side === 'scribe' ? <PreferenceSettings /> : <PromptList last={last} onOpen={setOpen} />}</div>
      </ScrollArea>
    </div>
  )
}
