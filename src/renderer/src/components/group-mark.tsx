import { useMemo } from 'react'
import { Columns2, Columns3, Columns4 } from 'lucide-react'
import { groupsOf, hiddenRows } from '@shared/columns'
import { cn } from '@/lib/utils'

/** 某一段在并排的一组里：n 是几栏；start、end 是不是这一栏的头尾；first 是不是整组第一段。 */
export interface InGroup { n: number; start: boolean; end: boolean; first: boolean }

/** 逐段显示的页面用：并排的标记不当成一段，段号也跳过它们。 */
export function useGroups(blocks: string[]) {
  return useMemo(() => {
    const hidden = hiddenRows(blocks)
    const groups = new Map<number, InGroup>()
    for (const g of groupsOf(blocks)) g.columns.forEach((c) => c.forEach((i, j) => groups.set(i, { n: g.columns.length, start: !j, end: j === c.length - 1, first: i === g.columns.flat()[0] })))
    let n = 0
    const numbers = blocks.map((_, i) => (hidden.has(i) ? n : ++n))
    return { hidden, groups, number: (i: number) => numbers[i] ?? i + 1 }
  }, [blocks])
}

/** 段落旁的一道细线：同一栏连着，换栏断开。 */
export function GroupLine({ at, className }: { at?: InGroup; className?: string }) {
  return at ? <span aria-hidden data-group={at.n} className={cn('bg-foreground/20 pointer-events-none absolute w-0.5 rounded-full', at.start ? 'top-2' : 'top-0', at.end ? 'bottom-2' : 'bottom-0', className)} /> : null
}
export function GroupIcon({ at }: { at?: InGroup }) {
  if (!at?.first) return null
  const Icon = at.n > 3 ? Columns4 : at.n > 2 ? Columns3 : Columns2
  return <Icon role="img" aria-label={`${at.n} 栏并排`} className="text-muted-foreground/70 size-3" />
}
