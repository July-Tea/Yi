/** AI 这一轮写进笔记的：只有一处的是一张回执，多处的按章节列成单子；能去看，能一处处撤销，也能全部撤销。 */
import { useState } from 'react'
import { ChevronRight, LayoutPanelTop, NotebookPen, Undo2 } from 'lucide-react'
import { citesIn, plainSentence } from '@shared/cite'
import { orderedDiff } from '@shared/diff'
import { headingAt, patchOf, placeEdit } from '@shared/notes'
import type { Wrote } from '@shared/types'
import { groupWrote, isLayout, wroteChange } from '@shared/wrote'
import { Answer } from '@/components/answer'
import { Head, Line, Sections } from '@/components/change-sheet'
import { ChangeText, PIECE } from '@/components/change-text'
import { Button } from '@/components/ui/button'
import { mathHtml } from '@/lib/inline-math'
import { flipWrote, showWrote, useNote, wroteTitle } from '@/lib/notes'
import { cn } from '@/lib/utils'

const withoutCites = (text: string) => citesIn(text).reverse().reduce((s, c) => s.slice(0, c.from) + s.slice(c.to), text)
/** 头一句正文，不带标题和出处 */
function firstWords(text: string): string {
  const block = withoutCites(text).split(/\n\s*\n|\n(?=#)/).map((b) => b.replace(/^#{1,6} .*\n?/, '').trim()).find((b) => b && !/^(?:<!--|\||!\[|```|\$\$)/.test(b))
  return plainSentence(block ?? '').slice(0, 160)
}
const plainHead = (s: string) => s.replace(/[*_`#]/g, '').trim()
/** 上面已经写着的标题不再说一遍 */
const withoutHeads = (text: string, heads: (string | undefined)[]) => { let s = text; for (let m; (m = /^#{1,6} +(.+)\n+(?=\S)/.exec(s)) && heads.includes(plainHead(m[1])); ) s = s.slice(m[0].length); return s }

/** list 是同一件事的几处：几次排版并成一张 */
function Receipt({ docId, list, onFlip }: { docId: string; list: Wrote[]; onFlip(undone: boolean): void }) {
  const [open, setOpen] = useState(false)
  const last = list[list.length - 1]
  const title = wroteTitle(last)
  const said = last.text.trim() || last.patch?.was.trim() || ''
  const Icon = last.layout ? LayoutPanelTop : NotebookPen
  return (
    <section data-receipt="" aria-label={title}>
      <button type="button" aria-expanded={open} aria-label={title} onClick={() => setOpen(!open)} className="hover:bg-muted/60 focus-visible:ring-ring flex w-full items-start gap-2.5 px-3 py-2 text-left outline-none focus-visible:ring-2 focus-visible:ring-inset">
        <Icon aria-hidden className="text-muted-foreground mt-[3px] size-4 shrink-0" />
        <span className="min-w-0 flex-1">
          <span className="block truncate leading-[1.375rem] font-medium">{title}</span>
          {!open && !last.layout && said && <span className="yi-serif text-muted-foreground block truncate text-[.8125rem] leading-5" dangerouslySetInnerHTML={{ __html: mathHtml(firstWords(said)) }} />}
        </span>
        <ChevronRight aria-hidden className={cn('text-muted-foreground mt-1 size-3.5 shrink-0 motion-safe:transition-transform', open && 'rotate-90')} />
      </button>
      {open && !last.layout && said && <div data-lane="" className={cn('max-h-96 overflow-auto overscroll-contain pr-3 pb-1.5 pl-[2.375rem]', !last.text.trim() && 'yi-diff-del')}><Answer docId={docId}>{withoutHeads(said, [last.under, last.within])}</Answer></div>}
      {open && (
        <div className="flex pr-2 pb-2 pl-[1.875rem]">
          <Button size="xs" variant="ghost" onClick={() => void showWrote(docId, last.patch)}>在笔记里看</Button>
          {list.some((w) => w.patch) && <Button size="xs" variant="ghost" className="text-muted-foreground" onClick={() => onFlip(true)}>撤销</Button>}
        </div>
      )}
    </section>
  )
}

/** 单子里的一处：整段新写的照样子排，改写的在原句里标出来；点文字去笔记里看 */
function NotePiece({ docId, w, heads }: { docId: string; w: Wrote; heads: string[] }) {
  const note = useNote(docId)
  const go = w.undone ? undefined : () => void showWrote(docId, w.patch)
  const { before, after } = wroteChange(w, note?.text ?? null)
  const block = 'focus-visible:ring-ring rounded outline-none focus-visible:ring-2'
  /** 里面有页码这样能点的，不能整个做成按钮 */
  const press = go && { tabIndex: 0, title: '在笔记里看', onClick: (e: React.MouseEvent) => { if (!(e.target as Element).closest('a, button, .yi-cite') && getSelection()?.isCollapsed !== false) go() }, onKeyDown: (e: React.KeyboardEvent) => { if (e.key === 'Enter' && e.target === e.currentTarget) go() } }
  if (isLayout(w)) return <button type="button" disabled={!go} title={go && '在笔记里看'} onClick={go} className={cn(block, 'yi-serif not-disabled:hover:bg-muted block w-full truncate text-left leading-6')} dangerouslySetInnerHTML={{ __html: mathHtml(firstWords(after ?? before ?? '')) || '调整了排版' }} />
  if (before === undefined || after === undefined) {
    const said = withoutHeads(after ?? before ?? '', heads)
    return <div data-change={after === undefined ? 'del' : 'add'} {...press} className={cn(block, PIECE, go && 'hover:bg-muted cursor-pointer', after === undefined && 'yi-diff-del')}><Answer docId={docId}>{said}</Answer></div>
  }
  const steps = orderedDiff(withoutCites(before), withoutCites(after)).filter((s) => s.kind !== 'same')
  if (!steps.length) return <div {...press} className={cn(block, PIECE, go && 'hover:bg-muted cursor-pointer')}><Answer docId={docId}>{after}</Answer></div>
  return <div className="grid min-w-0 gap-1.5">{steps.map((s, i) => <ChangeText key={i} docId={docId} before={'before' in s ? s.before : undefined} after={'after' in s ? s.after : undefined} where="在笔记里看" onGo={go} />)}</div>
}

export function NoteChanges({ docId, wrote = [], latest, live, writing, doing, onChange }: { docId: string; wrote?: Wrote[]; latest: boolean; live?: boolean; /** 正在写哪一处 */ writing: string; /** 没在写时在做什么 */ doing: string; onChange(next: Wrote[]): void }) {
  const [fold, setFold] = useState<{ latest: boolean; open: boolean } | null>(null)
  const [working, setWorking] = useState(false)
  const open = fold?.latest === latest ? fold.open : latest // 聊到后面去了就收起来
  const groups = groupWrote(wrote)
  const all = groups.flatMap((g) => g.list).sort((a, b) => a - b)
  if (live) {
    if (!all.length && !writing) return null
    return (
      <div data-writing="" className="flex min-h-10 items-center gap-2.5 px-3 py-1.5">
        <NotebookPen aria-hidden className="text-muted-foreground size-4 shrink-0" />
        <span className="text-muted-foreground min-w-0 flex-1 truncate"><span className="agent-activity-shimmer">{writing || doing}</span></span>
        {all.length > 0 && <span className="text-muted-foreground shrink-0 text-xs tabular-nums">已写 {all.length} 处</span>}
      </div>
    )
  }
  if (!all.length) return null
  /** 撤销或恢复这几处；笔记里对不上了就不动 */
  const flip = async (list: number[], undone: boolean) => {
    setWorking(true)
    const todo = list.filter((i) => !!wrote[i].undone !== undone)
    if (await flipWrote(docId, todo.flatMap((i) => wrote[i].patch ?? []), !undone)) onChange(wrote.map((w, i) => (todo.includes(i) ? { ...w, undone } : w)))
    setWorking(false)
  }
  const texts = all.filter((i) => !isLayout(wrote[i]))
  const looks = all.filter((i) => isLayout(wrote[i]))
  if (all.every((i) => wrote[i].undone)) {
    return <div data-receipt="undone"><Line icon={Undo2} quiet right={<Button size="xs" variant="ghost" disabled={working} onClick={() => void flip(all, false)}>恢复</Button>}>{texts.length ? '已从笔记撤销' : '已撤销笔记的排版'}</Line></div>
  }
  if (all.length === 1 || !texts.length) return <Receipt docId={docId} list={all.map((i) => (isLayout(wrote[i]) ? { ...wrote[i], layout: true } : wrote[i]))} onFlip={(undone) => void flip(all, undone)} />
  const kept = (list: number[]) => list.filter((i) => !wrote[i].undone).length
  const title = '笔记' + [kept(texts) && `改了 ${kept(texts)} 处`, kept(looks) && `排版 ${kept(looks)} 处`].filter(Boolean).join('，')
  return (
    <section data-receipt="" aria-label="写进笔记的内容" className="min-w-0 divide-y">
      <Head icon={NotebookPen} title={title} open={open} quiet={!latest} onToggle={() => setFold({ latest, open: !open })}
        right={all.some((i) => wrote[i].patch) && <Button size="xs" variant="ghost" className="text-muted-foreground" disabled={working} onClick={() => void flip(all, true)}>全部撤销</Button>} />
      {open && <Sections drop="撤销这处" icon={Undo2} gone="已撤销" disabled={working} groups={groups.map((g) => ({
        key: g.layout ? 'look' : 'at ' + g.title,
        title: g.title || '开头',
        pieces: g.list.map((i) => {
          const w = wrote[i]
          return { key: i, title: w.under && w.under !== g.title ? w.under : undefined, off: !!w.undone, onFlip: w.patch && (() => void flip([i], !w.undone)), body: <NotePiece docId={docId} w={w} heads={[g.title, w.under ?? '']} /> }
        })
      }))} />}
    </section>
  )
}

/** 正在往笔记里写：写在哪个标题下；没在写就是空的 */
export function useWriting(docId: string): string {
  const note = useNote(docId)
  if (!note?.draft) return ''
  const spot = placeEdit(note.text, note.draft)
  const after = 'error' in spot ? null : note.text.slice(0, spot.from) + spot.insert + note.text.slice(spot.to)
  const under = after && headingAt(after, patchOf(note.text, after))
  return under ? `正在写「${under}」` : '正在写笔记'
}
