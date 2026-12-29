import { useEffect, useRef, useState, type KeyboardEvent } from 'react'
import type { SlashCommand } from '@shared/work'
import { promptTitle, type Prompt } from '@shared/prompts'
import { Blanks } from '@/components/prompt-text'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'

export type SlashItem = { command: SlashCommand; prompt?: undefined } | { prompt: Prompt; command?: undefined }

/** 输入框打「/」弹出的菜单。按键先问 onKeyDown，菜单用掉了就返回 true。bare 是只打了一个斜杠：什么都没有也开着，能去新建。 */
export function useSlashMenu(found: SlashItem[], draft: string, bare: boolean, onPick: (item: SlashItem, change: boolean) => void) {
  const [at, setAt] = useState(0)
  /** 按 Esc 收起的那句话；再改字又会打开 */
  const [closed, setClosed] = useState<string>()
  const items = closed === draft ? [] : found
  const open = closed !== draft && (bare || items.length > 0)
  useEffect(() => { setAt(0); setClosed((c) => (c === draft ? c : undefined)) }, [draft])
  const active = Math.min(at, items.length - 1)
  const onKeyDown = (e: KeyboardEvent): boolean => {
    if (!open || e.nativeEvent.isComposing) return false
    if (e.key === 'Escape') { setClosed(draft); e.stopPropagation() }
    else if (!items.length) return false
    else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') setAt((active + (e.key === 'ArrowDown' ? 1 : items.length - 1)) % items.length)
    else if ((e.key === 'Enter' && !e.shiftKey) || (e.key === 'Tab' && !e.shiftKey)) onPick(items[active], e.key === 'Tab')
    else return false
    e.preventDefault()
    return true
  }
  return { open, items, active, setAt, onKeyDown, close: (text = draft) => setClosed(text) }
}

const ROW = 'cursor-default rounded-md px-2.5 text-sm select-none'

export function SlashMenu({ id, items, active, inline, onHover, onPick, onNew, onManage }: {
  id: string; items: SlashItem[]; active: number
  /** 排在框的上面，不浮起来（小纸条里） */
  inline?: boolean
  onHover(index: number): void; onPick(item: SlashItem, change: boolean): void; onNew?(): void; onManage?(): void
}) {
  const list = useRef<HTMLUListElement>(null)
  useEffect(() => { list.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' }) }, [active])
  const keep = (e: React.MouseEvent) => e.preventDefault()
  return (
    <div data-slash-menu="" className={cn('flex min-h-0 flex-col', inline ? 'border-b' : 'bg-popover text-popover-foreground motion-safe:animate-in motion-safe:fade-in-0 motion-safe:slide-in-from-bottom-1 absolute inset-x-0 bottom-full z-20 mb-2 overflow-hidden rounded-xl border shadow-lg duration-150')}>
      <ul data-lane="" ref={list} id={id} role="listbox" aria-label="命令" className={cn('min-h-0 overflow-auto overscroll-contain', items.length > 0 && 'p-1', inline ? 'max-h-56' : 'max-h-80')}>
        {items.map((item, index) => {
          const on = index === active
          const row = { id: `${id}-${index}`, role: 'option', 'aria-selected': on, onMouseMove: () => { if (!on) onHover(index) }, onMouseDown: (e: React.MouseEvent) => { e.preventDefault(); if (!e.button) onPick(item, false) } }
          return item.command ? (
            <li key={'/' + item.command.name} {...row} className={cn(ROW, 'flex min-h-8 items-center gap-2 py-1', on && 'bg-accent')}>
              <span className="shrink-0 font-medium">/{item.command.name}</span>
              {item.command.argument && <span className="text-muted-foreground shrink-0">{item.command.argument}</span>}
              <span className="text-muted-foreground ml-auto min-w-0 truncate text-xs">{item.command.description}</span>
            </li>
          ) : (
            <li key={item.prompt.id} {...row} className={cn(ROW, 'relative py-1.5', on && 'bg-accent', items[index - 1]?.command && 'mt-2 before:absolute before:inset-x-1.5 before:-top-1 before:h-px before:bg-border')}>
              <span className="block truncate font-medium">{promptTitle(item.prompt)}</span>
              <span className={cn('text-muted-foreground text-xs leading-[1.125rem]', on ? 'line-clamp-4 whitespace-pre-line' : 'block truncate')}><Blanks text={item.prompt.text.trim()} /></span>
            </li>
          )
        })}
      </ul>
      {onNew && <div className={cn('text-muted-foreground flex shrink-0 gap-0.5 p-1', items.length > 0 && 'border-t')} onMouseDown={keep}>
        <Button type="button" size="xs" variant="ghost" onClick={onNew}>新建</Button>
        <Button type="button" size="xs" variant="ghost" onClick={onManage}>管理</Button>
      </div>}
    </div>
  )
}
