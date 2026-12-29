/** 跟 AI 说话的框共用的一套：打「/」用提示词和命令、填空、按 ↑ 找回说过的话。对话栏、笔记页、划词问 AI 都接它。 */
import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent, type ReactNode, type RefObject } from 'react'
import { X } from 'lucide-react'
import type { ChatMode } from '@shared/types'
import { LEAD, matchCommands, parseCommand, type SlashCommand } from '@shared/work'
import { nextBlank, promptTitle, readyPrompts, searchPrompts, type Prompt } from '@shared/prompts'
import { PromptForm } from '@/components/prompt-form'
import { SlashMenu, useSlashMenu, type SlashItem } from '@/components/slash-menu'
import { Button } from '@/components/ui/button'
import { managePrompts, usePrompts } from '@/lib/prompts'

const NONE: SlashCommand[] = []
/** 框里的字来自哪条提示词；和没发出去的字一样，换页签、换文档都留着 */
const origins = new Map<string, string>()

export function useAsking({ keep, mode, value, onValue, input, past, commands = NONE, inline, onCommand, onSay }: {
  /** 哪一个框 */
  keep: string
  /** 提示词只在「提问」里用；修改靠偏好，「/」只有命令 */
  mode: ChatMode
  value: string
  onValue(value: string): void
  input: RefObject<HTMLTextAreaElement | null>
  /** 说过的话，旧的在前 */
  past: string[]
  commands?: SlashCommand[]
  inline?: boolean
  onCommand?(command: SlashCommand): void
  /** 发出去；现在发不了返回 false，字留在框里 */
  onSay(message: string, prompt?: string): boolean
}) {
  const id = useId()
  const prompts = usePrompts()
  const [, redraw] = useState(0)
  const [form, setForm] = useState<Partial<Prompt> | null>(null)
  const back = useRef(0)
  const origin = value ? origins.get(keep) : undefined
  useEffect(() => { if (!value) origins.delete(keep) }, [value, keep])
  useEffect(() => { setForm(null); back.current = 0 }, [keep])

  const found = useMemo((): SlashItem[] => {
    if (!LEAD.test(value) || value.includes('\n')) return []
    const typed = commands.length ? parseCommand(value) : null
    // 命令已经打全了、后面在写内容：不拿提示词去占回车键
    const rest = mode === 'edit' || typed && (typed.do !== 'start' || /\s/.test(value)) ? [] : searchPrompts(readyPrompts(prompts), value.slice(1))
    return [...matchCommands(commands, value).map((command) => ({ command })), ...rest.map((prompt) => ({ prompt }))]
  }, [value, commands, prompts, mode])

  const caret = (from: number, to = from) => requestAnimationFrame(() => { const el = input.current; el?.focus({ preventScroll: true }); el?.setSelectionRange(from, to) })
  /** 选中下一个空；没有空返回 false */
  const toBlank = (text: string, from = 0) => { const b = nextBlank(text, from); if (b) caret(b.from, b.to); return !!b }
  const put = (p: Prompt) => {
    menu.close(p.text)
    origins.set(keep, promptTitle(p))
    onValue(p.text)
    redraw((n) => n + 1)
    if (!toBlank(p.text)) caret(p.text.length)
  }
  const pick = (item: SlashItem, change: boolean) => {
    if (item.command) return onCommand?.(item.command)
    const p = item.prompt
    if (change || nextBlank(p.text) || !onSay(p.text.trim(), promptTitle(p))) return put(p)
    onValue('')
  }
  const menu = useSlashMenu(found, value, mode === 'ask' && value.length === 1 && LEAD.test(value), pick)

  const send = () => {
    const message = value.trim()
    if (!message || (origin && toBlank(value))) return
    if (onSay(message, origin)) { back.current = 0; onValue('') }
  }
  /** 框空着，或者框里就是刚找回来的那句：↑ 更早，↓ 更近，到头回到空的 */
  const recall = (e: KeyboardEvent): boolean => {
    const up = e.key === 'ArrowUp'
    if ((!up && e.key !== 'ArrowDown') || e.metaKey || e.ctrlKey || e.altKey || e.shiftKey || e.nativeEvent.isComposing) return false
    const el = input.current
    const held = !!back.current && value === past[past.length - back.current] && el?.selectionStart === value.length
    if (value && !held) return false
    const to = (value ? back.current : 0) + (up ? 1 : -1)
    if (to < 0 || (to > past.length && !held)) return false
    e.preventDefault()
    if (to > past.length) return true // 最早的一句了，别让光标跳到开头
    back.current = to
    const text = to ? past[past.length - to] : ''
    origins.delete(keep)
    menu.close(text)
    onValue(text)
    caret(text.length)
    return true
  }
  const onKey = (e: KeyboardEvent): boolean => {
    if (menu.onKeyDown(e) || recall(e)) return true
    if (e.key === 'Tab' && !e.shiftKey && !e.nativeEvent.isComposing && origin && toBlank(value, input.current?.selectionEnd)) { e.preventDefault(); return true }
    return false
  }
  const clear = () => { if (LEAD.test(value)) onValue('') }
  const closeForm = () => { setForm(null); input.current?.focus({ preventScroll: true }) }
  const above: ReactNode = form ? <PromptForm start={form} inline={inline} onDone={closeForm} />
    : menu.open && <SlashMenu id={id} items={menu.items} active={menu.active} inline={inline} onHover={menu.setAt} onPick={pick} {...(mode === 'ask' && { onNew: () => { clear(); setForm({}) }, onManage: () => { clear(); managePrompts() } })} />
  return {
    /** 弹在框上面的菜单，或新建提示词的小卡片 */
    above,
    /** 框里是哪条提示词 */
    origin,
    drop: () => { onValue(''); caret(0) },
    onKey, send,
    /** 把说过的一句存成提示词 */
    save: (text: string) => setForm({ text }),
    field: { onBlur: () => menu.close(), 'aria-haspopup': 'listbox', 'aria-controls': menu.open ? id : undefined, 'aria-activedescendant': menu.items.length ? `${id}-${menu.active}` : undefined } as const
  }
}

/** 框的上沿：现在用的是哪条提示词 */
export const Origin = ({ name, onDrop }: { name: string; onDrop(): void }) => (
  <div data-origin="" className="flex min-h-9 items-center gap-1 border-b py-1 pr-1.5 pl-3 text-xs">
    <span className="min-w-0 flex-1 truncate font-medium">{name}</span>
    <Button type="button" size="icon-xs" variant="ghost" className="text-muted-foreground" aria-label="不用这条" title="不用这条" onClick={onDrop}><X /></Button>
  </div>
)
