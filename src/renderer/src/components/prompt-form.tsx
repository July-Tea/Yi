/** 一条提示词怎么写：设置页和发送框上面的小卡片共用。 */
import { useEffect, useRef, useState } from 'react'
import { nameFrom, type Prompt } from '@shared/prompts'
import { FillArea } from '@/components/prompt-text'
import { Button } from '@/components/ui/button'
import { changePrompts, newPrompt } from '@/lib/prompts'
import { cn } from '@/lib/utils'

/** 用在哪；至少留一处 */
export function PromptUse({ value, onChange }: { value: Pick<Prompt, 'ask' | 'edit'>; onChange(patch: Partial<Prompt>): void }) {
  const one = (key: 'ask' | 'edit', label: string) => (
    <button type="button" aria-pressed={value[key]} className={cn('focus-visible:ring-ring/50 rounded-md border px-2.5 py-0.5 text-xs leading-[1.125rem] outline-none focus-visible:ring-2', value[key] ? 'border-foreground font-medium' : 'text-muted-foreground hover:text-foreground')}
      onClick={() => { if (!value[key] || value[key === 'ask' ? 'edit' : 'ask']) onChange({ [key]: !value[key] }) }}>{label}</button>
  )
  return <div role="group" aria-label="用在" className="flex items-center gap-1.5"><span className="text-muted-foreground mr-0.5 text-xs">用在</span>{one('ask', '研究')}{one('edit', '修改')}</div>
}

export const PROMPT_TEXT = 'yi-serif placeholder:text-muted-foreground/70 field-sizing-content text-base leading-[1.85]'

/** 就地存一条；保存后排到最后 */
export function PromptForm({ start, inline, onDone }: { start: Partial<Prompt>; inline?: boolean; onDone(): void }) {
  const [p, setP] = useState(() => newPrompt({ name: start.text ? nameFrom(start.text) : '', ...start }))
  const name = useRef<HTMLInputElement>(null)
  const set = (patch: Partial<Prompt>) => setP((v) => ({ ...v, ...patch }))
  useEffect(() => { name.current?.focus({ preventScroll: true }); name.current?.select() }, [])
  const ready = !!p.name.trim() && !!p.text.trim()
  const save = () => { if (!ready) return; changePrompts((list) => [...list, { ...p, name: p.name.trim(), text: p.text.trim() }]); onDone() }
  return (
    <div role="group" aria-label="新提示词" className={cn('flex min-h-0 flex-col', inline ? 'border-b' : 'bg-popover absolute inset-x-0 bottom-full z-20 mb-2 rounded-xl border shadow-lg')}
      onKeyDown={(e) => {
        if (e.nativeEvent.isComposing) return
        if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); onDone() }
        else if (e.key === 'Enter' && (e.metaKey || e.target === name.current)) { e.preventDefault(); e.stopPropagation(); save() }
      }}>
      <div data-lane="" className="min-h-0 overflow-auto px-3.5 pt-3">
        <input ref={name} aria-label="名字" placeholder="名字" value={p.name} onChange={(e) => set({ name: e.target.value })} className="placeholder:text-muted-foreground/70 w-full bg-transparent text-[.9375rem] leading-6 font-semibold outline-none" />
        <div className="mt-1 flex"><FillArea fill aria-label="内容" placeholder="内容" value={p.text} onChange={(e) => set({ text: e.target.value })} className={cn(PROMPT_TEXT, 'max-h-56 min-h-20 pb-3 text-[.9375rem]')} /></div>
      </div>
      <div className="flex shrink-0 items-center gap-1 border-t p-1.5 pl-3.5">
        <PromptUse value={p} onChange={set} />
        <span className="flex-1" />
        <Button type="button" size="xs" variant="ghost" className="text-muted-foreground" onClick={onDone}>取消</Button>
        <Button type="button" size="xs" disabled={!ready} onClick={save}>保存</Button>
      </div>
    </div>
  )
}
