/**
 * 笔记的历史：盖在笔记页上就地看。每一版用当时写下的那句话来认，点开看这一版加了什么、删了什么。
 * 页面窄时列表在上、内容在下；铺满时列表在左。
 */
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { X } from 'lucide-react'
import { toast } from 'sonner'
import type { NoteVersion } from '@shared/notes'
import { middle, orderedDiff, type Step } from '@shared/diff'
import { plainQuote } from '@shared/marks'
import { Markdown, readingLang } from '@/components/markdown'
import { Button } from '@/components/ui/button'
import { domText, toRange } from '@/lib/dom-text'
import { restoreNotes } from '@/lib/notes'
import { offerGroup } from '@/lib/scroll-marks'
import { cn } from '@/lib/utils'

interface Entry { v: NoteVersion; steps: Step[]; line: string; added: number; removed: number; first: boolean }

const clock = (iso: string) => { const d = new Date(iso); return `${d.getHours()}:${String(d.getMinutes()).padStart(2, '0')}` }
const dayOf = (iso: string) => {
  const d = new Date(iso)
  const ago = (n: number) => { const t = new Date(); t.setDate(t.getDate() - n); return t.toDateString() }
  return d.toDateString() === ago(0) ? '今天' : d.toDateString() === ago(1) ? '昨天' : `${d.getFullYear() === new Date().getFullYear() ? '' : d.getFullYear() + ' 年 '}${d.getMonth() + 1} 月 ${d.getDate()} 日`
}
const count = (s: string) => s.replace(/\s/g, '').length

