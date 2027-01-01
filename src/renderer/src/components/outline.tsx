/**
 * 目录在左侧，点顶栏最右的按钮在三种之间换：不显示；正文左缘一排短横线（长短表示层级，深色的是当前章节），
 * 指上去展开成浮层，不占版面；常驻，固定在左边成一栏，正文让位。
 * 从页面上渲染出来的标题生成；翻译页优先用译文栏的标题。论文和笔记页共用。
 */
import { useEffect, useMemo, useRef, useState, type RefObject } from 'react'
import { flushSync } from 'react-dom'
import { X } from 'lucide-react'
import type { Bookmarks, Placed } from '@/components/bookmarks'
import { markdownLanguage } from '@codemirror/lang-markdown'
import { EditorView } from '@codemirror/view'
import { AnimatePresence, motion } from 'motion/react'
import { jumpTo } from '@/lib/flash'
import { Button } from '@/components/ui/button'
import { POPOVER, useSlide } from '@/lib/slide'
import { flashAt } from '@/lib/flash-line'
import { cn } from '@/lib/utils'

type Item = { level: number; text: string; offset?: number; el?: HTMLElement; top(): number; jump(): void }

function headings(root: HTMLElement): Item[] {
  const all = [...root.querySelectorAll<HTMLElement>('.reading :is(h1,h2,h3):not(.sr-only, [data-side-cards] *)')]
  const source = all.filter((h) => !h.closest('[data-col="b"]'))
  const translated = all.filter((h) => h.closest('[data-col="b"]'))
  return (translated.length && translated.length >= source.length ? translated : source.length ? source : all).map((el) => {
    const copy = el.cloneNode(true) as HTMLElement
    copy.querySelectorAll('.katex-mathml, sup').forEach((n) => n.remove())
    return {
      el, level: Number(el.tagName[1]), text: copy.textContent?.trim() ?? '',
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

/** 不显示、正常（左缘短横线，指上去展开）、常驻（固定成一栏） */
type Mode = 'off' | 'rail' | 'pinned'
const NEXT: Record<Mode, Mode> = { off: 'rail', rail: 'pinned', pinned: 'off' }
const NAME: Record<Mode, string> = { off: '不显示', rail: '正常', pinned: '常驻' }

/** 目录现在是哪一种，点一下换下一种；常驻的那一栏进出时滑动，box 是目录和正文所在的那一行。 */
export function useOutline(name: string, key: string, box: RefObject<HTMLElement | null>) {
  // 以前只记固定与否（true / false）
  const [mode, setMode] = useState<Mode>(() => { const was = localStorage.getItem(key); return was === 'true' || was === 'pinned' ? 'pinned' : was === 'off' ? 'off' : 'rail' })
  useEffect(() => localStorage.setItem(key, mode), [key, mode])
  const [mounted, setMounted] = useState(mode === 'pinned') // 收起时滑出去以后才撤掉那一栏
  const nav = () => box.current?.querySelector<HTMLElement>('[data-toc]')
  const slide = useSlide(name, mode === 'pinned', {
    begin: (open) => flushSync(() => { setMode(open ? 'pinned' : 'off'); if (open) setMounted(true) }),
    frame: (p) => { const el = nav(); if (el) el.style.marginLeft = `${(p - 1) * el.offsetWidth}px` },
    end: (open) => { const el = nav(); if (el) el.style.marginLeft = ''; if (!open) flushSync(() => setMounted(false)) }
  })
  const next = () => { const to = NEXT[mode]; if (to === 'rail') setMode(to); else slide(to === 'pinned') }
  return { mode, shown: mounted ? 'pinned' as const : mode, next }
}

/** 三种状态是同一个图标在变：划掉的三条线、三条线、收进一栏的三条线（样式在 index.css） */
export function OutlineButton({ label, toc }: { label: string; toc: ReturnType<typeof useOutline> }) {
  return (
    <Button size="icon" variant="ghost" className={cn('size-7', toc.mode === 'pinned' && 'bg-accent')} aria-label={label} aria-description={NAME[toc.mode]} data-mode={toc.mode} onClick={toc.next}>
      <svg className="yi-toc-icon size-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
        <g><path d="M3 6h18" /><path d="M3 12h12" /><path d="M3 18h15" /></g>
        <path data-edge="" d="M20 4v16" />
        <path data-slash="" d="M4 21L20 3" pathLength="1" />
      </svg>
    </Button>
  )
}

const CLOSE_MS = 400
const SAFE = 48
const TICK = ['w-3', 'w-[9px]', 'w-1.5']

export function Outline({ root, mode, source, label = '目录', onMove, bookmarks }: { /** 预览页的书签：按在文中的位置插在标题之间 */ bookmarks?: Bookmarks; /** 拖标题换各节的先后：from 那一节挪到 before 那一节前面，null 是末尾（都是标题在源码里的位置） */ onMove?(from: number, before: number | null): void; label?: string; root: RefObject<HTMLDivElement | null>; mode: Mode; source?: string }) {
  const parsed = useMemo(() => source === undefined ? undefined : sourceHeadings(source), [source])
  const pinned = mode === 'pinned'
  const off = mode === 'off'
  const [born] = useState(mode) // 按钮点出来的才滑入，打开文章、换页签时直接在
  const switched = useRef(false)
  if (mode !== born) switched.current = true
  const [items, setItems] = useState<Item[]>([])
  const [active, setActive] = useState(0)
  const [open, setOpen] = useState(false)
  const rail = useRef<HTMLDivElement>(null)
  const list = useRef<HTMLDivElement>(null)
  const closing = useRef<number>(undefined)
  const [renaming, setRenaming] = useState<string | null>(null)
  const editing = useRef(false)
  editing.current = renaming !== null
  /** 刚点过的那一节：文末的滚不到顶上，也认它，直到人自己滚动 */
  const chosen = useRef<number | null>(null)

  useEffect(() => {
    const el = root.current
    if (off) return setOpen(false)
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
          level, text, offset,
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
    const scroll = () => { frame ||= requestAnimationFrame(locate) }
    const free = () => { chosen.current = null }
    el.addEventListener('scroll', scroll, true)
    for (const name of ['wheel', 'pointerdown', 'keydown'] as const) el.addEventListener(name, free, { capture: true, passive: true })
    return () => {
      for (const name of ['wheel', 'pointerdown', 'keydown'] as const) el.removeEventListener(name, free, true)
      observer.disconnect()
      window.clearTimeout(timer)
      cancelAnimationFrame(frame)
      el.removeEventListener('scroll', scroll, true)
    }
  }, [root, parsed, off])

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
      if (editing.current || e.buttons || (e.clientX >= r.left - SAFE && e.clientX <= r.right + SAFE && e.clientY >= r.top - SAFE && e.clientY <= r.bottom + SAFE)) stay()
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
  /** 第 k 个位置放在前 k 个标题之后；正好落在标题上的，记在那个标题上，不另占一行 */
  const onHeading = new Map<number, Placed>()
  const between = new Map<number, Placed[]>()
  for (const b of bookmarks?.placed ?? []) {
    const k = items.filter((h) => h.el && (h.el === b.el || h.el.compareDocumentPosition(b.el) & Node.DOCUMENT_POSITION_FOLLOWING)).length
    if (k && items[k - 1].el === b.el) onHeading.set(k - 1, b)
    else between.set(k, [...(between.get(k) ?? []), b])
  }
  const depth = (k: number) => (k ? items[k - 1].level - top + 1 : 0)
  const ribbon = (d: number, at = 0.25) => <span aria-hidden="true" data-ribbon="" className="yi-ribbon absolute top-[9px] h-2.5 w-1.5 opacity-60 group-hover/toc:opacity-100" style={{ left: `${at + d * 0.75}rem` }} />
  const remove = (b: Placed) => (
    <button type="button" aria-label="删除书签" title="删除书签" onClick={() => bookmarks!.remove(b.id)}
      className="text-muted-foreground hover:bg-border absolute top-1 right-1 flex size-5 items-center justify-center rounded opacity-0 group-hover/toc:opacity-100 focus-visible:opacity-100"><X className="size-3" /></button>
  )
  const saved = (b: Placed, d: number) => (
    <div key={b.id} data-toc-bookmark="" className="group/toc relative shrink-0">
      {ribbon(d)}
      {renaming === b.id ? (
        <input
          autoFocus defaultValue={b.label} aria-label="书签名字" onFocus={(e) => e.currentTarget.select()}
          onBlur={(e) => { setRenaming(null); bookmarks!.rename(b.id, e.currentTarget.value) }}
          onKeyDown={(e) => {
            if (e.key !== 'Enter' && e.key !== 'Escape') return
            e.preventDefault()
            e.stopPropagation()
            if (e.key === 'Escape') e.currentTarget.value = b.label
            e.currentTarget.blur()
          }}
          style={{ paddingLeft: `${1 + d * 0.75}rem` }}
          className="border-signal w-full border-b bg-transparent py-1.5 pr-7 text-xs outline-none"
        />
      ) : (
        <button
          type="button" title="双击改名" onClick={() => jumpTo(b.el, 'start')} onDoubleClick={() => setRenaming(b.id)}
          style={{ paddingLeft: `${1 + d * 0.75}rem` }}
          className="hover:bg-accent text-muted-foreground hover:text-foreground block w-full truncate rounded-md py-1.5 pr-7 text-left text-xs leading-snug"
        >
          {b.label}
        </button>
      )}
      {remove(b)}
    </div>
  )
  const headingEntries = items.map((h, i) => (
    <button
      key={i} type="button" data-toc-item="" onPointerDown={(e) => grab(e, i)} data-drop={carry?.to === i ? 'before' : carry && carry.to === items.length && i === items.length - 1 ? 'after' : undefined} data-current={i === active ? '' : undefined} aria-current={i === active ? 'location' : undefined} onClick={() => { if (moved.current) return; chosen.current = i; setActive(i); h.jump() }}
      style={{ paddingLeft: `${0.625 + (h.level - top) * 0.75}rem` }}
      className={cn('hover:bg-accent relative block w-full shrink-0 rounded-md py-1.5 pr-2.5 text-left text-[13px] leading-snug', i === active ? 'text-signal font-medium' : 'text-muted-foreground hover:text-foreground', carry && i >= carry.from && i < carry.end && 'opacity-40')}
    >
      <span className="block truncate">{h.text}</span>
    </button>
  ))
  const entries = [
    ...(between.get(0) ?? []).map((b) => saved(b, 0)),
    ...headingEntries.flatMap((entry, i) => {
      const own = onHeading.get(i)
      return [
        own ? <div key={i} className="group/toc relative shrink-0 [&>[data-toc-item]]:pr-7">{ribbon(items[i].level - top, 0.0625)}{entry}{remove(own)}</div> : entry,
        ...(between.get(i + 1) ?? []).map((b) => saved(b, depth(i + 1)))
      ]
    })
  ]
  const mini = (id: string) => <span key={id} className="flex shrink-0 py-[5px]"><span className="bg-signal/60 h-0.5 w-2 rounded-full" /></span>
  if (pinned)
    return (
      <nav data-toc="" aria-label={label} className="bg-background w-60 max-w-[40%] shrink-0 border-r select-none">
        <div ref={list} data-lane="" className="relative h-full overflow-auto p-2">
          {entries}
        </div>
      </nav>
    )
  return (
    <AnimatePresence>
    {!off && entries.length > 0 && <motion.nav
      initial={!switched.current ? false : { opacity: 0, x: -12 }} animate={{ opacity: 1, x: 0 }} exit={{ opacity: 0, x: -12 }} transition={POPOVER}
      aria-label={label} onFocus={show}
      // 只有焦点明确移到别处（键盘 Tab 走开）才收；点到浮层空白处焦点会落空，不算
      onBlur={(e) => { if (e.relatedTarget && !e.currentTarget.contains(e.relatedTarget)) setOpen(false) }}
      onKeyDown={(e) => { if (e.key === 'Escape') setOpen(false) }}
      className="pointer-events-none absolute inset-y-0 left-1 z-20 flex items-center select-none"
    >
      <div ref={rail} aria-hidden="true" onPointerEnter={show} className={cn('pointer-events-auto relative flex max-h-[60%] flex-col items-start overflow-hidden py-2 pr-3 transition-opacity', open && 'opacity-0')}>
        {(between.get(0) ?? []).map((b) => mini(b.id))}
        {items.flatMap((h, i) => [
          <span key={i} data-current={i === active ? '' : undefined} className="flex shrink-0 py-[5px]">
            <span className={cn('h-0.5 rounded-full transition-colors', TICK[Math.min(h.level - top, 2)], i === active ? 'bg-foreground' : onHeading.has(i) ? 'bg-signal/60' : 'bg-foreground/20')} />
          </span>,
          ...(between.get(i + 1) ?? []).map((b) => mini(b.id))
        ])}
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
    </motion.nav>}
    </AnimatePresence>
  )
}
