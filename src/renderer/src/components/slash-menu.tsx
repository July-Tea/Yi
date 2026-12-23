import { useEffect, useRef, useState, type KeyboardEvent } from 'react'
import { matchCommands, type SlashCommand } from '@shared/work'
import { cn } from '@/lib/utils'

/** 输入框打「/」弹出的命令菜单。按键先问 onKeyDown，菜单用掉了就返回 true。 */
export function useSlashMenu(commands: SlashCommand[], draft: string, onPick: (command: SlashCommand) => void) {
  const [at, setAt] = useState(0)
  /** 按 Esc 收起的那句话；再改字又会打开 */
  const [closed, setClosed] = useState<string>()
  const items = closed === draft ? [] : matchCommands(commands, draft)
  useEffect(() => { setAt(0); setClosed((c) => (c === draft ? c : undefined)) }, [draft])
  const active = Math.min(at, items.length - 1)
  const onKeyDown = (e: KeyboardEvent): boolean => {
    if (!items.length || e.nativeEvent.isComposing) return false
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') setAt((active + (e.key === 'ArrowDown' ? 1 : items.length - 1)) % items.length)
    else if ((e.key === 'Enter' && !e.shiftKey) || (e.key === 'Tab' && !e.shiftKey)) onPick(items[active])
    else if (e.key === 'Escape') { setClosed(draft); e.stopPropagation() }
    else return false
    e.preventDefault()
    return true
  }
  return { items, active, setAt, onKeyDown, close: () => setClosed(draft) }
}

export function SlashMenu({ id, items, active, onHover, onPick }: { id: string; items: SlashCommand[]; active: number; onHover(index: number): void; onPick(command: SlashCommand): void }) {
  const list = useRef<HTMLUListElement>(null)
  useEffect(() => { list.current?.children[active]?.scrollIntoView({ block: 'nearest' }) }, [active])
  if (!items.length) return null
  return (
    <ul ref={list} id={id} role="listbox" aria-label="命令" className="bg-popover text-popover-foreground motion-safe:animate-in motion-safe:fade-in-0 motion-safe:slide-in-from-bottom-1 absolute inset-x-0 bottom-full z-20 mb-2 max-h-60 overflow-auto rounded-lg border p-1 shadow-md duration-150">
      {items.map((command, index) => (
        <li key={command.name} id={`${id}-${index}`} role="option" aria-selected={index === active}
          onMouseMove={() => index !== active && onHover(index)}
          onMouseDown={(e) => { e.preventDefault(); onPick(command) }}
          className={cn('flex min-h-8 cursor-default items-center gap-2 rounded-md px-2 py-1 text-sm select-none', index === active && 'bg-accent')}>
          <span className="shrink-0 font-medium">/{command.name}</span>
          {command.argument && <span className="text-muted-foreground shrink-0">{command.argument}</span>}
          <span className="text-muted-foreground ml-auto min-w-0 truncate text-xs">{command.description}</span>
        </li>
      ))}
    </ul>
  )
}
