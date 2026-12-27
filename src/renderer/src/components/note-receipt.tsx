/** AI 写进笔记的一处，在回答下面留一张回执：写在哪、写了什么，能去看、能撤销。 */
import { useState } from 'react'
import { ChevronRight, LayoutPanelTop, NotebookPen, Undo2 } from 'lucide-react'
import { citesIn, plainSentence } from '@shared/cite'
import { headingAt, patchOf, placeEdit } from '@shared/notes'
import type { Wrote } from '@shared/types'
import { Answer } from '@/components/answer'
import { Button } from '@/components/ui/button'
import { mathHtml } from '@/lib/inline-math'
import { flipWrote, showWrote, useNote, wroteTitle } from '@/lib/notes'
import { cn } from '@/lib/utils'

const ROW = 'bg-card overflow-hidden rounded-lg border text-sm'

/** 头一句正文，不带标题和出处 */
function firstWords(text: string): string {
  let bare = text
  for (const c of citesIn(text).reverse()) bare = bare.slice(0, c.from) + bare.slice(c.to)
  const block = bare.split(/\n\s*\n|\n(?=#)/).map((b) => b.replace(/^#{1,6} .*\n?/, '').trim()).find((b) => b && !/^(?:<!--|\||!\[|```|\$\$)/.test(b))
  return plainSentence(block ?? '').slice(0, 160)
}

/** list 是同一件事的几处：几次排版并成一张 */
function Receipt({ docId, list, onFlip }: { docId: string; list: Wrote[]; onFlip(undone: boolean): void }) {
  const [open, setOpen] = useState(false)
  const [working, setWorking] = useState(false)
  const last = list[list.length - 1]
  const undone = !!last.undone
  const patches = list.flatMap((w) => w.patch ?? [])
  const title = wroteTitle(last)
  const flip = async () => {
    setWorking(true)
    if (await flipWrote(docId, patches, undone)) { setOpen(false); onFlip(!undone) }
    setWorking(false)
  }
  if (undone) {
    return (
      <div data-receipt="undone" className={cn(ROW, 'flex min-h-10 items-center gap-2.5 py-1 pr-2 pl-3')}>
        <Undo2 aria-hidden className="text-muted-foreground size-4 shrink-0" />
        <span className="text-muted-foreground min-w-0 flex-1 truncate">{last.layout ? '已撤销笔记的排版' : '已从笔记撤销'}</span>
        <Button size="xs" variant="ghost" disabled={working} onClick={() => void flip()}>恢复</Button>
      </div>
    )
  }
  const said = last.text.trim() || last.patch?.was.trim() || ''
  // 标题上面已经写着，不再说一遍
  const body = said.replace(/^#{1,6} +(.+)\n+(?=\S)/, (all, head: string) => (head.replace(/[*_`#]/g, '').trim() === last.under ? '' : all))
  const Icon = last.layout ? LayoutPanelTop : NotebookPen
  return (
    <section data-receipt="" className={ROW} aria-label={title}>
      <button type="button" aria-expanded={open} aria-label={title} onClick={() => setOpen(!open)} className="hover:bg-muted/60 focus-visible:ring-ring flex w-full items-start gap-2.5 px-3 py-2 text-left outline-none focus-visible:ring-2 focus-visible:ring-inset">
        <Icon aria-hidden className="text-muted-foreground mt-[3px] size-4 shrink-0" />
        <span className="min-w-0 flex-1">
          <span className="block truncate leading-[1.375rem] font-medium">{title}</span>
          {!open && !last.layout && said && <span className="yi-serif text-muted-foreground block truncate text-[.8125rem] leading-5" dangerouslySetInnerHTML={{ __html: mathHtml(firstWords(said)) }} />}
        </span>
        <ChevronRight aria-hidden className={cn('text-muted-foreground mt-1 size-3.5 shrink-0 motion-safe:transition-transform', open && 'rotate-90')} />
      </button>
      {open && !last.layout && said && <div className={cn('max-h-96 overflow-auto overscroll-contain pr-3 pb-1.5 pl-[2.375rem]', !last.text.trim() && 'yi-diff-del')}><Answer docId={docId}>{body}</Answer></div>}
      {open && (
        <div className="flex pr-2 pb-2 pl-[1.875rem]">
          <Button size="xs" variant="ghost" onClick={() => void showWrote(docId, last.patch)}>在笔记里看</Button>
          {patches.length > 0 && <Button size="xs" variant="ghost" className="text-muted-foreground" disabled={working} onClick={() => void flip()}>撤销</Button>}
        </div>
      )}
    </section>
  )
}

/** 以前的记录只有一句「调整了排版」 */
const isLayout = (w: Wrote) => !!w.layout || (!w.patch && w.text === '调整了排版')
export function NoteReceipts({ docId, wrote = [], onChange }: { docId: string; wrote?: Wrote[]; onChange(next: Wrote[]): void }) {
  const groups: number[][] = []
  wrote.forEach((w, i) => {
    if (w.what !== 'note') return
    const last = groups.at(-1)
    if (last && isLayout(w) && isLayout(wrote[last[0]]) && !!w.undone === !!wrote[last[0]].undone) last.push(i)
    else groups.push([i])
  })
  return groups.map((g) => (
    <Receipt key={g[0]} docId={docId} list={g.map((i) => (isLayout(wrote[i]) ? { ...wrote[i], layout: true } : wrote[i]))} onFlip={(undone) => onChange(wrote.map((w, i) => (g.includes(i) ? { ...w, undone } : w)))} />
  ))
}

/** 正在往笔记里写：写在哪个标题下；没在写就是空的 */
export function useWriting(docId: string): string {
  const note = useNote(docId)
  if (!note?.draft) return ''
  const spot = placeEdit(note.text, note.draft)
  const after = 'error' in spot ? null : note.text.slice(0, spot.from) + spot.insert + note.text.slice(spot.to)
  const under = after && headingAt(after, patchOf(note.text, after))
  return `正在写进笔记${under ? `「${under}」` : ''}`
}
