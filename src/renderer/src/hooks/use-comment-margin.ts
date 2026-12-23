import { useCallback, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { isSliding, SLID, useSlide } from '@/lib/slide'

/** 正文加一列评论至少要这么宽，再窄正文就没法读了 */
export const MARGIN_MIN = 740

export const marginFits = (box: HTMLElement | null) => !!box && box.clientWidth >= MARGIN_MIN

/**
 * 预览右侧给评论让出来的一列。窗口够宽时正文不动，不够宽时往左让；让的时候正在读的那一行留在原处。
 * 返回 true 表示已经让好，可以放卡片。
 */
export function useCommentMargin(scroller: RefObject<HTMLElement | null>, wanted: boolean, content: unknown): boolean {
  const [fits, setFits] = useState(false)
  const [open, setOpen] = useState(false)
  const want = wanted && fits
  const since = useRef({ content, at: performance.now() })
  if (since.current.content !== content) since.current = { content, at: performance.now() }

  useLayoutEffect(() => {
    const box = scroller.current
    if (!box) return
    const check = () => { if (!isSliding()) setFits(marginFits(box)) }
    check()
    const observer = new ResizeObserver(check)
    observer.observe(box)
    window.addEventListener(SLID, check)
    return () => { observer.disconnect(); window.removeEventListener(SLID, check) }
  }, [scroller])

  /** 记下眼前的一行；返回的函数把它放回原来的高度 */
  const hold = useCallback(() => {
    const box = scroller.current!
    const reading = box.querySelector('.reading-column > .reading')
    if (!reading || box.scrollTop < 1) return () => {}
    const view = box.getBoundingClientRect()
    const r = reading.getBoundingClientRect()
    const line = document.caretRangeFromPoint(r.left + r.width / 2, view.top + view.height * 0.3)
    if (!line || !reading.contains(line.startContainer)) return () => {}
    const top = () => (line.getClientRects()[0] ?? line.startContainer.parentElement!.getBoundingClientRect()).top
    const before = top()
    return () => { const moved = top() - before; if (Math.abs(moved) >= 1) box.scrollTop += moved }
  }, [scroller])
  const width = useCallback((p: number) => scroller.current?.querySelector<HTMLElement>('.reading-column')?.style.setProperty('--beside', String(p)), [scroller])

  const keep = useRef(() => {})
  const at = useRef(0)
  /** 滑动途中用户滚动、或跳去了别处：以新的位置为准，不往回拉 */
  const step = (p: number) => {
    const box = scroller.current
    if (!box) return
    if (Math.abs(box.scrollTop - at.current) >= 1) keep.current = hold()
    width(p)
    keep.current()
    at.current = box.scrollTop
  }
  const moving = useRef(false)
  const slide = useSlide('comments', open, {
    read: () => { keep.current = hold(); at.current = scroller.current?.scrollTop ?? 0 },
    begin: () => {},
    frame: step,
    end: (next) => { step(next ? 1 : 0); moving.current = false; setOpen(next) }
  })
  useLayoutEffect(() => {
    // 刚打开、刚换内容时直接就位；读着的时候才滑过去
    if (!moving.current && performance.now() - since.current.at < 600) {
      if (want === open) return
      const back = hold()
      width(want ? 1 : 0)
      back()
      setOpen(want)
      window.dispatchEvent(new Event(SLID)) // 宽表格按新的留白重排
      return
    }
    moving.current = true
    slide(want)
  }, [want])
  return open && want
}
