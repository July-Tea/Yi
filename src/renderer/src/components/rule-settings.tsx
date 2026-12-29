/** 设置里的「指令」：转录是一直生效的偏好，研究是打「/」才用的提示词。 */
import { useState } from 'react'
import { PreferenceSettings } from '@/components/preference-settings'
import { PromptEditor, PromptList } from '@/components/prompt-settings'
import { ScrollArea } from '@/components/ui/scroll-area'
import { Segmented } from '@/components/settings-row'

export type RuleSide = 'scribe' | 'ask'
const SIDES = [['scribe', '转录'], ['ask', '研究']] as const

export function RuleSettings({ side, onSide }: { side: RuleSide; onSide(side: RuleSide): void }) {
  /** 正在写的那条提示词 */
  const [open, setOpen] = useState<string>()
  /** 刚从哪条回来：焦点还给它 */
  const [last, setLast] = useState<string>()
  if (side === 'ask' && open) return <PromptEditor id={open} onBack={() => { setLast(open); setOpen(undefined) }} />
  return (
    <div data-rules="" className="flex min-h-0 flex-1 flex-col">
      <div className="px-8 pt-5 pb-4"><Segmented label="指令" value={side} options={SIDES} onChange={(v) => { setLast(undefined); onSide(v) }} /></div>
      <ScrollArea className="min-h-0 flex-1">
        <div className="px-8 pb-8">{side === 'scribe' ? <PreferenceSettings /> : <PromptList last={last} onOpen={setOpen} />}</div>
      </ScrollArea>
    </div>
  )
}
