/**
 * 预览页的批注：划字出工具条，高亮与评论画在正文上，点一下就地展开。
 * 标色用浏览器的 CSS Highlight，不往正文里插元素：不动版面，几百条也不拖慢滚动。
 */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import { MessageSquareText, NotebookPen, Sparkles, Trash2, X } from 'lucide-react'
import { anchorOf, COLORS, type Mark, type MarkColor, haystack } from '@shared/marks'
import { Button } from '@/components/ui/button'
import { ColorDots, Composer, Glance, NoColor, Thread } from '@/components/thread'
import { scrollToRange } from '@/components/find-bar'
import { flash } from '@/lib/flash'
import { PIECE, pieceRow, placeElement } from '@/lib/place'
import { dropTwins, twinSpans, useTwins, wantTwins } from '@/lib/twins'
import { lineStarts } from '@shared/rows'
import { shownSpan, twinJobs, twinPaper, type Span, type TwinJob, type TwinPaper } from '@shared/twin'
import type { PairRow } from '@shared/types'
import { useCommentMargin } from '@/hooks/use-comment-margin'
import { domText, fromRange, toRange, type DomText } from '@/lib/dom-text'
import { askReply, changeMark, lastColor, newComment, newMark, rememberColor, clearColor, located, removeMark, setLost, useMarks, type Draft } from '@/lib/marks'
import { underPoint } from '@/lib/text-target'
import { documentOwnsKeys } from '@/lib/keys'
import { AskCard, AskGlance, NoteSlip } from '@/components/quick-cards'
import { noteOfTurns, noteWith } from '@shared/notes'
import { findQuote } from '@shared/cite'
import { citePicked } from '@/lib/cites'
import { notesOpen, openNotes } from '@/lib/note-page'
import { putInNotes, type NotePlace } from '@/lib/notes'
import { answered, dropAsk, dropEmpty, startAsk, stopQuick, useAsks, type Ask } from '@/lib/quick'
import { toast } from 'sonner'
import { cn } from '@/lib/utils'

/** 去哪一处：某条批注，或一句原话（对话、笔记里的出处）。 */
export type MarkTarget = { mark: string; /** 只标出位置，不展开评论 */ quiet?: boolean } | /** at 是这一处在眼前稿子里的第几个字，quote 为空就标整段 */ { quote: string | null; at: number }
type Anchor = Pick<Mark, 'side' | 'quote' | 'prefix' | 'suffix' | 'pos'>
export interface MarkActions { highlight(color?: MarkColor): boolean; comment(): boolean; note(): boolean; ask(): boolean; at(x: number, y: number): Mark | null; open(id: string): void }

const NAMES = [...COLORS.flatMap((c) => [`yi-mark-${c}`, `yi-near-${c}`]), 'yi-near-talk', 'yi-comment', 'yi-asked', 'yi-mark-now']
const WIDTH = 320
const GAP = 6
/** 这么久以内划的算刚划的：先在后台对到另一种语言 */
const FRESH = 120_000
/** 正在写的第一条评论，还没有编号 */
const DRAFT = 'draft'
/** 页边图标里，问过的那几处 */
const ASKED = 'asked:'

