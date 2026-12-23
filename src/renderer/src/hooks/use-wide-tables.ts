import { useLayoutEffect, type RefObject } from 'react'
import { isSliding, SLID } from '@/lib/slide'

const MAX = 176
/** 再小就看不清了：缩到这一步还放不下的，横滚 */
const SMALLEST = 0.7

/**
 * 预览：列很多的表格往两侧的留白里伸，少横滚；窗口窄、没有留白时还是正文宽。
 * 还放不下的整张缩小一点，和论文里的大表一样；屏幕外的表没排版，滚到时再量。
 * 只给列多的表设边距。用容器查询也能写，但会和放大冲突，长文排版也更慢。
 */
export function useWideTables(scroller: RefObject<HTMLElement | null>, content: string, on: boolean) {
  useLayoutEffect(() => {
    const box = scroller.current
    if (!on || !box) return
    let last = ''
    const shrink = (table: HTMLElement) => {
      const inner = table.firstElementChild as HTMLElement | null
      if (!inner) return
      inner.style.zoom = ''
      const ratio = table.clientWidth / table.scrollWidth
      if (ratio < 0.995 && ratio >= SMALLEST) inner.style.zoom = String(Math.floor(ratio * 100) / 100)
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
      const side = (n: number) => Math.round(Math.min(MAX, Math.max(0, n)))
      const start = column.getBoundingClientRect().left - box.getBoundingClientRect().left
      const left = side(start)
      const right = Number(column.style.getPropertyValue('--beside')) ? 0 : side(box.clientWidth - column.offsetWidth - start) // 右边摊着评论，不往那边伸
      const size = `${left}/${right}/${column.offsetWidth}`
      if (size === last) return
      last = size
      for (const table of box.querySelectorAll<HTMLElement>('.reading-column > .reading > .yi-table')) {
        if (table.firstElementChild?.classList.contains('yi-wide')) table.style.marginInline = left || right ? `${-left}px ${-right}px` : ''
      }
      // 先设完边距再量，免得一张一张来回排版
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
