/**
 * 预览页的批注：划字出工具条，高亮与评论画在正文上，点一下就地展开。
 * 标色用浏览器的 CSS Highlight，不往正文里插元素：不动版面，几百条也不拖慢滚动。
 */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import { Eraser, MessageSquareText, NotebookPen, Sparkles, Trash2 } from 'lucide-react'
import { anchorOf, haystack, locateMark, COLORS, type Haystack, type Mark, type MarkColor } from '@shared/marks'
import { Button } from '@/components/ui/button'
import { ColorDots, Composer, Glance, Thread } from '@/components/thread'
import { scrollToRange } from '@/components/find-bar'
import { useCommentMargin } from '@/hooks/use-comment-margin'
import { domText, fromRange, toRange, type DomText } from '@/lib/dom-text'
import { askReply, changeMark, lastColor, newComment, newMark, rememberColor, clearColor, removeMark, setLost, useMarks } from '@/lib/marks'
import { underPoint } from '@/lib/text-target'
import { documentOwnsKeys } from '@/lib/keys'
import { cn } from '@/lib/utils'

/** 去哪一处：某条批注，或一句原话（对话、笔记里的出处）。 */
export type MarkTarget = { mark: string; /** 只标出位置，不展开评论 */ quiet?: boolean } | { quote: string }
type Anchor = Pick<Mark, 'side' | 'quote' | 'prefix' | 'suffix' | 'pos'>
export interface MarkActions { highlight(color?: MarkColor): boolean; comment(): boolean; note(): boolean; ask(): boolean; at(x: number, y: number): Mark | null; open(id: string): void }

const NAMES = [...COLORS.map((c) => `yi-mark-${c}`), 'yi-comment', 'yi-mark-now']
const WIDTH = 320
const GAP = 6
/** 正在写的第一条评论，还没有编号 */
const DRAFT = 'draft'

