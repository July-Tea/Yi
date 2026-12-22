/**
 * 目录在右侧：平时只是正文右缘的一排短横线（长短表示层级，深色的是当前章节），指上去展开成浮层，不占版面；
 * 点顶栏最右的按钮则固定成一栏，正文让位。
 * 从页面上渲染出来的标题生成；翻译页优先用译文栏的标题。
 */
import { useEffect, useMemo, useRef, useState, type RefObject } from 'react'
import { markdownLanguage } from '@codemirror/lang-markdown'
import { EditorView } from '@codemirror/view'
import { AnimatePresence, motion, useReducedMotion } from 'motion/react'
import { jumpTo } from '@/lib/flash'
import { SLIDE_CURVE, SLIDE_MS } from '@/lib/slide'
import { cn } from '@/lib/utils'

type Item = { level: number; text: string; top(): number; jump(): void }

function headings(root: HTMLElement): Item[] {
  const all = [...root.querySelectorAll<HTMLElement>('.reading :is(h1,h2,h3):not(.sr-only)')]
  const source = all.filter((h) => !h.closest('[data-col="b"]'))
  const translated = all.filter((h) => h.closest('[data-col="b"]'))
  return (translated.length && translated.length >= source.length ? translated : source.length ? source : all).map((el) => {
    const copy = el.cloneNode(true) as HTMLElement
    copy.querySelectorAll('.katex-mathml, sup').forEach((n) => n.remove())
    return {
      level: Number(el.tagName[1]), text: copy.textContent?.trim() ?? '',
      top: () => el.getBoundingClientRect().top,
      jump: () => jumpTo(el, 'start')
    }
  })
}

function sourceHeadings(text: string) {
  const headings: { offset: number; level: number; text: string }[] = []
  markdownLanguage.parser.parse(text).iterate({ enter(node) {
    const match = /^(ATX|Setext)Heading([1-3])$/.exec(node.name)
    if (!match) return
    const label = text.slice(node.from, node.to).replace(/^#{1,3}[ 	]+|[ 	]+#+$|\n[ 	]*[=-]+[ 	]*$/g, '').replace(/\s+/g, ' ').trim()
    if (label) headings.push({ offset: node.from, level: Number(match[2]), text: label })
  } })
  return headings
}

const CLOSE_MS = 400
const SAFE = 48
const TICK = ['w-4', 'w-3', 'w-2']

export function Outline({ root, pinned, source }: { root: RefObject<HTMLDivElement | null>; pinned: boolean; source?: string }) {
  const parsed = useMemo(() => source === undefined ? undefined : sourceHeadings(source), [source])
  const [items, setItems] = useState<Item[]>([])
  const [active, setActive] = useState(0)
  const [open, setOpen] = useState(false)
  const rail = useRef<HTMLDivElement>(null)
  const list = useRef<HTMLDivElement>(null)
  const column = useRef<HTMLDivElement>(null)
  const transition = { duration: useReducedMotion() ? 0 : SLIDE_MS / 1000, ease: SLIDE_CURVE }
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
        if (found[mid].top() < top) { i = mid; lo = mid + 1 } else hi = mid - 1
      }
      setActive(i)
    }
    const scan = () => {
      const editor = parsed && el.querySelector<HTMLElement>('.cm-editor')
      const view = editor && EditorView.findFromDOM(editor)
      if (parsed && view) {
        found = parsed.map(({ offset, level, text }) => ({
          level, text,
          top: () => view.documentTop + view.lineBlockAt(Math.min(offset, view.state.doc.length)).top,
          jump: () => view.dispatch({ effects: EditorView.scrollIntoView(Math.min(offset, view.state.doc.length), { y: 'start' }) })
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
    el.addEventListener('scroll', scroll, true)
    return () => {
      observer.disconnect()
      window.clearTimeout(timer)
      cancelAnimationFrame(frame)
      el.removeEventListener('scroll', scroll, true)
    }
  }, [root, parsed])

  // 标题很多时横线和列表都会超高：让当前章节保持可见
  useEffect(() => {
    for (const box of [rail.current, list.current, column.current]) {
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

  const top = Math.min(...items.map((h) => h.level))
  const show = () => setOpen(true)
  const entries = items.map((h, i) => (
    <button
      key={i} type="button" data-current={i === active ? '' : undefined} aria-current={i === active ? 'location' : undefined} onClick={h.jump}
      style={{ paddingLeft: `${0.625 + (h.level - top) * 0.75}rem` }}
      className={cn('hover:bg-accent block w-full shrink-0 rounded-md py-1.5 pr-2.5 text-left text-[13px] leading-snug', i === active ? 'text-signal font-medium' : 'text-muted-foreground hover:text-foreground')}
    >
      <span className="line-clamp-2">{h.text}</span>
    </button>
  ))
  // 整串 transform（而不是 x）才会交给合成线程。popLayout：收起时立刻让出版面，自己浮在正文上滑出去
  const fixed = (
    <AnimatePresence initial={false} mode="popLayout">
      {pinned && (
        <motion.nav
          key="pinned" aria-label="目录" className="bg-background relative z-30 w-60 max-w-[40%] shrink-0 border-l select-none"
          initial={{ transform: 'translateX(100%)' }} animate={{ transform: 'translateX(0%)' }} exit={{ transform: 'translateX(100%)' }} transition={transition}
        >
          <div ref={column} className="relative h-full overflow-auto p-2">
            {items.length ? entries : <p className="text-muted-foreground px-2.5 py-1.5 text-xs leading-relaxed">这篇没有标题，列不出目录。</p>}
          </div>
        </motion.nav>
      )}
    </AnimatePresence>
  )
  return (
    <>
    {fixed}
    {!pinned && items.length > 1 && <nav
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
            initial={{ opacity: 0, transform: 'translateX(2rem)' }} animate={{ opacity: 1, transform: 'translateX(0rem)' }} exit={{ opacity: 0, transform: 'translateX(2rem)' }} transition={transition}
            // 滚动放在里层：滚动条上下让开圆角
            className="bg-popover pointer-events-auto absolute right-0 flex max-h-[70%] w-72 flex-col rounded-xl border py-1.5 shadow-lg"
          >
            <div ref={list} data-no-scrollbar="" className="relative flex min-h-0 flex-col overflow-auto overscroll-contain px-1.5">{entries}</div>
          </motion.div>
        )}
      </AnimatePresence>
      {/* 收起时给键盘一个入口：聚焦即展开 */}
      {!open && <button type="button" className="sr-only pointer-events-auto" onFocus={show}>打开目录</button>}
    </nav>}
    </>
  )
}
