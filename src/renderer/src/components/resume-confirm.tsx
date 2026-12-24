/** 上次复核没做完，又点了「重新复核」：问清楚是接着做，还是整篇从头来。 */
import { useSyncExternalStore } from 'react'
import type { Covered } from '@shared/covered'
import type { DocRecord } from '@shared/types'
import { CoverList } from '@/components/cover-confirm'
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/components/ui/alert-dialog'

type How = 'resume' | 'fresh'
interface Ask { /** 上次没做完的几篇 */ docs: DocRecord[]; /** 这次一共选了几篇 */ total: number; covered: Covered }
let asking: (Ask & { done(how: How | null): void }) | null = null
const listeners = new Set<() => void>()
const set = (next: typeof asking) => { asking = next; listeners.forEach((l) => l()) }

export function askResume(ask: Ask): Promise<How | null> {
  asking?.done(null)
  return new Promise((resolve) => set({ ...ask, done: (how) => { set(null); resolve(how) } }))
}

export function ResumeConfirm() {
  const ask = useSyncExternalStore((l) => (listeners.add(l), () => void listeners.delete(l)), () => asking)
  const one = ask?.docs.length === 1 && ask.total === 1 ? ask.docs[0] : null
  return (
    <AlertDialog open={!!ask} onOpenChange={(open) => { if (!open) ask?.done(null) }}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>接着上次的复核做？</AlertDialogTitle>
          <AlertDialogDescription>{one ? (one.reviewLeft ? `上次${one.reviewLeft}。` : '上次的复核没做完，进度还在。') : ask && `选中的 ${ask.total} 篇里，有 ${ask.docs.length} 篇上次没做完。`}</AlertDialogDescription>
        </AlertDialogHeader>
        <dl className="grid gap-3 text-sm leading-relaxed">
          <div><dt className="font-medium">从断点继续</dt><dd className="text-muted-foreground">改好的、看过的都保留，只做剩下的。</dd></div>
          <div><dt className="font-medium">从头开始</dt><dd className="text-muted-foreground">在现在的稿子上整篇重新对照一遍，上次的进度不再保留。</dd></div>
        </dl>
        {ask && <CoverList covered={ask.covered} />}
        <AlertDialogFooter>
          <AlertDialogCancel>取消</AlertDialogCancel>
          <AlertDialogAction variant="outline" onClick={() => ask?.done('fresh')}>从头开始</AlertDialogAction>
          <AlertDialogAction autoFocus onClick={() => ask?.done('resume')}>从断点继续</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}