export function MarkLayer({ docId, scroller, content, side, rows, translating, draftOf, beside, zoomed, target, actions, onAsk, onCarry, onQuote, onMissing, onReached }: {
  docId: string
  scroller: RefObject<HTMLElement | null>
  /** 正文换了内容时会变的东西：据此重新找位置 */
  content: string
  side: Mark['side']
  /** 原文与译文一段对一段：另一种语言里划的，照它对过来 */
  rows: PairRow[] | null
  /** 正在翻译：段落还在变，先不问模型 */
  translating: boolean
  /** 请 AI 回复评论时给它看的稿子：划在哪种语言上就看哪份 */
  draftOf(side: Mark['side']): Draft
  /** 评论摊开在正文右侧；放不下时还是图标 */
  beside: boolean
  zoomed: boolean
  target: MarkTarget | null
  actions: RefObject<MarkActions | null>
  /** 「提问」正开着：直接在那里问，返回 true；没开就返回 false，就地问 */
  onAsk(quote: string): boolean
  /** 就地问过的，转到侧栏接着聊 */
  onCarry(quote: string, turns: { q: string; a: string }[]): void
  onQuote(quote: string): void
  onMissing(target: MarkTarget): void
  /** 目标已经处理过，不必再来一次 */
  onReached(): void
}) {
  const glow = useRef(0)
  const glowing = useRef<Highlight | undefined>(undefined)
  const all = useMarks(docId)
  const marks = all
  const layer = useRef<HTMLDivElement>(null)
  const cache = useRef<{ content: unknown; dom: DomText } | null>(null)
  /** 每条批注的第一截；浮窗、图标都跟着它 */
  const ranges = useRef(new Map<string, Range>())
  /** 全部几截：译过去语序不同，可能散在几处 */
  const pieces = useRef(new Map<string, Range[]>())
  const [picked, setPicked] = useState<{ range: Range; anchor: Anchor } | null>(null)
  const [open, setOpen] = useState<{ id: string; focus: boolean; /** 点右侧图标打开的：浮窗从图标那里出来 */ bubble?: boolean } | null>(null)
  const [draft, setDraft] = useState<{ range: Range; anchor: Anchor } | null>(null) // 正在写第一条评论，还没落成批注
  // 就地问、记笔记：一次只开一张。mark 是已经有的那条批注
  const [quick, setQuick] = useState<{ type: 'ask'; key: string; range: Range; /** 从右侧那一列点开的：就在那里展开 */ docked?: boolean } | { type: 'note'; range: Range; anchor: Anchor; mark?: Mark } | null>(null)
  const allAsks = useAsks(docId)
  const asks = allAsks
  const asking = quick?.type === 'ask' ? asks.find((a) => a.key === quick.key) : undefined
  const typed = useRef(false)
  const [bubbles, setBubbles] = useState<{ id: string; top: number; left: number; count: number }[]>([])
  const docked = quick?.type === 'ask' && !!quick.docked
  /** 问过、已经收起的（在右侧展开的也算，位置还占着）：按键认，回答一截截来的时候不必重找 */
  const askedKeys = asks.filter((a) => a.turns.length && (docked || a.key !== asking?.key)).map((a) => a.key).join()
  const asked = useMemo(() => asks.filter((a) => askedKeys.split(',').includes(a.key)), [askedKeys])
  const reading = () => scroller.current?.querySelector('.reading') ?? null

  /** 正文的文字只在内容变了以后重新取一次。 */
  const page = useCallback(() => {
    const root = reading()
    if (!root) return null
    const known = cache.current
    if (known && known.content === content && known.dom.nodes[0]?.isConnected) return known
    return (cache.current = { content, dom: domText(root) } as NonNullable<typeof cache.current>)
  }, [content])
  const find = useCallback((m: Pick<Mark, 'quote' | 'prefix' | 'suffix' | 'pos'>) => {
    const p = page()
    if (!p) return null
    const hit = located(p.dom.text, m)
    return hit && toRange(p.dom, hit.start, hit.end)
  }, [page])

  // ── 在另一种语言里划的，对到眼前这份上 ──
  const twins = useTwins()
  const papers = useRef<{ rows: PairRow[]; source: TwinPaper; translated: TwinPaper; jobs: WeakMap<Anchor, TwinJob[] | null> } | null>(null)
  /** 划中的是哪几段的哪几个字。段落和批注没变就用上次的 */
  const jobsOf = useCallback((m: Anchor): TwinJob[] | null => {
    if (!rows?.length) return null
    if (papers.current?.rows !== rows) papers.current = { rows, source: twinPaper(rows, 'source'), translated: twinPaper(rows, 'translated'), jobs: new WeakMap() }
    const p = papers.current
    let jobs = p.jobs.get(m)
    if (jobs === undefined) p.jobs.set(m, jobs = twinJobs(p[m.side], p[m.side === 'source' ? 'translated' : 'source'], m))
    return jobs
  }, [rows])
  const starts = useMemo(() => { let list: number[] | null = null; return () => (list ??= rows ? lineStarts(rows.map((r) => (side === 'translated' && r.status !== 'pending' && r.translation) || r.source), content) : []) }, [rows, side, content])
  const rangeIn = useCallback((job: TwinJob, span: Span): Range | null => {
    const p = page()
    const first = p && scroller.current && placeElement(scroller.current, job.row, starts())
    // 稿子刚改过、译文还没跟上：这一段不在眼前，不硬标
    if (!p || !first || !content.includes(job.to) || pieceRow(first, starts()) !== job.row) return null
    let last: Element = first
    for (let el = first.nextElementSibling; el?.hasAttribute('data-line') && pieceRow(el, starts()) === job.row; el = el.nextElementSibling) last = el
    const whole = document.createRange()
    whole.setStartBefore(first)
    whole.setEndAfter(last)
    const at = fromRange(p.dom, whole)
    const hit = at && shownSpan(p.dom.text.slice(at.start, at.end), job.to, span)
    return hit && toRange(p.dom, at.start + hit.start, at.start + hit.end)
  }, [page, starts, content])
  /** exact 为假：只对到了句子或整段。要问模型的记进 wanted */
  const across = useCallback((m: Anchor, wanted: TwinJob[]): { list: Range[]; exact: boolean } | null => {
    const jobs = jobsOf(m)
    if (!jobs) return null
    let exact = true
    const list = jobs.flatMap((job) => {
      if (!translating) wanted.push(job)
      const got = twinSpans(job)
      const at = got.spans.map((s) => rangeIn(job, s))
      if (got.exact && at.every((r) => r)) return at as Range[]
      exact = false
      const some = at.filter((r) => r !== null)
      return some.length ? some : [rangeIn(job, [0, job.to.length])].filter((r) => r !== null)
    })
    return list.length ? { list, exact } : null
  }, [jobsOf, rangeIn, translating])
  /** 刚在眼前划的：趁还没切过去，先在后台对好 */
  const prepare = useCallback((m: Anchor, wanted: TwinJob[]) => { if (!translating) wanted.push(...jobsOf(m) ?? []) }, [jobsOf, translating])
  // 离开预览：欠着的先不问，回来再接着
  useEffect(() => () => dropTwins(docId), [docId])

  // 找到每条批注现在的位置，画上去
  const [placed, setPlaced] = useState(0)
  useLayoutEffect(() => {
    const known = ranges.current
    const next = new Map<string, Range>()
    const parts = new Map<string, Range[]>()
    const near = new Set<string>()
    const wanted: TwinJob[] = []
    const same = cache.current?.content === content && cache.current?.dom.nodes[0]?.isConnected
    for (const m of marks) {
      if (m.side === side) {
        const range = (same && known.get(m.id)) || find(m)
        if (range) { next.set(m.id, range); parts.set(m.id, [range]) }
        if (Date.now() - Date.parse(m.at) < FRESH) prepare(m, wanted)
        continue
      }
      const got = across(m, wanted)
      if (!got) continue
      next.set(m.id, got.list[0])
      parts.set(m.id, got.list)
      if (!got.exact) near.add(m.id)
    }
    wantTwins(docId, 'marks', wanted)
    ranges.current = next
    pieces.current = parts
    setLost(docId, side, marks.filter((m) => m.side === side && !next.has(m.id)).map((m) => m.id))
    const paint = (name: string, list: Range[]) => { if (list.length) CSS.highlights.set(name, new Highlight(...list)); else CSS.highlights.delete(name) }
    const pick = (ok: (m: Mark) => boolean) => marks.flatMap((m) => (ok(m) ? parts.get(m.id) ?? [] : []))
    for (const c of COLORS) {
      paint(`yi-mark-${c}`, pick((m) => m.color === c && !near.has(m.id)))
      paint(`yi-near-${c}`, pick((m) => m.color === c && near.has(m.id)))
    }
    paint('yi-comment', pick((m) => m.comments.length > 0 && !near.has(m.id)))
    paint('yi-near-talk', pick((m) => m.comments.length > 0 && !m.color && near.has(m.id)))
    setPlaced((n) => n + 1)
  }, [marks, content, find, side, across, prepare, twins])
  useEffect(() => () => NAMES.forEach((n) => CSS.highlights.delete(n)), [])

  // 有评论的那几条，按在文中的先后
  const talks = useMemo(() => marks.filter((m) => m.comments.length && ranges.current.has(m.id)).sort((a, b) => a.pos - b.pos), [placed])
  const roomy = useCommentMargin(scroller, beside && talks.length > 0, content)
  const cards = roomy && !zoomed

  // 右侧的评论：摊开时是和原句对齐的卡片，收起时是图标
  const stack = useRef<HTMLDivElement>(null)
  const lines = useRef(new Map<string, number>())
  const active = draft ? DRAFT : open?.id ?? (cards && docked && asking ? ASKED + asking.key : undefined)
  const askRanges = useRef(new Map<string, Range>())
  const askPieces = useRef(new Map<string, Range[]>())
  const [askPlaced, setAskPlaced] = useState(0)
  useLayoutEffect(() => {
    const wanted: TwinJob[] = []
    askPieces.current = new Map(asked.flatMap((a) => {
      if (a.anchor.side !== side) { const got = across(a.anchor, wanted); return got ? [[a.key, got.list] as const] : [] }
      const r = find(a.anchor)
      return r ? [[a.key, [r]] as const] : []
    }))
    wantTwins(docId, 'asked', wanted)
    askRanges.current = new Map([...askPieces.current].map(([key, list]) => [key, list[0]]))
    const list = [...askPieces.current.values()].flat()
    if (list.length) CSS.highlights.set('yi-asked', new Highlight(...list)); else CSS.highlights.delete('yi-asked')
    setAskPlaced((n) => n + 1)
  }, [asked, find, side, across, twins])
  // 问出去的那一刻就去对，不等回答写完
  const latest = asks.at(-1)
  const sent = !!latest && latest.anchor.side === side && latest.turns.at(-1)?.state === 'busy'
  const sentFor = useRef<string>(undefined)
  useEffect(() => {
    if (sent) {
      const wanted: TwinJob[] = []
      prepare(latest.anchor, wanted)
      sentFor.current = latest.key
      wantTwins(docId, 'sent', wanted)
    } else if (sentFor.current && !asks.some((a) => a.key === sentFor.current)) wantTwins(docId, 'sent', []) // 那条提问删掉了
  }, [sent, latest?.key, asks.length, prepare])
  /** 在正文里找得到的才画 */
  const spots = useMemo(() => asked.filter((a) => askRanges.current.has(a.key)), [asked, askPlaced])
  /** 展开的那张和原句对齐，别的上下让开 */
  const arrange = useCallback((smooth: boolean) => {
    const els = [...(stack.current?.children ?? [])] as HTMLElement[]
    if (!els.length) return
    const list = els.map((el) => ({ el, h: el.offsetHeight, at: lines.current.get(el.dataset.sideCard!) ?? 0, y: 0 })).sort((a, b) => a.at - b.at)
    const down = (from: number, floor: number) => { for (let i = from; i < list.length; i++) { list[i].y = Math.max(list[i].at, floor); floor = list[i].y + list[i].h + GAP } }
    down(0, 0)
    const k = list.findIndex((c) => c.el.dataset.sideCard === active)
    if (k >= 0) {
      list[k].y = list[k].at
      for (let i = k - 1; i >= 0; i--) list[i].y = Math.min(list[i].y, list[i + 1].y - GAP - list[i].h)
      down(k + 1, list[k].y + list[k].h + GAP)
      // 上面放不下了，才整体往下挪
      let floor = 0
      for (const c of list) { c.y = Math.max(c.y, floor); floor = c.y + c.h + GAP }
    }
    for (const { el, y } of list) {
      el.style.transition = smooth && el.style.transform ? '' : 'none'
      el.style.transform = `translateY(${Math.round(y)}px)`
      el.style.clipPath = 'none'
    }
  }, [active])
  const arranging = useRef(arrange)
  arranging.current = arrange
  useLayoutEffect(() => {
    const box = scroller.current
    const column = box?.querySelector<HTMLElement>('.reading-column')
    if (!box || !column || !(talks.length || draft || spots.length)) { setBubbles((b) => (b.length ? [] : b)); return }
    const items = [...talks.map((m) => ({ id: m.id, count: m.comments.length, range: ranges.current.get(m.id)! })), ...(cards && draft ? [{ id: DRAFT, count: 0, range: draft.range }] : []), ...spots.flatMap((a) => { const range = askRanges.current.get(a.key); return range ? [{ id: ASKED + a.key, count: 0, range }] : [] })]
    if (!items.length) { setBubbles((b) => (b.length ? [] : b)); return }
    const measure = () => {
      const zoom = (column as { currentCSSZoom?: number }).currentCSSZoom ?? 1
      const origin = column.getBoundingClientRect()
      const right = reading()!.getBoundingClientRect().right
      const at = items.map(({ range }) => {
        // 屏幕外的段落还没排版，去量字会逼着它排：先放在段首，排出来以后会再量
        const block = range.startContainer.parentElement?.closest('.reading > *')
        const r = !block || block.checkVisibility({ contentVisibilityAuto: true }) ? range.getClientRects()[0] : undefined
        const line = r?.height ? r.top + r.height / 2 : (block?.getBoundingClientRect().top ?? 0) + 14 * zoom
        return (line - origin.top) / zoom
      })
      if (cards) {
        // 卡片第一行字和原句那一行齐平
        lines.current = new Map(items.map((it, i) => [it.id, at[i] - 19]))
        stack.current!.style.left = `${(right - origin.left) / zoom + 16}px`
        arranging.current(false)
        return
      }
      const used: number[] = []
      setBubbles(items.map((it, i) => {
        let top = at[i] - 11
        while (used.some((t) => Math.abs(t - top) < 22)) top += 24 // 同一行有几条评论：往下排开
        used.push(top)
        return { id: it.id, top, left: (right - origin.left) / zoom + 8, count: it.count }
      }))
    }
    let timer = 0
    let raf = 0
    // 卡片紧跟着正文，图标等停下来再挪
    const soon = () => { if (cards) raf ||= requestAnimationFrame(() => { raf = 0; measure() }); else { window.clearTimeout(timer); timer = window.setTimeout(measure, 120) } }
    const observer = new ResizeObserver(() => (cards ? measure() : soon()))
    column.addEventListener('contentvisibilityautostatechange', soon, true)
    observer.observe(column)
    measure()
    // 卡片自己变高（展开、AI 正在写）：下面的让开
    const grown = new ResizeObserver(() => arranging.current(true))
    if (cards) for (const el of stack.current!.children) grown.observe(el)
    return () => { observer.disconnect(); grown.disconnect(); column.removeEventListener('contentvisibilityautostatechange', soon, true); window.clearTimeout(timer); cancelAnimationFrame(raf) }
  }, [talks, cards, draft, spots])
  useLayoutEffect(() => {
    if (!cards) return
    arrange(true)
    // 原句靠近窗口底部时，展开的卡片会露不全：往上滚一点，但不把原句滚出去
    const box = scroller.current!
    const el = active && stack.current?.querySelector<HTMLElement>(`[data-side-card="${active}"]`)
    if (!el) return
    const view = box.getBoundingClientRect()
    const top = stack.current!.getBoundingClientRect().top + Number(/translateY\((-?\d+)px\)/.exec(el.style.transform)?.[1] ?? 0)
    const by = Math.min(top + el.offsetHeight + 12 - view.bottom, top - view.top - 12)
    if (by > 0) box.scrollBy({ top: by, behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth' })
  }, [arrange, cards])

  const openMark = open && marks.find((m) => m.id === open.id)
  const [hovered, setHovered] = useState<string | null>(null)
  // 正展开的、正在写评论的、指着卡片的那一处标得更深
  useLayoutEffect(() => {
    const list = quick ? (quick.type === 'ask' ? askPieces.current.get(quick.key) : quick.mark && pieces.current.get(quick.mark.id)) ?? [quick.range] : draft ? [draft.range]
      : openMark ? pieces.current.get(openMark.id) : cards && hovered ? (hovered.startsWith(ASKED) ? askPieces.current.get(hovered.slice(ASKED.length)) : talks.some((m) => m.id === hovered) ? pieces.current.get(hovered) : undefined) : undefined
    if (list?.length) { const h = new Highlight(...list); h.priority = 1; CSS.highlights.set('yi-mark-now', h) } else if (CSS.highlights.get('yi-mark-now') !== glowing.current) CSS.highlights.delete('yi-mark-now')
  }, [draft, quick, openMark, hovered, cards, placed, askPlaced])

  const close = useCallback(() => { setOpen(null); setDraft(null); setQuick(null); dropEmpty(docId); typed.current = false }, [docId])
  useEffect(close, [content, close]) // 要在下面「点过来」之前：换页带来的新目标不能被它关掉

  // 从批注列表、对话或笔记点过来
  useEffect(() => {
    if (!target) return
    if ('mark' in target && (!all.length || (!rows && all.find((m) => m.id === target.mark)?.side !== side))) return // 还没读回来
    onReached()
    const range = 'mark' in target ? ranges.current.get(target.mark) : spotOf(target)
    if (!range) { onMissing(target); return }
    setPicked(null)
    close()
    scrollToRange(range)
    if ('mark' in target && !target.quiet) { setOpen({ id: target.mark, focus: false }); return }
    const h = new Highlight(...(('mark' in target && pieces.current.get(target.mark)) || [range]))
    h.priority = 1
    CSS.highlights.set('yi-mark-now', h)
    glowing.current = h
    window.clearTimeout(glow.current)
    glow.current = window.setTimeout(() => { if (CSS.highlights.get('yi-mark-now') === h) CSS.highlights.delete('yi-mark-now'); glowing.current = undefined }, 2400)
  }, [target, placed])

  /** 原话在正文里的哪几个字。公式、表格里对不上的，连同整段一起标；图这类没字可标的让整段亮一下 */
  function spotOf({ quote, at }: { quote: string | null; at: number }): Range | null {
    const line = content.slice(0, at).split('\n').length
    const block = [...(scroller.current?.querySelectorAll<HTMLElement>(PIECE) ?? [])].filter((el) => Number(el.getAttribute('data-line')) <= line).at(-1)
    const within = (dom: DomText) => { const hit = quote ? findQuote(haystack(dom.text), quote) : null; return hit ? toRange(dom, hit.start, hit.end) : null }
    const exact = (block && within(domText(block))) ?? (() => { const p = page(); return p ? within(p.dom) : null })()
    if (exact || !block) return exact
    flash(block)
    const whole = document.createRange()
    whole.selectNodeContents(block)
    return whole
  }

  /** 现在选中的文字 */
  const grab = useCallback(() => {
    const sel = window.getSelection()
    const range = sel?.rangeCount && !sel.isCollapsed ? sel.getRangeAt(0) : null
    const p = range && reading()?.contains(range.commonAncestorContainer) ? page() : null
    const at = p && fromRange(p.dom, range!)
    return p && at ? { range: toRange(p.dom, at.start, at.end)!, anchor: { side, ...anchorOf(p.dom.text, at.start, at.end) } } : null
  }, [page, side])
  // 选中文字：松开手才出工具条
  useEffect(() => {
    const box = scroller.current
    if (!box) return
    let down = false
    let timer = 0
    const later = () => { window.clearTimeout(timer); timer = window.setTimeout(() => { if (!down) setPicked(grab()) }, 60) }
    const press = (e: PointerEvent) => { if (!e.button && box.contains(e.target as Node)) { down = true; setPicked(null) } }
    const lift = () => { if (down) { down = false; later() } }
    document.addEventListener('pointerdown', press, true)
    document.addEventListener('pointerup', lift, true)
    document.addEventListener('selectionchange', later)
    return () => {
      window.clearTimeout(timer)
      document.removeEventListener('pointerdown', press, true)
      document.removeEventListener('pointerup', lift, true)
      document.removeEventListener('selectionchange', later)
    }
  }, [grab])

  const reopen = (key: string) => {
    const range = askRanges.current.get(key)
    if (!range) return
    close()
    setQuick({ type: 'ask', key, range, docked: cards })
  }
  const at = (x: number, y: number): Mark | null => {
    // 几条叠在一起时，取最短的那条
    const hits = marks.filter((m) => { const r = pieces.current.get(m.id); return r && underPoint(r, x, y) })
    return hits.sort((a, b) => a.quote.length - b.quote.length)[0] ?? null
  }
  useEffect(() => {
    const box = scroller.current
    if (!box) return
    const click = (e: MouseEvent) => {
      if (e.button || (e.target as Element).closest('a, button, input, img, summary, [data-side-card]') || window.getSelection()?.isCollapsed === false) return
      const hit = at(e.clientX, e.clientY)
      if (hit) { close(); setOpen({ id: hit.id, focus: false }); return }
      const again = [...askPieces.current].find(([, r]) => underPoint(r, e.clientX, e.clientY))
      if (again) reopen(again[0])
    }
    const away = (e: PointerEvent) => {
      const el = e.target as Element
      if (layer.current?.contains(el) || el.closest('[data-bubble], [data-side-card], [data-sonner-toaster], [role="menu"], [data-menu-backdrop], [data-cite-card]') || typed.current) return
      close()
    }
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape' && !e.defaultPrevented && !e.isComposing && (open || draft || quick)) { e.preventDefault(); close() } }
    box.addEventListener('click', click)
    document.addEventListener('pointerdown', away, true)
    document.addEventListener('keydown', key)
    return () => { box.removeEventListener('click', click); document.removeEventListener('pointerdown', away, true); document.removeEventListener('keydown', key) }
  }, [marks, open, draft, quick, close, cards])

  /** 正好就是已有的那一处，不管当初划在哪种语言上 */
  const sameSpot = (anchor: Anchor, range?: Range) => marks.find((m) => {
    if (m.side === anchor.side) return m.quote === anchor.quote && Math.abs(m.pos - anchor.pos) < 1e-3
    const list = pieces.current.get(m.id)
    return !!range && list?.length === 1 && !range.compareBoundaryPoints(Range.START_TO_START, list[0]) && !range.compareBoundaryPoints(Range.END_TO_END, list[0])
  })
  const done = () => { window.getSelection()?.removeAllRanges(); setPicked(null) }
  const highlight = (color: MarkColor = lastColor() ?? 'yellow'): boolean => {
    const picked = grab()
    if (!picked) return false
    rememberColor(color)
    // 正好就是已有的那一处：换颜色，不叠一层
    const same = sameSpot(picked.anchor, picked.range)
    void changeMark(docId, same ? { type: 'patch', id: same.id, patch: { color } } : { type: 'add', mark: newMark(picked.anchor, color) })
    done()
    return true
  }
  const comment = (): boolean => {
    const picked = grab()
    if (!picked) return false
    close()
    setDraft(picked)
    done()
    return true
  }
  const note = (): boolean => {
    const picked = grab()
    if (!picked) return false
    close()
    setQuick({ type: 'note', ...picked })
    done()
    return true
  }
  const ask = (): boolean => {
    const picked = grab()
    if (!picked) return false
    close()
    if (!onAsk(picked.anchor.quote)) setQuick({ type: 'ask', key: startAsk(docId, picked.anchor), range: picked.range })
    done()
    return true
  }
  /** 笔记里的「原文」要指得回来：这一处还没划过就划上 */
  const marked = (anchor: Anchor, known?: Mark): Mark => {
    const same = known ?? sameSpot(anchor)
    if (same) return same
    const mark = newMark(anchor, lastColor() ?? 'yellow')
    void changeMark(docId, { type: 'add', mark })
    return mark
  }
  const keepNote = async (text: string, place: NotePlace) => {
    if (!(await putInNotes(docId, text, place)) || notesOpen()) return // 笔记开着就看得到
    toast(typeof place === 'object' ? `记在了「${place.under}」下` : '记进了笔记', { id: 'noted', duration: 5000, action: { label: '打开', onClick: openNotes } })
  }
  const askActions = (item: Ask) => ({
    onDrop: () => { stopQuick(docId, item.key); close(); dropAsk(docId, item.key); setHovered(null) },
    onNote: () => { const { whole, label } = citePicked(docId, item.anchor); const text = noteOfTurns(answered(item), whole ?? item.anchor.quote, marked(item.anchor).id, label); void keepNote(text, 'end'); close() },
    onKeep: () => {
      const comments = answered(item).flatMap((t) => [newComment(t.q), { ...newComment(t.a), by: 'ai' as const }])
      const same = sameSpot(item.anchor)
      if (same) for (const comment of comments) void changeMark(docId, { type: 'comment', id: same.id, comment })
      else void changeMark(docId, { type: 'add', mark: { ...newMark(item.anchor), comments } })
      close()
      dropAsk(docId, item.key) // 已经是评论了，页边不再另留一个
    },
    onCarry: () => { toast.dismiss('noted'); /* 会挡住侧栏的发送按钮 */ onCarry(item.anchor.quote, answered(item).map(({ q, a }) => ({ q, a }))); close(); dropAsk(docId, item.key) }
  })
  actions.current = { highlight, comment, note, ask, at, open: (id) => setOpen({ id, focus: true }) }
  useEffect(() => () => { actions.current = null }, [actions])
  // ⌘⇧H 高亮、⌘⇧M 评论（与 Notion 一致）
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || !e.shiftKey || e.altKey || !documentOwnsKeys()) return
      const run = e.code === 'KeyH' ? () => actions.current?.highlight() : e.code === 'KeyM' ? () => actions.current?.comment() : null
      if (run?.()) { e.preventDefault(); e.stopPropagation() }
    }
    window.addEventListener('keydown', key, true)
    return () => window.removeEventListener('keydown', key, true)
  }, [actions])

  const inCard = cards && (draft || talks.some((m) => m.id === openMark?.id))
  const range = inCard ? undefined : draft?.range ?? (openMark ? ranges.current.get(openMark.id) : undefined)
  const host = scroller.current?.querySelector('.reading-column > [data-mark-host]')
  const onDraft = (has: boolean) => { typed.current = has }
  const full = (mark: Mark) => (
    <>
      <div className={cn('-mt-1 -mr-1 mb-1 flex items-center', !mark.comments.length && 'mb-1.5')}>
        <div className="-ml-1.5"><ColorDots value={mark.color} onPick={(color) => { rememberColor(color); void changeMark(docId, { type: 'patch', id: mark.id, patch: { color } }) }} onClear={() => { clearColor(docId, mark); if (!mark.comments.length) close() }} /></div>
        <span className="flex-1" />
        <Button size="icon-xs" variant="ghost" aria-label="记进笔记" onClick={() => { const range = ranges.current.get(mark.id); if (range) { close(); setQuick({ type: 'note', range, anchor: mark, mark }) } }}><NotebookPen /></Button>
        {(mark.comments.length > 0 || !mark.color) && <Button size="icon-xs" variant="ghost" aria-label="删除批注" onClick={() => { removeMark(docId, mark); close() }}><Trash2 /></Button>}
      </div>
      <Thread docId={docId} mark={mark} draft={() => draftOf(mark.side)} onQuote={onQuote} autoFocus={open?.focus} onDraft={onDraft} />
    </>
  )
  const first = draft && (
    <Composer autoFocus draftKey={`${docId}/${draft.anchor.side}/${draft.anchor.pos}`} onCancel={close} onDraft={onDraft} onSend={(value, wantReply) => {
      const mark = { ...newMark(draft.anchor), comments: [newComment(value)] }
      setDraft(null)
      typed.current = false
      setOpen({ id: mark.id, focus: false })
      void changeMark(docId, { type: 'add', mark }).then(() => { if (wantReply) void askReply(docId, mark.id, draftOf(mark.side)) })
    }} />
  )
  const openCard = (id: string) => {
    if (active === id) return
    typed.current = false
    setDraft(null)
    setQuick(null)
    setOpen({ id, focus: false })
    const r = ranges.current.get(id)
    if (r) scrollToRange(r)
  }
  return (
    <div ref={layer} className="contents" data-mark-layer="">
      {picked && !draft && !quick && (
        <Floating range={picked.range} scroller={scroller} above>
          <div role="toolbar" aria-label="批注" className="bg-popover flex w-max items-center rounded-lg border p-0.5 shadow-md select-none" onMouseDown={(e) => e.preventDefault()}>
            <ColorDots onPick={(c) => highlight(c)} />
            <span className="bg-border mx-0.5 h-4 w-px" />
            <Button size="xs" variant="ghost" onClick={note}><NotebookPen /> 记笔记</Button>
            <Button size="xs" variant="ghost" onClick={ask}><Sparkles /> 问 AI</Button>
            <Button size="xs" variant="ghost" onClick={comment}><MessageSquareText /> 评论</Button>
          </div>
        </Floating>
      )}
      {quick && (quick.type === 'note' || asking && !(cards && docked)) && (
        <Floating key={quick.type === 'ask' ? quick.key : 'note'} range={quick.range} scroller={scroller} steady>
          {quick.type === 'note'
            ? <NoteSlip docId={docId} anchor={quick.anchor} onTyping={onDraft} onClose={close} onSave={(mine, place, quote) => { void keepNote(noteWith(mine, quote, marked(quick.anchor, quick.mark).id, citePicked(docId, quick.anchor).label), place); close() }} />
            : <AskCard docId={docId} item={asking!} draftNow={() => draftOf(asking!.anchor.side)} onTyping={onDraft} onClose={close} onQuote={(q) => { close(); onQuote(q) }} {...askActions(asking!)} />}
        </Floating>
      )}
      {range && (
        <Floating key={(openMark?.id ?? 'draft') + (open?.bubble ? '/bubble' : '')} range={range} scroller={scroller} bubble={open?.bubble ? openMark?.id : undefined}>
          <div role="dialog" aria-label="评论" data-thread="" className={cn('bg-popover max-h-[min(26rem,60vh)] overflow-auto overscroll-contain rounded-xl border p-2.5 shadow-lg', open?.bubble && 'animate-in fade-in zoom-in-95 duration-150 motion-reduce:animate-none')} style={{ width: `min(${WIDTH}px, var(--wide))` }}>
            {openMark ? full(openMark) : first}
          </div>
        </Floating>
      )}
      {cards && host && createPortal(
        <div ref={stack} data-side-cards="" className="absolute top-0">
          {talks.map((m) => (
            <div key={m.id} data-side-card={m.id} className="yi-side-card" onPointerEnter={() => setHovered(m.id)} onPointerLeave={() => setHovered(null)}>
              {active === m.id
                ? <div role="dialog" aria-label="评论" data-thread="" className="bg-popover rounded-xl border p-2.5 shadow-md">{full(m)}</div>
                : <button type="button" aria-label={`${m.comments.length} 条评论`} className="hover:bg-accent/60 block w-full rounded-xl border border-transparent px-2.5 py-2 text-left" onClick={() => openCard(m.id)}><Glance mark={m} /></button>}
            </div>
          ))}
          {spots.map(({ key }) => {
            const item = asks.find((a) => a.key === key)
            if (!item) return null
            const id = ASKED + key
            return (
              <div key={id} data-side-card={id} className="yi-side-card group/ask" onPointerEnter={() => setHovered(id)} onPointerLeave={() => setHovered(null)}>
                {active === id
                  ? <AskCard docId={docId} item={item} docked draftNow={() => draftOf(item.anchor.side)} onTyping={onDraft} onClose={close} onQuote={(q) => { close(); onQuote(q) }} {...askActions(item)} />
                  : <>
                    <button type="button" aria-label="再看刚才的回答" className="hover:bg-accent/60 block w-full rounded-xl border border-transparent px-2.5 py-2 text-left" onClick={() => { const r = askRanges.current.get(key); reopen(key); if (r) scrollToRange(r) }}><AskGlance item={item} /></button>
                    <Button size="icon-xs" variant="ghost" aria-label="不留这一问" title="不留这一问" className="text-muted-foreground absolute top-1.5 right-1.5 opacity-0 group-hover/ask:opacity-100 focus-visible:opacity-100" onClick={() => { stopQuick(docId, key); dropAsk(docId, key); setHovered(null) }}><X /></Button>
                  </>}
              </div>
            )
          })}
          {draft && <div key={DRAFT} data-side-card={DRAFT} className="yi-side-card"><div role="dialog" aria-label="评论" data-thread="" className="bg-popover rounded-xl border p-2.5 shadow-md">{first}</div></div>}
        </div>, host)}
      {!cards && <Bubbles scroller={scroller} list={bubbles} active={open?.id} onOpen={(id) => { if (id.startsWith(ASKED)) return reopen(id.slice(ASKED.length)); const was = open; close(); setOpen(was?.id === id && was.bubble ? null : { id, focus: false, bubble: true }) }} />}
    </div>
  )
}

