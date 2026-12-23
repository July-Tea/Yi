import { useLayoutEffect, type RefObject } from 'react'
import { isSliding, SLID } from '@/lib/slide'

/** 字号不小于正文的这么多倍：再小就看不清了，放不下的横滚 */
const SMALLEST = 0.62
/** 列多的表在样式里已经小了一号（index.css） */
const sizeOf = (table: Element) => (table.classList.contains('yi-dense') ? 0.76 : table.classList.contains('yi-wide') ? 0.86 : 0.95)

/**
 * 预览：表格和正文一样宽，不往两侧伸。放不下的整张缩小一点，和论文里的大表一样；
 * 缩到底还放不下的在自己的框里横滚，两边淡出表示还有。屏幕外的表没排版，滚到时再量。
 */
export function useWideTables(scroller: RefObject<HTMLElement | null>, content: string, on: boolean) {
  useLayoutEffect(() => {
    const box = scroller.current
    if (!on || !box) return
    let last = 0
    const shrink = (table: HTMLElement) => {
      const inner = table.firstElementChild as HTMLElement | null
      if (!inner) return
      inner.style.zoom = ''
      const ratio = table.clientWidth / table.scrollWidth
      const zoom = ratio < 0.995 ? Math.max(Math.floor(ratio * 100) / 100, SMALLEST / sizeOf(inner)) : 1
      if (zoom < 1) inner.style.zoom = String(zoom)
      table.toggleAttribute('data-scrolls', ratio < zoom - 0.011)
    }
    const shown = (e: Event) => {
      const table = e.target as HTMLElement
      if ((e as ContentVisibilityAutoStateChangeEvent).skipped || isSliding()) return
      if (table.classList.contains('yi-table')) shrink(table)
      else if (table.classList.contains('yi-columns')) table.querySelectorAll<HTMLElement>('.yi-table').forEach(shrink)
    }
    const fit = () => {
      const column = box.querySelector<HTMLElement>('.reading-column')
      if (!column || isSliding()) return
      if (column.offsetWidth === last) return
      last = column.offsetWidth
      for (const table of box.querySelectorAll<HTMLElement>('.reading-column > .reading > .yi-table, .yi-column > .yi-table')) {
        if (table.checkVisibility({ contentVisibilityAuto: true })) shrink(table)
      }
    }
    fit()
    let timer = 0
    const soon = () => { window.clearTimeout(timer); timer = window.setTimeout(fit, 120) }
    const observer = new ResizeObserver(soon)
    observer.observe(box)
    box.addEventListener('contentvisibilityautostatechange', shown, true)
    window.addEventListener(SLID, soon)
    return () => { observer.disconnect(); box.removeEventListener('contentvisibilityautostatechange', shown, true); window.removeEventListener(SLID, soon); window.clearTimeout(timer) }
  }, [scroller, content, on])
}
