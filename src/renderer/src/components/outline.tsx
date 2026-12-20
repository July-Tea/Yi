/**
 * 目录在右侧：平时只是正文右缘的一排短横线（长短表示层级，深色的是当前章节），指上去展开成浮层，不占版面；
 * 点顶栏最右的按钮则固定成一栏，正文让位。
 * 从页面上渲染出来的标题生成；翻译页优先用译文栏的标题。
 */
import { useEffect, useRef, useState, type RefObject } from 'react'
import { AnimatePresence, motion } from 'motion/react'
import { jumpTo } from '@/lib/flash'
import { cn } from '@/lib/utils'

type Item = { el: HTMLElement; level: number; text: string }

function headings(root: HTMLElement): Item[] {
  const all = [...root.querySelectorAll<HTMLElement>('.reading :is(h1,h2,h3):not(.sr-only)')]
  const source = all.filter((h) => !h.closest('[data-col="b"]'))
  const translated = all.filter((h) => h.closest('[data-col="b"]'))
  return (translated.length && translated.length >= source.length ? translated : source.length ? source : all).map((el) => {
    const copy = el.cloneNode(true) as HTMLElement
    copy.querySelectorAll('.katex-mathml, sup').forEach((n) => n.remove())
    return { el, level: Number(el.tagName[1]), text: copy.textContent?.trim() ?? '' }
  })
}

const CLOSE_MS = 400
const SAFE = 48
const TICK = ['w-4', 'w-3', 'w-2']

export function Outline({ root, pinned }: { root: RefObject<HTMLDivElement | null>; pinned: boolean }) {
  const [items, setItems] = useState<Item[]>([])
  const [active, setActive] = useState(0)
  const [open, setOpen] = useState(false)
  const rail = useRef<HTMLDivElement>(null)
  const list = useRef<HTMLDivElement>(null)
  const closing = useRef<number>(undefined)

  useEffect(() => {
    const el = root.current
    if (!el) return
    let found: Item[] = []
    let timer = 0
    let frame = 0
    const locate = () => {
      frame = 0
      const top = el.getBoundingClientRect().top + 96
      // 标题按文档顺序排列，位置单调：二分查找，不必读每个标题的版面
      let lo = 0
      let hi = found.length - 1
      let i = 0
      while (lo <= hi) {
        const mid = (lo + hi) >> 1
        if (found[mid].el.getBoundingClientRect().top < top) { i = mid; lo = mid + 1 } else hi = mid - 1
      }
      setActive(i)
    }
    const scan = () => { found = headings(el); setItems(found); locate() }
    scan()
    const observer = new MutationObserver(() => { window.clearTimeout(timer); timer = window.setTimeout(scan, 150) })
    observer.observe(el, { childList: true, subtree: true, characterData: true })
    const scroll = () => { frame ||= requestAnimationFrame(locate) }
    el.addEventListener('scroll', scroll, true)
    return () => {
      observer.disconnect()
      window.clearTimeout(timer)
      cancelAnimationFrame(frame)
      el.removeEventListener('scroll', scroll, true)
    }
  }, [root])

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
  // 浮层四周和右侧直到窗口边缘都算在内，走开了还有一点时间回来
  useEffect(() => {
    if (!open || pinned) return
    const stay = () => { window.clearTimeout(closing.current); closing.current = undefined }
    const move = (e: PointerEvent) => {
      const r = list.current?.parentElement?.getBoundingClientRect()
      if (!r) return
      if (e.buttons || (e.clientX >= r.left - SAFE && e.clientY >= r.top - SAFE && e.clientY <= r.bottom + SAFE)) stay()
      else closing.current ??= window.setTimeout(() => { closing.current = undefined; setOpen(false) }, CLOSE_MS)
    }
    window.addEventListener('pointermove', move)
    return () => { stay(); window.removeEventListener('pointermove', move) }
  }, [open, pinned])

  if (items.length < 2 && !pinned) return null
  const top = Math.min(...items.map((h) => h.level))
  const show = () => setOpen(true)
  const entries = items.map((h, i) => (
    <button
      key={i} type="button" title={h.text} data-current={i === active ? '' : undefined} aria-current={i === active ? 'location' : undefined} onClick={() => jumpTo(h.el, 'start')}
      style={{ paddingLeft: `${0.625 + (h.level - top) * 0.75}rem` }}
      className={cn('hover:bg-accent block w-full shrink-0 rounded-md py-1.5 pr-2.5 text-left text-[13px] leading-snug', i === active ? 'text-signal font-medium' : 'text-muted-foreground hover:text-foreground')}
    >
      <span className="line-clamp-2">{h.text}</span>
    </button>
  ))
  if (pinned)
    return (
      <nav aria-label="目录" className="w-60 shrink-0 border-l select-none">
        <div ref={list} className="relative h-full overflow-auto p-2">
          {items.length ? entries : <p className="text-muted-foreground px-2.5 py-1.5 text-xs leading-relaxed">这篇没有标题，列不出目录。</p>}
        </div>
      </nav>
    )
  return (
    <nav
      aria-label="目录" onFocus={show}
      // 只有焦点明确移到别处（键盘 Tab 走开）才收；点到浮层空白处焦点会落空，不算
      onBlur={(e) => { if (e.relatedTarget && !e.currentTarget.contains(e.relatedTarget)) setOpen(false) }}
      onKeyDown={(e) => { if (e.key === 'Escape') setOpen(false) }}
      // right-2.5：让开悬浮滚动条
      className="pointer-events-none absolute inset-y-0 right-2.5 z-20 flex items-center select-none"
    >
      <div ref={rail} aria-hidden="true" onPointerEnter={show} className={cn('pointer-events-auto relative flex max-h-[60%] flex-col items-end overflow-hidden py-2 pl-4 transition-opacity', open && 'opacity-0')}>
        {items.map((h, i) => (
          <span key={i} data-current={i === active ? '' : undefined} className="flex shrink-0 py-[5px]">
            <span className={cn('h-0.5 rounded-full transition-colors', TICK[Math.min(h.level - top, 2)], i === active ? 'bg-foreground' : 'bg-foreground/20')} />
          </span>
        ))}
      </div>
      <AnimatePresence>
        {open && (
          <motion.div
            initial={{ opacity: 0, x: 6 }} animate={{ opacity: 1, x: 0 }} exit={{ opacity: 0, x: 6 }} transition={{ duration: 0.14, ease: 'easeOut' }}
            // 滚动放在里层：滚动条上下让开圆角
            className="bg-popover pointer-events-auto absolute right-0 flex max-h-[70%] w-72 flex-col rounded-xl border py-1.5 shadow-lg"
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