/** 评论数放进正文列里，跟着正文滚动和缩放。 */
function Bubbles({ scroller, list, active, onOpen }: { scroller: RefObject<HTMLElement | null>; list: { id: string; top: number; left: number; count: number }[]; active?: string; onOpen(id: string): void }) {
  const host = scroller.current?.querySelector('.reading-column > [data-mark-host]')
  return host && list.length ? createPortal(list.map((b) => (
    <button key={b.id} type="button" data-bubble={b.id} aria-label={b.id.startsWith(ASKED) ? '再看刚才的回答' : `${b.count} 条评论`} style={{ top: b.top, left: b.left }} onClick={() => onOpen(b.id)}
      className={cn('text-muted-foreground hover:text-foreground hover:bg-accent absolute flex h-[22px] items-center gap-1 rounded px-1 text-xs tabular-nums select-none', active === b.id && 'bg-accent text-foreground')}>
      {b.id.startsWith(ASKED) ? <Sparkles className="size-3.5" /> : <MessageSquareText className="size-3.5" />}{b.count > 1 && b.count}
    </button>
  )), host) : null
}

/** 贴着一段文字的浮层：跟着滚动走，文字滚出去就先藏起来。 */
function Floating({ range, scroller, above, bubble, steady, children }: { /** 内容会越长越高：开的时候定好在上在下，之后不换边，也不盖住那段文字 */ steady?: boolean; range: Range; scroller: RefObject<HTMLElement | null>; above?: boolean; /** 贴着这条批注的图标，不贴着文字 */ bubble?: string; children: React.ReactNode }) {
  const el = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const box = scroller.current
    const node = el.current
    if (!box || !node) return
    let raf = 0
    let below: boolean | undefined
    const place = () => {
      raf = 0
      if (!range.startContainer.isConnected) return
      const view = box.getBoundingClientRect()
      const icon = bubble && box.querySelector(`[data-bubble="${bubble}"]`)
      const rects = icon ? icon.getClientRects() : range.getClientRects()
      const first = rects[0] ?? range.getBoundingClientRect()
      const last = rects[rects.length - 1] ?? first
      const { offsetHeight: h, offsetWidth: width } = node
      const gap = 8
      node.style.setProperty('--wide', `${view.width - 16}px`)
      if (steady) {
        const [over, under] = [first.top - view.top - gap - 4, view.bottom - last.bottom - gap - 4]
        if (below === undefined) { below = under >= 300 || under >= over; node.style.setProperty('--room', `${Math.round(Math.max(180, Math.min(440, below ? under : over)))}px`) }
        const tall = node.offsetHeight
        const x = Math.max(8, Math.min(Math.min(first.left, last.left) - view.left, view.width - node.offsetWidth - 8))
        const y = below ? last.bottom - view.top + gap : first.top - view.top - gap - tall
        node.style.transform = `translate(${Math.round(x)}px, ${Math.round(Math.max(4, Math.min(y, view.height - tall - 4)))}px)`
        node.style.visibility = last.bottom < view.top - 4 || first.top > view.bottom + 4 ? 'hidden' : ''
        return
      }
      const up = first.top - view.top - gap - h
      const down = last.bottom - view.top + gap
      // 首选的那边放不下就换另一边；两边都放不下就贴着边
      const top = above ? (up >= 4 ? up : down) : down + h <= view.height - 4 ? down : up >= 4 ? up : Math.max(4, view.height - h - 4)
      const edge = above ? first : last
      const x = above ? (first.left + first.right) / 2 - view.left - width / 2 : icon ? last.right - view.left - width : Math.min(first.left, last.left) - view.left
      node.style.transform = `translate(${Math.round(Math.max(8, Math.min(x, view.width - width - 8)))}px, ${Math.round(Math.max(4, Math.min(top, view.height - h - 4)))}px)`
      if (icon) (node.firstElementChild as HTMLElement).style.transformOrigin = top < up + 1 ? 'bottom right' : 'top right'
      node.style.visibility = edge.bottom < view.top - 4 || edge.top > view.bottom + 4 ? 'hidden' : ''
    }
    const soon = () => { raf ||= requestAnimationFrame(place) }
    place()
    const size = new ResizeObserver(soon)
    size.observe(node)
    size.observe(box)
    box.addEventListener('scroll', soon, { passive: true })
    return () => { cancelAnimationFrame(raf); size.disconnect(); box.removeEventListener('scroll', soon) }
  }, [range, above, bubble, steady, scroller])
  return <div ref={el} className="absolute top-0 left-0 z-30">{children}</div>
}
