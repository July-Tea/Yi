/** 用提示词说的一句：只显示名字，点一下看全文。展开、收起时点的那一行不动，鼠标不用追。 */
import { useLayoutEffect, useRef, useState } from 'react'
import { ChevronRight } from 'lucide-react'
import { cn } from '@/lib/utils'

const scrollerOf = (el: Element) => { for (let e = el.parentElement; e; e = e.parentElement) if (/auto|scroll/.test(getComputedStyle(e).overflowY)) return e; return null }

export function PromptSaid({ name, text, end }: { name: string; text: string; /** 靠右的气泡里：名字留在右边 */ end?: boolean }) {
  const [open, setOpen] = useState(false)
  const row = useRef<HTMLButtonElement>(null)
  const was = useRef<{ top: number; box: HTMLElement; anchor: string }>(undefined)
  const toggle = () => {
    const box = row.current && scrollerOf(row.current)
    if (box) { was.current = { top: row.current!.getBoundingClientRect().top, box, anchor: box.style.overflowAnchor }; box.style.overflowAnchor = 'none' }
    setOpen(!open)
  }
  useLayoutEffect(() => {
    const at = was.current
    if (!at || !row.current) return
    was.current = undefined
    at.box.scrollTop += row.current.getBoundingClientRect().top - at.top
    // 浏览器自己的对齐在下一次排版时才做，等它过去再还原
    requestAnimationFrame(() => requestAnimationFrame(() => { at.box.style.overflowAnchor = at.anchor }))
  }, [open])
  return (
    <>
      <button ref={row} type="button" data-prompt-said="" aria-expanded={open} className={cn('flex w-full min-w-0 items-center gap-1.5 text-left text-sm leading-[1.375rem]', end && 'justify-end')} onClick={toggle}>
        <span className="min-w-0 truncate">{name}</span><ChevronRight aria-hidden className={cn('text-muted-foreground size-3 shrink-0', open && 'rotate-90')} />
      </button>
      {open && <div data-lane="" className="text-muted-foreground max-h-48 overflow-auto text-[.8125rem] leading-5 break-words whitespace-pre-wrap select-text">{text}</div>}
    </>
  )
}
