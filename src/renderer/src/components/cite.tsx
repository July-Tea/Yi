/** 笔记里的引用：正文后面一个小出处（p.4），停上去看原文那一段，点句子增减引用的范围。 */
import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import { isolateHistory } from '@codemirror/commands'
import type { EditorView } from '@codemirror/view'
import { citeBlock, citeLink, citesIn, wholeOf, type CiteKind, type CiteSpot } from '@shared/cite'
import { stripCaption } from '@shared/captions'
import { kindOf, noteBlocks } from '@shared/note-blocks'
import { blockAt } from '@/components/note-block'
import { Button } from '@/components/ui/button'
import { askPages, citeInfo, labelFor, useCites } from '@/lib/cites'
import { mathHtml } from '@/lib/inline-math'
import { cn } from '@/lib/utils'

interface Shown { kind: CiteKind; href: string; quote: string | null; label: string; /** 在笔记里的位置；AI 正在写的、历史里的没有，只能看 */ at: { from: number; to: number; start: number; block: boolean } | null; el: HTMLElement }

function read(view: EditorView | null, el: HTMLElement): Shown {
  const { cite, href = '', quote, label = '原文' } = el.dataset
  const shown: Shown = { kind: cite as CiteKind, href, quote: quote || null, label, at: null, el }
  if (!view?.contentDOM.contains(el) || el.closest('.yi-note-draft, .yi-note-peek')) return shown
  const block = blockAt(el)
  const base = block ? view.posAtDOM(block.dom) : 0
  const list = citesIn(block ? block.api.text : view.state.doc.toString())
  const mine = block ? list[[...block.dom.querySelectorAll('[data-cite]')].indexOf(el)] : list.find((c) => c.from === view.posAtDOM(el))
  return mine && mine.href === href && mine.kind === cite ? { ...shown, at: { from: base + mine.from, to: base + mine.to, start: base + mine.start, block: !!block } } : shown
}

/** 点了第 i 句：没选上的，一直选到它；选在头尾的，去掉；中间的，选到它为止。至少留一句，总是连着的 */
export function toggleSentence(on: boolean[], i: number): boolean[] {
  const [a, b] = [on.indexOf(true), on.lastIndexOf(true)]
  const [from, to] = !on[i] ? [Math.min(a, i), Math.max(b, i)] : a === b ? [a, b] : i === a ? [a + 1, b] : i === b ? [a, b - 1] : [a, i]
  return on.map((_, k) => k >= from && k <= to)
}

