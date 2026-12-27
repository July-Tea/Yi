/** 一轮里改了什么，合成一张单子：头一行说改了几处，下面一节一行，点开看每一处。写笔记和改稿子共用。 */
import { useState, type ReactNode } from 'react'
import { ChevronRight, RotateCcw } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'

const RING = 'outline-none focus-visible:ring-ring focus-visible:ring-2 focus-visible:ring-inset'
type Icon = typeof RotateCcw

/** 单子里的一行：图标、说了什么、右边的按钮 */
export function Line({ icon: Icon, quiet, children, right }: { icon: Icon; quiet?: boolean; children: ReactNode; right?: ReactNode }) {
  return (
    <div className="flex min-h-10 items-center gap-2.5 py-1.5 pr-2 pl-3">
      <Icon aria-hidden className="text-muted-foreground size-4 shrink-0" />
      <span className={cn('min-w-0 flex-1 break-words', quiet && 'text-muted-foreground')}>{children}</span>
      {right}
    </div>
  )
}

/** 头一行：点它收起、展开整张单子。quiet 是已经聊到后面去了，灰着 */
export function Head({ icon: Icon, title, open, quiet, onToggle, right }: { icon: Icon; title: string; open: boolean; quiet?: boolean; onToggle(): void; right?: ReactNode }) {
  return (
    <div className="flex min-h-10 items-stretch">
      <button type="button" aria-expanded={open} onClick={onToggle} className={cn(RING, 'hover:bg-muted/60 flex min-w-0 flex-1 items-center gap-2.5 py-1.5 pr-3 pl-3 text-left')}>
        <Icon aria-hidden className="text-muted-foreground size-4 shrink-0" />
        <span className={cn('min-w-0 flex-1 tabular-nums', quiet && !open ? 'text-muted-foreground' : 'font-medium')}>{title}</span>
        {!open && <ChevronRight aria-hidden className="text-muted-foreground size-3.5 shrink-0" />}
      </button>
      {open && right && <div className="flex items-center pr-2">{right}</div>}
    </div>
  )
}

export interface SheetPiece {
  key: string | number
  /** 小标题；和这一节同名的不写 */
  title?: string
  /** 算几处 */
  n?: number
  /** 去掉了 */
  off?: boolean
  body: ReactNode
  /** 没有就不能单独去掉 */
  onFlip?(): void
}
export interface SheetGroup { key: string | number; title: string; pieces: SheetPiece[] }

const MANY = 5
const sum = (list: SheetPiece[]) => list.reduce((n, p) => n + (p.n ?? 1), 0)
/** 一节一行，一次只开一节。first：先把第一节打开 */
export function Sections({ groups, first, drop, icon: Icon, gone, disabled }: { groups: SheetGroup[]; first?: boolean; /** 去掉一处的按钮叫什么 */ drop: string; icon: Icon; /** 一节全去掉了怎么说 */ gone: string; disabled?: boolean }) {
  const [open, setOpen] = useState<string | number | null>(first ? groups[0]?.key ?? null : null)
  const [all, setAll] = useState(false)
  const cut = !all && groups.length > MANY + 1
  return (
    <>
      {(cut ? groups.slice(0, MANY) : groups).map((g) => {
        const off = sum(g.pieces.filter((p) => p.off))
        const kept = sum(g.pieces) - off
        const shown = open === g.key
        return (
          <div key={g.key} data-change-group="">
            <button type="button" aria-expanded={shown} onClick={() => setOpen(shown ? null : g.key)} className={cn(RING, 'hover:bg-muted/60 flex min-h-9 w-full items-center gap-2.5 py-1.5 pr-3 pl-[2.375rem] text-left')}>
              <span className="min-w-0 flex-1 truncate">{g.title}</span>
              <span className="text-muted-foreground shrink-0 text-xs tabular-nums">{!off ? `${kept} 处` : kept ? `${kept} 处，去掉 ${off} 处` : gone}</span>
              <ChevronRight aria-hidden className={cn('text-muted-foreground size-3.5 shrink-0 motion-safe:transition-transform', shown && 'rotate-90')} />
            </button>
            {shown && (
              <div className="grid min-w-0 pb-1.5 pl-[2.375rem]">
                {g.pieces.map((p) => (
                  <div key={p.key} data-change-piece={p.off ? 'off' : ''} className="group/piece relative min-w-0 pt-1 pr-11 pb-2">
                    <div className={cn('min-w-0', p.off && 'opacity-45')}>
                      {p.title && <p className="text-muted-foreground truncate text-xs leading-5">{p.title}</p>}
                      {p.body}
                    </div>
                    {p.onFlip && (
                      <Button size="icon-xs" variant="ghost" disabled={disabled} aria-label={p.off ? '恢复这处' : drop} title={p.off ? '恢复这处' : drop} onClick={p.onFlip}
                        className={cn('text-muted-foreground absolute top-1 right-2', !p.off && 'opacity-0 group-hover/piece:opacity-100 focus-visible:opacity-100')}>{p.off ? <RotateCcw /> : <Icon />}</Button>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
        )
      })}
      {cut && <button type="button" onClick={() => setAll(true)} className={cn(RING, 'text-muted-foreground hover:bg-muted/60 hover:text-foreground min-h-9 w-full py-1.5 pr-3 pl-[2.375rem] text-left text-xs')}>还有 {groups.length - MANY} 节</button>}
    </>
  )
}