export function MarkLayer({ docId, scroller, content, side, text, beside, zoomed, target, actions, onAsk, onNote, onQuote, onMissing, onReached }: {
  docId: string
  scroller: RefObject<HTMLElement | null>
  /** 正文换了内容时会变的东西：据此重新找位置 */
  content: unknown
  side: Mark['side']
  /** 稿子全文，请 AI 回复时交给它看 */
  text: string
  /** 评论摊开在正文右侧；放不下时还是图标 */
  beside: boolean
  zoomed: boolean
  target: MarkTarget | null
  actions: RefObject<MarkActions | null>
  onAsk(quote: string): void
  onNote(mark: Mark): void
  onQuote(quote: string): void
  onMissing(): void
  /** 目标已经处理过，不必再来一次 */
  onReached(): void
}) {
  const glow = useRef(0)
  const glowing = useRef<Highlight | undefined>(undefined)
  const all = useMarks(docId)
  const marks = useMemo(() => all.filter((m) => m.side === side), [all, side])
  const layer = useRef<HTMLDivElement>(null)
  const cache = useRef<{ content: unknown; dom: DomText; hay?: Haystack } | null>(null)
  const ranges = useRef(new Map<string, Range>())
  const [picked, setPicked] = useState<{ range: Range; anchor: Anchor } | null>(null)
  const [open, setOpen] = useState<{ id: string; focus: boolean; /** 点右侧图标打开的：浮窗从图标那里出来 */ bubble?: boolean } | null>(null)
  const [draft, setDraft] = useState<{ range: Range; anchor: Anchor } | null>(null) // 正在写第一条评论，还没落成批注
  const typed = useRef(false)
  const [bubbles, setBubbles] = useState<{ id: string; top: number; left: number; count: number }[]>([])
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
    const hit = locateMark((p.hay ??= haystack(p.dom.text)), m)
    return hit && toRange(p.dom, hit.start, hit.end)
  }, [page])

  // 找到每条批注现在的位置，画上去
  const [placed, setPlaced] = useState(0)
  useLayoutEffect(() => {
    const known = ranges.current
    const next = new Map<string, Range>()
    const same = cache.current?.content === content && cache.current?.dom.nodes[0]?.isConnected
    for (const m of marks) {
      const range = (same && known.get(m.id)) || find(m)
      if (range) next.set(m.id, range)
    }
    ranges.current = next
    setLost(docId, side, marks.filter((m) => !next.has(m.id)).map((m) => m.id))
    const paint = (name: string, list: Range[]) => { if (list.length) CSS.highlights.set(name, new Highlight(...list)); else CSS.highlights.delete(name) }
    const pick = (ok: (m: Mark) => boolean) => marks.flatMap((m) => (ok(m) && next.has(m.id) ? [next.get(m.id)!] : []))
    for (const c of COLORS) paint(`yi-mark-${c}`, pick((m) => m.color === c))
    paint('yi-comment', pick((m) => m.comments.length > 0))
    setPlaced((n) => n + 1)
  }, [marks, content, find])
  useEffect(() => () => NAMES.forEach((n) => CSS.highlights.delete(n)), [])

  // 有评论的那几条，按在文中的先后
  const talks = useMemo(() => marks.filter((m) => m.comments.length && ranges.current.has(m.id)).sort((a, b) => a.pos - b.pos), [placed])
  const roomy = useCommentMargin(scroller, beside && talks.length > 0, content)
  const cards = roomy && !zoomed

  // 右侧的评论：摊开时是和原句对齐的卡片，收起时是图标
  const stack = useRef<HTMLDivElement>(null)
  const lines = useRef(new Map<string, number>())
  const active = draft ? DRAFT : open?.id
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
      el.style.visibility = 'visible'
    }
  }, [active])
  const arranging = useRef(arrange)
  arranging.current = arrange
  useLayoutEffect(() => {
    const box = scroller.current
    const column = box?.querySelector<HTMLElement>('.reading-column')
    if (!box || !column || !(talks.length || draft)) { setBubbles((b) => (b.length ? [] : b)); return }
    const items = [...talks.map((m) => ({ id: m.id, count: m.comments.length, range: ranges.current.get(m.id)! })), ...(cards && draft ? [{ id: DRAFT, count: 0, range: draft.range }] : [])]
    const measure = () => {
      const zoom = (column as { currentCSSZoom?: number }).currentCSSZoom ?? 1
      const origin = column.getBoundingClientRect()
      const right = reading()!.getBoundingClientRect().right
      const at = items.map(({ range }) => {
        const r = range.getClientRects()[0]
        // 屏幕外的段落还没排版，量不到字：先放在段首，排出来以后会再量
        const line = r?.height ? r.top + r.height / 2 : (range.startContainer.parentElement?.closest('.reading > *')?.getBoundingClientRect().top ?? 0) + 14 * zoom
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
  }, [talks, cards, draft])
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
    const range = draft?.range ?? (openMark ? ranges.current.get(openMark.id) : cards && hovered && talks.some((m) => m.id === hovered) ? ranges.current.get(hovered) : undefined)
    if (range) { const h = new Highlight(range); h.priority = 1; CSS.highlights.set('yi-mark-now', h) } else if (CSS.highlights.get('yi-mark-now') !== glowing.current) CSS.highlights.delete('yi-mark-now')
  }, [draft, openMark, hovered, cards, placed])

  const close = useCallback(() => { setOpen(null); setDraft(null); typed.current = false }, [])
  useEffect(close, [content, close]) // 要在下面「点过来」之前：换页带来的新目标不能被它关掉

  // 从批注列表、对话或笔记点过来
  useEffect(() => {
    if (!target) return
    if ('mark' in target && !all.length) return // 还没读回来
    onReached()
    const range = 'mark' in target ? ranges.current.get(target.mark) : find({ quote: target.quote, prefix: '', suffix: '', pos: 0 })
    if (!range) { onMissing(); return }
    setPicked(null)
    setDraft(null)
    setOpen(null)
    scrollToRange(range)
    if ('mark' in target && !target.quiet) { setOpen({ id: target.mark, focus: false }); return }
    const h = new Highlight(range)
    h.priority = 1
    CSS.highlights.set('yi-mark-now', h)
    glowing.current = h
    window.clearTimeout(glow.current)
    glow.current = window.setTimeout(() => { if (CSS.highlights.get('yi-mark-now') === h) CSS.highlights.delete('yi-mark-now'); glowing.current = undefined }, 2400)
  }, [target, placed])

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

  const at = (x: number, y: number): Mark | null => {
    // 几条叠在一起时，取最短的那条
    const hits = marks.filter((m) => { const r = ranges.current.get(m.id); return r && underPoint([r], x, y) })
    return hits.sort((a, b) => a.quote.length - b.quote.length)[0] ?? null
  }
  useEffect(() => {
    const box = scroller.current
    if (!box) return
    const click = (e: MouseEvent) => {
      if (e.button || (e.target as Element).closest('a, button, input, img, summary, [data-side-card]') || window.getSelection()?.isCollapsed === false) return
      const hit = at(e.clientX, e.clientY)
      if (hit) { setDraft(null); setOpen({ id: hit.id, focus: false }) }
    }
    const away = (e: PointerEvent) => {
      const el = e.target as Element
      if (layer.current?.contains(el) || el.closest('[data-bubble], [data-side-card], [data-sonner-toaster], [role="menu"]') || typed.current) return
      close()
    }
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape' && (open || draft)) { e.preventDefault(); close() } }
    box.addEventListener('click', click)
    document.addEventListener('pointerdown', away, true)
    document.addEventListener('keydown', key)
    return () => { box.removeEventListener('click', click); document.removeEventListener('pointerdown', away, true); document.removeEventListener('keydown', key) }
  }, [marks, open, draft, close])

  const done = () => { window.getSelection()?.removeAllRanges(); setPicked(null) }
  const highlight = (color: MarkColor = lastColor() ?? 'yellow'): boolean => {
    const picked = grab()
    if (!picked) return false
    rememberColor(color)
    // 正好就是已有的那一处：换颜色，不叠一层
    const same = marks.find((m) => m.quote === picked.anchor.quote && Math.abs(m.pos - picked.anchor.pos) < 1e-3)
    void changeMark(docId, same ? { type: 'patch', id: same.id, patch: { color } } : { type: 'add', mark: newMark(picked.anchor, color) })
    done()
    return true
  }
  const comment = (): boolean => {
    const picked = grab()
    if (!picked) return false
    typed.current = false
    setOpen(null)
    setDraft(picked)
    done()
    return true
  }
  const note = (): boolean => {
    const picked = grab()
    if (!picked) return false
    const mark = newMark(picked.anchor, lastColor() ?? 'yellow')
    void changeMark(docId, { type: 'add', mark })
    onNote(mark)
    done()
    return true
  }
  const ask = (): boolean => {
    const picked = grab()
    if (!picked) return false
    onAsk(picked.anchor.quote)
    done()
    return true
  }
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
  const column = scroller.current?.querySelector('.reading-column')
  const onDraft = (has: boolean) => { typed.current = has }
  const full = (mark: Mark) => (
    <>
      <div className={cn('-mt-1 -mr-1 mb-1 flex items-center', !mark.comments.length && 'mb-1.5')}>
        <div className="-ml-1.5"><ColorDots value={mark.color} onPick={(color) => { rememberColor(color); void changeMark(docId, { type: 'patch', id: mark.id, patch: { color } }) }} /></div>
        <span className="flex-1" />
        <Button size="icon-xs" variant="ghost" aria-label="记进笔记" onClick={() => onNote(mark)}><NotebookPen /></Button>
        {(mark.comments.length > 0 || !mark.color) && <Button size="icon-xs" variant="ghost" aria-label="删除批注" onClick={() => { removeMark(docId, mark); close() }}><Trash2 /></Button>}
        {mark.color && <Button size="icon-xs" variant="ghost" aria-label="取消高亮" onClick={() => { clearColor(docId, mark); if (!mark.comments.length) close() }}><Eraser /></Button>}
      </div>
      <Thread docId={docId} mark={mark} text={text} onQuote={onQuote} autoFocus={open?.focus} onDraft={onDraft} />
    </>
  )
  const first = draft && (
    <Composer autoFocus draftKey={`${docId}/${draft.anchor.side}/${draft.anchor.pos}`} onCancel={close} onDraft={onDraft} onSend={(value, wantReply) => {
      const mark = { ...newMark(draft.anchor), comments: [newComment(value)] }
      setDraft(null)
      typed.current = false
      setOpen({ id: mark.id, focus: false })
      void changeMark(docId, { type: 'add', mark }).then(() => { if (wantReply) void askReply(docId, mark.id, text) })
    }} />
  )
  const openCard = (id: string) => {
    if (active === id) return
    typed.current = false
    setDraft(null)
    setOpen({ id, focus: false })
    const r = ranges.current.get(id)
    if (r) scrollToRange(r)
  }
  return (
    <div ref={layer} className="contents" data-mark-layer="">
      {picked && !draft && (
        <Floating range={picked.range} scroller={scroller} above>
          <div role="toolbar" aria-label="批注" className="bg-popover flex w-max items-center rounded-lg border p-0.5 shadow-md select-none" onMouseDown={(e) => e.preventDefault()}>
            <ColorDots onPick={(c) => highlight(c)} />
            <span className="bg-border mx-0.5 h-4 w-px" />
            <Button size="xs" variant="ghost" onClick={comment}><MessageSquareText /> 评论</Button>
            <Button size="xs" variant="ghost" onClick={ask}><Sparkles /> 问 AI</Button>
            <Button size="xs" variant="ghost" onClick={note}><NotebookPen /> 记笔记</Button>
          </div>
        </Floating>
      )}
      {range && (
        <Floating key={(openMark?.id ?? 'draft') + (open?.bubble ? '/bubble' : '')} range={range} scroller={scroller} bubble={open?.bubble ? openMark?.id : undefined}>
          <div role="dialog" aria-label="评论" data-thread="" className={cn('bg-popover max-h-[min(26rem,60vh)] overflow-auto overscroll-contain rounded-xl border p-2.5 shadow-lg', open?.bubble && 'animate-in fade-in zoom-in-95 duration-150 motion-reduce:animate-none')} style={{ width: WIDTH }}>
            {openMark ? full(openMark) : first}
          </div>
        </Floating>
      )}
      {cards && column && createPortal(
        <div ref={stack} data-side-cards="" className="absolute top-0">
          {talks.map((m) => (
            <div key={m.id} data-side-card={m.id} className="yi-side-card group/side" onPointerEnter={() => setHovered(m.id)} onPointerLeave={() => setHovered(null)}>
              {active === m.id
                ? <div role="dialog" aria-label="评论" data-thread="" className="bg-popover rounded-xl border p-2.5 shadow-md">{full(m)}</div>
                : <button type="button" aria-label={`${m.comments.length} 条评论`} className="hover:bg-accent/60 block w-full rounded-xl border border-transparent px-2.5 py-2 text-left" onClick={() => openCard(m.id)}><Glance mark={m} /></button>}
              {active !== m.id && m.color && <Button size="icon-xs" variant="ghost" aria-label="取消高亮" className="text-muted-foreground absolute top-1.5 right-1.5 opacity-0 group-hover/side:opacity-100 focus-visible:opacity-100" onClick={() => clearColor(docId, m)}><Eraser /></Button>}
            </div>
          ))}
          {draft && <div key={DRAFT} data-side-card={DRAFT} className="yi-side-card"><div role="dialog" aria-label="评论" data-thread="" className="bg-popover rounded-xl border p-2.5 shadow-md">{first}</div></div>}
        </div>, column)}
      {!cards && <Bubbles scroller={scroller} list={bubbles} active={open?.id} onOpen={(id) => { typed.current = false; setDraft(null); setOpen(open?.id === id && open.bubble ? null : { id, focus: false, bubble: true }) }} />}
    </div>
  )
}