const NO_VIEW: RefObject<EditorView | null> = { current: null }
/** 对话、问 AI、评论里也用它，没有 view，只能看。float：装着它的卡片很小，出处的卡片浮在整个窗口上 */
export function CiteCard({ docId, view = NO_VIEW, scroller, disabled = false, float, onGo }: { docId: string; view?: RefObject<EditorView | null>; scroller: RefObject<HTMLElement | null>; disabled?: boolean; float?: boolean; onGo(href: string, quote: string): void }) {
  const [shown, setShown] = useState<Shown | null>(null)
  const card = useRef<HTMLDivElement>(null)
  const timer = useRef(0)
  const latest = useRef({ shown, onGo })
  latest.current = { shown, onGo }
  useCites()
  const later = (run: () => void, ms: number) => { window.clearTimeout(timer.current); timer.current = window.setTimeout(run, ms) }
  const stay = () => window.clearTimeout(timer.current)
  const leave = () => later(() => setShown(null), 220)

  useEffect(() => {
    const box = scroller.current
    if (!box) return
    const chip = (e: Event) => (e.target as Element).closest?.<HTMLElement>('[data-cite]') ?? null
    const over = (e: MouseEvent) => {
      const el = chip(e)
      const now = latest.current.shown
      if (!el) { if (now) leave(); else stay(); return }
      if (e.buttons || el === now?.el) return stay()
      later(() => { if (el.isConnected) setShown(read(view.current, el)) }, now ? 60 : 140)
    }
    const out = (e: MouseEvent) => { if (!card.current?.contains(e.relatedTarget as Node | null)) leave() }
    // 点出处是去看原文，不挪光标，也不点开表格里的那一格
    const press = (e: MouseEvent) => { if (!e.button && chip(e)) { e.preventDefault(); e.stopPropagation() } }
    const click = (e: MouseEvent) => {
      const el = chip(e)
      if (!el) return
      e.preventDefault()
      e.stopPropagation()
      const { href = '', quote = '', label = '原文' } = el.dataset
      // 点过的那个留个记号，回头看得出论文停在哪一句
      if (view === NO_VIEW) {
        document.querySelectorAll('.yi-cite[data-now]').forEach((x) => x.removeAttribute('data-now'))
        el.setAttribute('data-now', '')
        away() // 眼睛要去看论文了，卡片别挡着
      }
      latest.current.onGo(href, quote || citeInfo(docId, { href, label, quote: null }).quote)
    }
    const away = () => { stay(); setShown(null) }
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape' && latest.current.shown) { e.stopPropagation(); away() } else if (latest.current.shown && !card.current?.contains(e.target as Node)) away() }
    box.addEventListener('mouseover', over)
    box.addEventListener('mouseleave', out)
    box.addEventListener('mousedown', press, true)
    box.addEventListener('click', click, true)
    const moved = (e: Event) => { if (!card.current?.contains(e.target as Node)) away() }
    const rolls = float ? document : box
    rolls.addEventListener('scroll', moved, { passive: true, capture: float })
    window.addEventListener('keydown', key, true)
    return () => {
      stay()
      box.removeEventListener('mouseover', over)
      box.removeEventListener('mouseleave', out)
      box.removeEventListener('mousedown', press, true)
      box.removeEventListener('click', click, true)
      rolls.removeEventListener('scroll', moved, { capture: float })
      window.removeEventListener('keydown', key, true)
    }
  }, [docId])

  const info = shown && citeInfo(docId, shown)
  // 这一段各句先认一次，改范围时不跟着变
  const [spot, setSpot] = useState<CiteSpot | null>(null)
  useLayoutEffect(() => { if (!shown) setSpot(null); else if (info?.spot && (!spot || spot.block !== info.spot.block)) setSpot(info.spot); else if (info?.spot && spot && info.spot.sentences.length === spot.sentences.length) setSpot(info.spot) }, [shown, info?.spot])
  useLayoutEffect(() => {
    const node = card.current
    const frame = float ? document.documentElement : scroller.current?.parentElement
    if (!node || !frame || !shown?.el.isConnected) return
    const box = frame.getBoundingClientRect()
    const rects = shown.el.getClientRects()
    const r = rects[rects.length - 1] ?? shown.el.getBoundingClientRect()
    const width = Math.min(float ? 380 : 432, box.width - 24)
    const [below, above] = [box.bottom - r.bottom - 14, r.top - box.top - 14]
    const up = below < Math.min(node.scrollHeight, 230) && above > below
    node.style.width = `${width}px`
    node.style.maxHeight = `${Math.max(150, Math.min(420, up ? above : below))}px`
    node.style.left = `${Math.round(Math.max(12, Math.min(r.left - box.left - 48, box.width - width - 12)))}px`
    node.style.top = up ? '' : `${Math.round(r.bottom - box.top + 6)}px`
    node.style.bottom = up ? `${Math.round(box.bottom - r.top + 6)}px` : ''
  }, [shown?.el, spot])
  useEffect(() => { if (spot) askPages(docId, spot.sentences.map((s) => s.text)) }, [spot?.block, docId])
  const chosen = useRef<HTMLSpanElement>(null)
  useLayoutEffect(() => { chosen.current?.scrollIntoView({ block: 'nearest' }) }, [spot?.block, shown?.el])
  if (!shown || !info) return null

  const { at } = shown
  const change = (changes: { from: number; to: number; insert: string }[]) => view.current?.dispatch({ changes, userEvent: 'input', annotations: isolateHistory.of('full') })
  /** 换成这几句 */
  const quoteAs = (quote: string, first: string) => {
    const v = view.current
    if (!v || !at) return
    const label = labelFor(docId, quote, first, info.label)
    const chip = shown.kind === 'chip'
    const [from, insert] = chip ? [at.from, citeLink(label, shown.href, quote)] : [at.start, citeBlock(label, shown.href, quote)]
    change([{ from, to: at.to, insert }])
    // 换了字，那个小出处是新画的：接着指着它
    requestAnimationFrame(() => {
      const start = chip ? from : from + insert.lastIndexOf(' [') + 1
      const to = from + insert.length
      const el = at.block ? null : [...v.contentDOM.querySelectorAll<HTMLElement>('[data-cite]')].find((x) => !blockAt(x) && v.posAtDOM(x) === start)
      if (at.block || !el) return setShown(null)
      setShown({ ...shown, label, quote, at: { ...at, from: start, to, start: chip ? at.start : from }, el })
    })
  }
  const pick = (i: number) => {
    if (!spot) return
    const on = toggleSentence(spot.sentences.map((s) => s.on), i)
    const next = spot.sentences.map((s, k) => ({ ...s, on: on[k] }))
    if (on.every((x, k) => x === spot.sentences[k].on)) return
    setSpot({ ...spot, sentences: next, partial: false })
    quoteAs(wholeOf(next), next.find((s) => s.on)!.text)
  }
  const text = at && !at.block ? view.current?.state.doc.toString() ?? '' : ''
  const spans = text ? noteBlocks(text) : []
  const row = at ? spans.findIndex((s) => at.from >= s.from && at.from < s.to) : -1
  /** 原话整段放到这一段下面 */
  const expand = () => {
    if (!at || row < 0) return
    const { to } = spans[row]
    const quote = info.spot ? wholeOf(info.spot.sentences) : info.quote
    const gap = /^[ \t]*/.exec(text.slice(0, at.from).split('').reverse().join(''))![0].length
    change([{ from: at.from - gap, to: at.to, insert: '' }, { from: to, to, insert: `\n\n${citeBlock(info.label, shown.href, quote)}${text.slice(to).trim() && !/^[ \t]*\n[ \t]*\n/.test(text.slice(to)) ? '\n' : ''}` }])
    setShown(null)
  }
  // 引用块独占一段、上面是普通文字，才能收上去
  const above = row > 0 && spans[row].from === at?.start && spans[row].to === at.to ? spans[row - 1] : null
  const kind = above && kindOf(text.slice(above.from, above.to))
  const folds = shown.kind === 'quote' && (kind === 'text' || kind === 'bullet' || kind === 'ordered')
  const collapse = () => {
    if (!at || !above) return
    const end = above.from + stripCaption(text.slice(above.from, above.to)).trimEnd().length
    change([{ from: end, to: end, insert: ' ' + citeLink(info.label, shown.href, info.quote) }, { from: above.to, to: at.to, insert: '' }])
    setShown(null)
  }
  const edits = !!at && !disabled
  const list = spot?.sentences
  const body = (
    <div ref={card} role="dialog" aria-label="原文出处" data-cite-card="" className={cn(float ? 'fixed z-50' : 'absolute z-20', 'bg-popover flex flex-col overflow-hidden rounded-xl border shadow-lg select-none')} onMouseEnter={stay} onMouseLeave={leave} onMouseDown={(e) => e.preventDefault()}>
      {info.where && <p className="text-muted-foreground shrink-0 truncate px-3.5 pt-2.5 text-xs">{info.where}</p>}
      <div data-lane="" className="yi-cite-text min-h-0 flex-1 overflow-auto overscroll-contain px-3.5 py-1.5" lang={/[\u3400-\u9fff]/.test(info.quote) ? 'zh-CN' : 'en'}>
        {list ? list.map((s, i) => (
          <span key={i}>
            {i > 0 && (s.para !== list[i - 1].para ? <br /> : ' ')}
            {edits && list.length > 1
              ? <span /* button 不能跟着文字折行 */ ref={s.on && !list[i - 1]?.on ? chosen : undefined} role="button" tabIndex={0} aria-pressed={s.on} onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); pick(i) } }} className={cn('yi-cite-line', s.on && 'yi-cite-on')} onClick={() => pick(i)} dangerouslySetInnerHTML={{ __html: mathHtml(s.text) }} />
              : <span className={cn(s.on ? list.length > 1 && 'yi-cite-on' : 'text-muted-foreground')} dangerouslySetInnerHTML={{ __html: mathHtml(s.text) }} />}
          </span>
        )) : info.quote ? <span dangerouslySetInnerHTML={{ __html: mathHtml(info.quote) }} /> : <span className="text-muted-foreground">这条批注已经删掉了</span>}
      </div>
      {(list || info.quote) && (
        <div className="flex shrink-0 items-center border-t p-1">
          {list ? <Button size="xs" variant="ghost" onClick={() => { setShown(null); onGo(shown.href, info.quote) }}>在论文里看</Button> : <span className="text-muted-foreground px-2 py-1 text-xs">稿子里没找到这句话</span>}
          {edits && shown.kind === 'chip' && row >= 0 && <Button size="xs" variant="ghost" onClick={expand}>放进笔记</Button>}
          {edits && spot?.partial && shown.kind === 'quote' && <Button size="xs" variant="ghost" onClick={() => quoteAs(wholeOf(spot.sentences), spot.sentences.find((s) => s.on)!.text)}>补成整句</Button>}
          {edits && folds && <Button size="xs" variant="ghost" onClick={collapse}>收成出处</Button>}
          {edits && list && list.length > 1 && <span className="text-muted-foreground ml-auto truncate pr-2 pl-3 text-xs">点句子增减范围</span>}
        </div>
      )}
    </div>
  )
  return float ? createPortal(body, document.body) : body
}
