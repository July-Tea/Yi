/**
 * 目录在左侧：平时只是正文左缘的一排短横线（长短表示层级，深色的是当前章节），指上去展开成浮层，不占版面；
 * 点顶栏最右的按钮则固定在左边成一栏，正文让位。
 * 从页面上渲染出来的标题生成；翻译页优先用译文栏的标题。论文和笔记页共用。
 */
import { useEffect, useMemo, useRef, useState, type RefObject } from 'react'
import { flushSync } from 'react-dom'
import { List } from 'lucide-react'
import { markdownLanguage } from '@codemirror/lang-markdown'
import { EditorView } from '@codemirror/view'
import { AnimatePresence, motion } from 'motion/react'
import { jumpTo } from '@/lib/flash'
import { Button } from '@/components/ui/button'
import { POPOVER, useSlide } from '@/lib/slide'
import { flashAt } from '@/lib/flash-line'
import { lineAfter, offerLandmarks, opening } from '@/lib/scroll-marks'
import { cn } from '@/lib/utils'

type Item = { level: number; text: string; offset?: number; /** 它在页面上的哪里 */ inside: Element; /** 标题下面的第一行 */ line(): string; top(): number; jump(): void }

function headings(root: HTMLElement): Item[] {
  const all = [...root.querySelectorAll<HTMLElement>('.reading :is(h1,h2,h3):not(.sr-only, [data-side-cards] *)')]
  const source = all.filter((h) => !h.closest('[data-col="b"]'))
  const translated = all.filter((h) => h.closest('[data-col="b"]'))
  return (translated.length && translated.length >= source.length ? translated : source.length ? source : all).map((el) => {
    const copy = el.cloneNode(true) as HTMLElement
    copy.querySelectorAll('.katex-mathml, sup').forEach((n) => n.remove())
    return {
      level: Number(el.tagName[1]), text: copy.textContent?.trim() ?? '',
      inside: el, line: () => lineAfter(el),
      top: () => el.getBoundingClientRect().top,
      jump: () => jumpTo(el, 'start')
    }
  })
}