/** 这一版相对上一版：改了哪几段、写下的第一句话、增删多少字。 */
function describe(v: NoteVersion, before: NoteVersion | undefined): Entry {
  const steps = orderedDiff(before?.text ?? '', v.text)
  let [added, removed, line, cut] = [0, 0, '', '']
  for (const s of steps) {
    if (s.kind === 'same') continue
    const old = s.kind === 'add' ? '' : plainQuote(s.before)
    const now = s.kind === 'del' ? '' : plainQuote(s.after)
    const m = middle(old, now)
    const [gone, fresh] = [old.slice(...m.a), now.slice(...m.b)]
    added += count(fresh)
    removed += count(gone)
    // 只插了一两个字时光看那两个字认不出来，给整句
    if (!line && fresh.trim()) line = count(fresh) < 6 ? now : fresh
    if (!cut && gone.trim()) cut = gone
  }
  const clean = (s: string) => s.replace(/^[#>\s\-+\d.]+(?=\S)/, '').trim()
  return { v, steps, added, removed, first: !before, line: clean(line) || (cut ? `删去「${clean(cut)}」` : '只动了排版') }
}

export function NoteHistory({ docId, now, onClose }: { docId: string; /** 现在的内容：恢复之后还能反悔 */ now: string; onClose(): void }) {
  const [entries, setEntries] = useState<Entry[] | null>(null)
  const [at, setAt] = useState(0)
  const [marked, setMarked] = useState(true)
  const list = useRef<HTMLDivElement>(null)
  const page = useRef<HTMLDivElement>(null)
  useEffect(() => {
    let live = true
    window.yi.notes.versions(docId).then((l) => { if (live) setEntries(l.map((v, i) => describe(v, l[i - 1])).reverse()) }, () => { toast.error('读不出历史版本'); onClose() })
    return () => { live = false }
  }, [docId, now])
  const entry = entries?.[Math.min(at, entries.length - 1)]

  useEffect(() => {
    const box = list.current
    if (!box) return
    return offerGroup(box, () => {
      const days = [...box.querySelectorAll('[data-day]')]
      return (days.filter((d) => d.getBoundingClientRect().top <= box.getBoundingClientRect().top + 8).at(-1) ?? days[0])?.textContent ?? ''
    })
  }, [])
  useEffect(() => { list.current?.querySelector<HTMLElement>('[aria-current]')?.focus({ preventScroll: true }) }, [!!entries])
  const pick = (i: number) => {
    setAt(i)
    const row = list.current?.querySelectorAll<HTMLElement>('[data-version]')[i]
    row?.focus({ preventScroll: true })
    row?.scrollIntoView({ block: 'nearest' })
  }

  // 改过的段落里，只标不一样的那几个字；没有删掉东西的，改之前的那段就不必再列一遍
  const showing = marked && entry && !entry.first ? entry : null
  useLayoutEffect(() => {
    const root = page.current
    if (!root) return
    const ranges: Record<'add' | 'del', Range[]> = { add: [], del: [] }
    for (const el of root.querySelectorAll<HTMLElement>('[data-change]')) {
      const [oldEl, newEl] = [...el.children] as HTMLElement[]
      const [old, fresh] = [domText(oldEl), domText(newEl)]
      const m = middle(old.text, fresh.text)
      oldEl.hidden = !old.text.slice(...m.a).trim()
      const [del, add] = [m.a[1] > m.a[0] && toRange(old, ...m.a), m.b[1] > m.b[0] && toRange(fresh, ...m.b)]
      if (del) ranges.del.push(del)
      if (add) ranges.add.push(add)
    }
    for (const k of ['add', 'del'] as const) if (ranges[k].length) CSS.highlights.set('yi-diff-' + k, new Highlight(...ranges[k]))
    const box = root.parentElement!
    const first = root.querySelector('[data-diff]')
    box.scrollTop = first ? Math.max(0, box.scrollTop + first.getBoundingClientRect().top - box.getBoundingClientRect().top - box.clientHeight / 4) : 0
    return () => { CSS.highlights.delete('yi-diff-add'); CSS.highlights.delete('yi-diff-del') }
  }, [showing, entry])

  const restore = () => {
    if (!entry) return
    void restoreNotes(docId, entry.v.text)
    toast.success(`已恢复到${dayOf(entry.v.at)} ${clock(entry.v.at)} 的版本`, { id: 'note-restore', duration: 8000, action: { label: '撤销', onClick: () => void restoreNotes(docId, now) } })
    onClose()
  }
  const md = (text: string) => <Markdown fragment docId={docId} className="yi-note max-w-none">{text}</Markdown>
  const body = useMemo(() => !entry ? null : !showing ? <Markdown docId={docId} className="yi-note max-w-none">{entry.v.text}</Markdown> : showing.steps.map((s, i) => (
    s.kind === 'same' ? <div key={i}>{md(s.after)}</div>
      : s.kind === 'add' ? <div key={i} data-diff="add" className="yi-diff-add">{md(s.after)}</div>
      : s.kind === 'del' ? <div key={i} data-diff="del" className="yi-diff-del">{md(s.before)}</div>
      : <div key={i} data-diff="change" data-change=""><div className="yi-diff-old">{md(s.before)}</div><div>{md(s.after)}</div></div>
  )), [entry, showing, docId])

  let day = ''
  return (
    <section aria-label="历史版本" className="bg-background @container absolute inset-0 z-20 flex flex-col" onKeyDown={(e) => {
      if (e.key === 'Escape') { e.stopPropagation(); onClose() }
      const step = e.key === 'ArrowDown' ? 1 : e.key === 'ArrowUp' ? -1 : 0
      if (step && entries && list.current?.contains(e.target as Node)) { e.preventDefault(); pick(Math.max(0, Math.min(entries.length - 1, at + step))) }
    }}>
      <div className="flex h-10 shrink-0 items-center gap-0.5 border-b pr-2 pl-4 select-none">
        <h2 className="text-sm font-medium">历史版本</h2>
        <span className="flex-1" />
        <Button size="xs" variant="ghost" aria-pressed={marked} className={cn('text-muted-foreground', marked && 'bg-accent text-foreground')} onClick={() => setMarked(!marked)}>标出改动</Button>
        <Button size="icon" variant="ghost" className="size-7" aria-label="回到笔记" onClick={onClose}><X className="size-3.5" /></Button>
      </div>
      <div className="flex min-h-0 flex-1 flex-col @3xl:flex-row">
        <div ref={list} data-lane="" className="max-h-[38%] shrink-0 overflow-auto overscroll-contain border-b p-1.5 @3xl:max-h-none @3xl:w-72 @3xl:border-r @3xl:border-b-0">
          {entries?.map((e, i) => {
            const label = dayOf(e.v.at)
            const head = label !== day && (day = label)
            return (
              <div key={i}>
                {head && <p data-day="" className={cn('text-muted-foreground px-2.5 pb-1 text-xs select-none', i ? 'pt-3' : 'pt-1')}>{head}</p>}
                <button type="button" data-version="" aria-current={i === at ? 'true' : undefined} onClick={() => pick(i)}
                  className={cn('grid w-full grid-cols-[2.6rem_minmax(0,1fr)_auto] items-baseline gap-x-2 rounded-md px-2.5 py-1.5 text-left', i === at ? 'bg-accent' : 'hover:bg-accent/60')}>
                  <span className="text-muted-foreground text-xs tabular-nums">{clock(e.v.at)}</span>
                  <span className="truncate font-(family-name:--reading-font-zh) text-[13px]">{e.v.by === 'ai' && <span className="text-signal mr-1.5 font-sans text-xs font-medium">AI</span>}{e.line}</span>
                  <span className="text-muted-foreground flex gap-1.5 text-xs tabular-nums">{e.added > 0 && <span>+{e.added}</span>}{e.removed > 0 && <span>−{e.removed}</span>}</span>
                </button>
              </div>
            )
          })}
        </div>
        <div className="min-h-0 min-w-0 flex-1 overflow-auto overscroll-contain">
          <div ref={page} data-steps={showing ? '' : undefined} className="yi-note-sheet" lang={readingLang(entry?.v.text ?? '')}>{body}</div>
        </div>
      </div>
      {entry && (
        <div className="flex h-12 shrink-0 items-center gap-2 border-t pr-3 pl-4 text-sm select-none">
          <span className="text-muted-foreground min-w-0 flex-1 truncate">{at === 0 ? '这是现在的内容' : `${dayOf(entry.v.at)} ${clock(entry.v.at)}，${entry.v.by === 'ai' ? 'AI 写的' : '你写的'}`}</span>
          {at > 0 && <Button size="sm" onClick={restore}>恢复这一版</Button>}
        </div>
      )}
    </section>
  )
}
