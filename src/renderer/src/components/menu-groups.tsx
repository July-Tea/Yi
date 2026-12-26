/** 右键菜单的内容：几组，组间一条线；一项里还有几项的，展开成二级菜单。预览、编辑、笔记共用。 */
import type { ReactNode } from 'react'
import { ContextMenuItem, ContextMenuSeparator, ContextMenuSub, ContextMenuSubContent, ContextMenuSubTrigger } from '@/components/ui/context-menu'
import { cn } from '@/lib/utils'

export interface MenuItem { label: string; icon?: ReactNode; /** 快捷键 */ keys?: string; danger?: boolean; /** 现在就是这样 */ on?: boolean; run?(): unknown; items?: MenuItem[][] }

export function MenuGroups({ groups, onPick }: { groups: MenuItem[][]; onPick(item: MenuItem): void }) {
  const shown = groups.map((g) => g.filter((x) => x.run || x.items?.some((i) => i.length))).filter((g) => g.length)
  return shown.map((group, g) => [
    g > 0 && <ContextMenuSeparator key={`line-${g}`} />,
    ...group.map((item) => item.items ? (
      <ContextMenuSub key={item.label}>
        <ContextMenuSubTrigger>{item.icon} {item.label}</ContextMenuSubTrigger>
        <ContextMenuSubContent className="min-w-36"><MenuGroups groups={item.items} onPick={onPick} /></ContextMenuSubContent>
      </ContextMenuSub>
    ) : (
      <ContextMenuItem key={item.label} variant={item.danger ? 'destructive' : 'default'} data-on={item.on ? '' : undefined} aria-label={item.label} onSelect={() => onPick(item)}>
        {item.icon} <span className={cn(item.on && 'text-signal font-medium')}>{item.label}</span>
        {item.keys && <kbd className="text-muted-foreground ml-auto pl-6 font-sans text-xs">{item.keys}</kbd>}
      </ContextMenuItem>
    ))
  ])
}