/** 评论数放进正文列里，跟着正文滚动和缩放。 */
function Bubbles({ scroller, list, active, onOpen }: { scroller: RefObject<HTMLElement | null>; list: { id: string; top: number; left: number; count: number }[]; active?: string; onOpen(id: string): void }) {
  const column = scroller.current?.querySelector('.reading-column')
  return column && list.length ? createPortal(list.map((b) => (
    <button key={b.id} type="button" data-bubble={b.id} aria-label={`${b.count} 条评论`} style={{ top: b.top, left: b.left }} onClick={() => onOpen(b.id)}
      className={cn('text-muted-foreground hover:text-foreground hover:bg-accent absolute flex h-[22px] items-center gap-1 rounded px-1 text-xs tabular-nums select-none', active === b.id && 'bg-accent text-foreground')}>
      <MessageSquareText className="size-3.5" />{b.count > 1 && b.count}
    </button>
  )), column) : null
}

/** 贴着一段文字的浮层：跟着滚动走，文字滚出去就先藏起来。 */
function Floating({ range, scroller, above, bubble, children }: { range: Range; scroller: RefObject<HTMLElement | null>; above?: boolean; /** 贴着这条批注的图标，不贴着文字 */ bubble?: string; children: React.ReactNode }) {
  const el = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const box = scroller.current
    const node = el.current
    if (!box || !node) return
    let raf = 0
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
  }, [range, above, bubble, scroller])
  return <div ref={el} className="absolute top-0 left-0 z-30">{children}</div>
}