export function sourceHeadings(text: string) {
  const headings: { offset: number; level: number; text: string }[] = []
  markdownLanguage.parser.parse(text).iterate({ enter(node) {
    const match = /^(ATX|Setext)Heading([1-3])$/.exec(node.name)
    if (!match) return
    const label = text.slice(node.from, node.to).replace(/^#{1,3}[ 	]+|[ 	]+#+$|\n[ 	]*[=-]+[ 	]*$/g, '').replace(/\s+/g, ' ').trim()
    if (label) headings.push({ offset: node.from, level: Number(match[2]), text: label })
  } })
  return headings
}

/** 目录是否固定在左侧（不固定时悬停左缘展开）；开合时滑动，box 是目录和正文所在的那一行。 */
export function usePinned(name: string, key: string, box: RefObject<HTMLElement | null>) {
  const [pinned, setPinned] = useState(() => localStorage.getItem(key) === 'true')
  useEffect(() => localStorage.setItem(key, String(pinned)), [key, pinned])
  const [mounted, setMounted] = useState(pinned) // 收起时滑出去以后才换回短横线
  const nav = () => box.current?.querySelector<HTMLElement>('[data-toc]')
  const slide = useSlide(name, pinned, {
    begin: (open) => flushSync(() => { setPinned(open); if (open) setMounted(true) }),
    frame: (p) => { const el = nav(); if (el) el.style.marginLeft = `${(p - 1) * el.offsetWidth}px` },
    end: (open) => { const el = nav(); if (el) el.style.marginLeft = ''; if (!open) flushSync(() => setMounted(false)) }
  })
  return { pinned, mounted, toggle: () => slide(!pinned) }
}

export function OutlineButton({ label, toc }: { label: string; toc: ReturnType<typeof usePinned> }) {
  return <Button size="icon" variant="ghost" className={cn('size-7 [&_svg:not([class*=size-])]:size-3.5', toc.pinned && 'bg-accent')} aria-label={label} aria-pressed={toc.pinned} onClick={toc.toggle}><List /></Button>
}

const CLOSE_MS = 400
const SAFE = 48
const TICK = ['w-3', 'w-[9px]', 'w-1.5']

export function Outline({ root, pinned, source, label = '目录', onMove }: { /** 拖标题换各节的先后：from 那一节挪到 before 那一节前面，null 是末尾（都是标题在源码里的位置） */ onMove?(from: number, before: number | null): void; label?: string; root: RefObject<HTMLDivElement | null>; pinned: boolean; source?: string }) {
  const parsed = useMemo(() => source === undefined ? undefined : sourceHeadings(source), [source])
  const [items, setItems] = useState<Item[]>([])
  const [active, setActive] = useState(0)
  const [open, setOpen] = useState(false)
  const rail = useRef<HTMLDivElement>(null)
  const list = useRef<HTMLDivElement>(null)
  const closing = useRef<number>(undefined)
  /** 刚点过的那一节：文末的滚不到顶上，也认它，直到人自己滚动 */
  const chosen = useRef<number | null>(null)

  useEffect(() => {
    const el = root.current
    if (!el) return
    let found: Item[] = []
    let timer = 0
    let frame = 0
    const locate = () => {
      frame = 0
      if (chosen.current !== null && found[chosen.current]) return setActive(chosen.current)
      const top = el.getBoundingClientRect().top + 96
      // 标题按文档顺序排列，位置单调：二分查找，不必读每个标题的版面
      let lo = 0
      let hi = found.length - 1
      let i = 0
      while (lo <= hi) {
        const mid = (lo + hi) >> 1
        if (found[mid].top() < top) { i = mid; lo = mid + 1 } else hi = mid - 1
      }
      setActive(i)
    }
    const scan = () => {
      const editor = parsed && el.querySelector<HTMLElement>('.cm-editor')
      const view = editor && EditorView.findFromDOM(editor)
      if (parsed && view) {
        found = parsed.map(({ offset, level, text }) => ({
          level, text, offset, inside: view.dom,
          line: () => {
            const next = view.state.doc.sliceString(offset, offset + 1200).split('\n').slice(1).find((l) => l.trim() && !/^\s*(<!--|[=-]+\s*$|\$\$|!\[)/.test(l)) ?? ''
            return /^#/.test(next) ? '' : opening(next.replace(/\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/[*_`>|]/g, '').trim())
          },
          top: () => view.documentTop + view.lineBlockAt(Math.min(offset, view.state.doc.length)).top,
          jump: () => flashAt(view, Math.min(offset, view.state.doc.length))
        }))
      } else {
        found = parsed ? [] : headings(el)
      }
      setItems(found)
      locate()
    }
    scan()
    const observer = new MutationObserver(() => { window.clearTimeout(timer); timer = window.setTimeout(scan, 150) })
    observer.observe(el, { childList: true, subtree: true, characterData: true })
    // 滚动条上也标出各个标题
    const unmark = offerLandmarks(() => (found.length < 2 ? [] : found.filter((h) => h.text).map((h) => ({ inside: h.inside, top: h.top, card: () => ({ title: h.text, after: h.line() }) }))))
    const scroll = () => { frame ||= requestAnimationFrame(locate) }
    const free = () => { chosen.current = null }
    el.addEventListener('scroll', scroll, true)
    for (const name of ['wheel', 'pointerdown', 'keydown'] as const) el.addEventListener(name, free, { capture: true, passive: true })
    return () => {
      for (const name of ['wheel', 'pointerdown', 'keydown'] as const) el.removeEventListener(name, free, true)
      unmark()
      observer.disconnect()
      window.clearTimeout(timer)
      cancelAnimationFrame(frame)
      el.removeEventListener('scroll', scroll, true)
    }
  }, [root, parsed])

  // 标题很多时横线和列表都会超高：让当前章节保持可见
  useEffect(() => {
    for (const box of [rail.current, list.current]) {
      const at = box?.querySelector<HTMLElement>('[data-current]')
      if (!box || !at) continue
      // 看得见就不动（免得列表在手下跳）；看不见才滚到中间
      if (at.offsetTop < box.scrollTop + 8 || at.offsetTop + at.offsetHeight > box.scrollTop + box.clientHeight - 8) box.scrollTop = at.offsetTop - (box.clientHeight - at.offsetHeight) / 2
    }
  }, [active, open, items, pinned])

  // 浮层开着时按指针离它多远决定收不收，而不是一出边界就收：
  // 浮层四周都算在内，走开了还有一点时间回来
  useEffect(() => {
    if (!open || pinned) return
    const stay = () => { window.clearTimeout(closing.current); closing.current = undefined }
    const move = (e: PointerEvent) => {
      const r = list.current?.parentElement?.getBoundingClientRect()
      if (!r) return
      if (e.buttons || (e.clientX >= r.left - SAFE && e.clientX <= r.right + SAFE && e.clientY >= r.top - SAFE && e.clientY <= r.bottom + SAFE)) stay()
      else closing.current ??= window.setTimeout(() => { closing.current = undefined; setOpen(false) }, CLOSE_MS)
    }
    window.addEventListener('pointermove', move)
    return () => { stay(); window.removeEventListener('pointermove', move) }
  }, [open, pinned])

  const top = Math.min(...items.map((h) => h.level))
  const show = () => setOpen(true)
  // 拖一条标题：它那一节（连同下级）整个挪走
  const moved = useRef(false)
  const [carry, setCarry] = useState<{ from: number; end: number; to: number } | null>(null)
  const grab = (e: React.PointerEvent<HTMLButtonElement>, i: number) => {
    moved.current = false
    if (e.button || !onMove || items[i].offset === undefined) return
    const y0 = e.clientY
    const next = items.findIndex((h, k) => k > i && h.level <= items[i].level)
    const end = next < 0 ? items.length : next
    let to = -1
    const go = (m: PointerEvent) => {
      if (!moved.current && Math.abs(m.clientY - y0) < 5) return
      moved.current = true
      const box = list.current!
      const r = box.getBoundingClientRect()
      if (m.clientY < r.top + 24) box.scrollTop -= 8
      else if (m.clientY > r.bottom - 24) box.scrollTop += 8
      const rows = [...box.querySelectorAll<HTMLElement>('[data-toc-item]')]
      const at = rows.findIndex((el) => { const b = el.getBoundingClientRect(); return m.clientY < b.top + b.height / 2 })
      to = at < 0 ? items.length : at
      if (to >= i && to <= end) to = -1 // 还是原来的地方
      setCarry({ from: i, end, to })
    }
    const stop = (m: Event) => {
      for (const name of ['pointerup', 'pointercancel', 'keydown'] as const) window.removeEventListener(name, stop, true)
      window.removeEventListener('pointermove', go)
      setCarry(null)
      if (m.type === 'keydown') { m.preventDefault(); m.stopPropagation() }
      if (m.type === 'pointerup' && moved.current && to >= 0) { chosen.current = null; onMove(items[i].offset!, items[to]?.offset ?? null) }
    }
    window.addEventListener('pointermove', go)
    for (const name of ['pointerup', 'pointercancel', 'keydown'] as const) window.addEventListener(name, stop, true)
  }
  const entries = items.map((h, i) => (
    <button
      key={i} type="button" data-toc-item="" onPointerDown={(e) => grab(e, i)} data-drop={carry?.to === i ? 'before' : carry && carry.to === items.length && i === items.length - 1 ? 'after' : undefined} data-current={i === active ? '' : undefined} aria-current={i === active ? 'location' : undefined} onClick={() => { if (moved.current) return; chosen.current = i; setActive(i); h.jump() }}
      style={{ paddingLeft: `${0.625 + (h.level - top) * 0.75}rem` }}
      className={cn('hover:bg-accent relative block w-full shrink-0 rounded-md py-1.5 pr-2.5 text-left text-[13px] leading-snug', i === active ? 'text-signal font-medium' : 'text-muted-foreground hover:text-foreground', carry && i >= carry.from && i < carry.end && 'opacity-40')}
    >
      <span className="line-clamp-2">{h.text}</span>
    </button>
  ))
  if (pinned)
    return (
      <nav data-toc="" aria-label={label} className="bg-background w-60 max-w-[40%] shrink-0 border-r select-none">
        <div ref={list} data-lane="" className="relative h-full overflow-auto p-2">
          {items.length ? entries : <p className="text-muted-foreground px-2.5 py-1.5 text-xs leading-relaxed">这篇没有标题，列不出目录。</p>}
        </div>
      </nav>
    )
  if (items.length < 2) return null
  return (
    <nav
      aria-label={label} onFocus={show}
      // 只有焦点明确移到别处（键盘 Tab 走开）才收；点到浮层空白处焦点会落空，不算
      onBlur={(e) => { if (e.relatedTarget && !e.currentTarget.contains(e.relatedTarget)) setOpen(false) }}
      onKeyDown={(e) => { if (e.key === 'Escape') setOpen(false) }}
      className="pointer-events-none absolute inset-y-0 left-1 z-20 flex items-center select-none"
    >
      <div ref={rail} aria-hidden="true" onPointerEnter={show} className={cn('pointer-events-auto relative flex max-h-[60%] flex-col items-start overflow-hidden py-2 pr-3 transition-opacity', open && 'opacity-0')}>
        {items.map((h, i) => (
          <span key={i} data-current={i === active ? '' : undefined} className="flex shrink-0 py-[5px]">
            <span className={cn('h-0.5 rounded-full transition-colors', TICK[Math.min(h.level - top, 2)], i === active ? 'bg-foreground' : 'bg-foreground/20')} />
          </span>
        ))}
      </div>
      <AnimatePresence>
        {open && (
          <motion.div
            initial={{ opacity: 0, transform: 'translateX(-2rem)' }} animate={{ opacity: 1, transform: 'translateX(0rem)' }} exit={{ opacity: 0, transform: 'translateX(-2rem)' }} transition={POPOVER}
            // 滚动放在里层：滚动条上下让开圆角
            className="bg-popover pointer-events-auto absolute left-1 flex max-h-[70%] w-72 max-w-[calc(100cqw-1rem)] flex-col rounded-xl border py-1.5 shadow-lg"
          >
            <div ref={list} data-no-scrollbar="" className="relative flex min-h-0 flex-col overflow-auto overscroll-contain px-1.5">{entries}</div>
          </motion.div>
        )}
      </AnimatePresence>
      {/* 收起时给键盘一个入口：聚焦即展开 */}
      {!open && <button type="button" className="sr-only pointer-events-auto" onFocus={show}>打开目录</button>}
    </nav>
  )
}
