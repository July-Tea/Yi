/** 要换掉的段落上有批注时，先问一声：说清会动到哪几句。 */
import { useSyncExternalStore } from 'react'
import { coverText, type Covered } from '@shared/covered'
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/components/ui/alert-dialog'

interface Ask { title: string; /** 会发生什么；后面接着列出受影响的批注 */ what: string; action: string; covered: Covered }
let asking: (Ask & { done(ok: boolean): void }) | null = null
const listeners = new Set<() => void>()
const set = (next: typeof asking) => { asking = next; listeners.forEach((l) => l()) }

/** 没有会被动到的东西就直接放行。 */
export function confirmCover(ask: Ask): Promise<boolean> {
  if (!ask.covered.marks.length && !ask.covered.manual) return Promise.resolve(true)
  asking?.done(false)
  return new Promise((resolve) => set({ ...ask, done: (ok) => { set(null); resolve(ok) } }))
}

const SHOWN = 3
export function CoverList({ covered }: { covered: Covered }) {
  const { marks } = covered
  if (!marks.length) return null
  return (
    <div className="grid gap-2 text-sm" data-covered="">
      {marks.slice(0, SHOWN).map((m) => <p key={m.id} data-mark-color={m.color} className="yi-quote line-clamp-2 border-l-[3px] pl-2.5">{m.quote}</p>)}
      <p className="text-muted-foreground text-xs leading-relaxed">{marks.length > SHOWN && `另有 ${marks.length - SHOWN} 处。`}批注不会删掉；新的文字里找不到这句话时，仍留在右侧的「批注」里。</p>
    </div>
  )
}

export function CoverConfirm() {
  const ask = useSyncExternalStore((l) => (listeners.add(l), () => void listeners.delete(l)), () => asking)
  return (
    <AlertDialog open={!!ask} onOpenChange={(open) => { if (!open) ask?.done(false) }}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{ask?.title}</AlertDialogTitle>
          <AlertDialogDescription>{ask?.what}{ask && ask.covered.marks.length > 0 && `上面有 ${coverText({ ...ask.covered, manual: 0 })}：`}</AlertDialogDescription>
        </AlertDialogHeader>
        {ask && <CoverList covered={ask.covered} />}
        <AlertDialogFooter>
          <AlertDialogCancel>取消</AlertDialogCancel>
          <AlertDialogAction onClick={() => ask?.done(true)}>{ask?.action}</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}
