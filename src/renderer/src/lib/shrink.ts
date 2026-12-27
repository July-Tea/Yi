/** 放不下的表格和公式：先整个缩小，缩到底还放不下的在自己的框里横滚，不撑宽正文。 */

/** 字号不小于正文的这么多倍：再小就看不清了，放不下的横滚 */
const SMALLEST = 0.62
/** 列多的表在样式里已经小了一号（index.css） */
const sizeOf = (table: Element) => (table.classList.contains('yi-dense') ? 0.76 : table.classList.contains('yi-wide') ? 0.86 : 0.95)
/** 公式里还有上下标，不能缩得像表格那么小 */
const FORMULA = 0.7

export function shrink(box: HTMLElement) {
  const inner = box.firstElementChild as HTMLElement | null
  if (!inner) return
  const table = box.classList.contains('yi-table')
  inner.style.zoom = ''
  const ratio = box.clientWidth / box.scrollWidth
  const zoom = ratio < 0.995 ? Math.max(Math.floor(ratio * 100) / 100, table ? SMALLEST / sizeOf(inner) : FORMULA) : 1
  if (zoom < 1) inner.style.zoom = String(zoom)
  if (table) box.toggleAttribute('data-scrolls', ratio < zoom - 0.011)
}
/** 笔记里的一块各处缩到多小、横滚到哪。点开、改完一格时表格会重新建一遍，照这个接上 */
interface Seen { zoom: string; scrolls: boolean; left: number }
const seen = new WeakMap<Element, Seen[]>()
const boxes = (dom: Element) => [...dom.querySelectorAll<HTMLElement>('.yi-table, .katex-display')]
const restore = (dom: Element) => boxes(dom).forEach((box, i) => {
  const was = seen.get(dom)?.[i]
  const inner = box.firstElementChild as HTMLElement | null
  if (!was || !inner) return
  if (inner.style.zoom !== was.zoom) inner.style.zoom = was.zoom
  box.toggleAttribute('data-scrolls', was.scrolls)
  if (box.scrollLeft !== was.left) box.scrollLeft = was.left
})
export function shrinkIn(dom: HTMLElement) {
  if (dom.querySelector('.yi-cell')) return // 正在改的先不动，不然边打字边忽大忽小
  const list = boxes(dom)
  const was = seen.get(dom)
  list.forEach(shrink)
  seen.set(dom, list.map((box, i) => ({ zoom: (box.firstElementChild as HTMLElement | null)?.style.zoom ?? '', scrolls: box.hasAttribute('data-scrolls'), left: was?.[i]?.left ?? 0 })))
  restore(dom)
}
/** 点开了一格 */
export const keepShrunk = (el: Element) => { const dom = el.closest('.yi-note-block'); if (dom) restore(dom) }
export const rememberScroll = (dom: HTMLElement) => dom.addEventListener('scroll', (e) => {
  const at = seen.get(dom)?.[boxes(dom).indexOf(e.target as HTMLElement)]
  if (at) at.left = (e.target as HTMLElement).scrollLeft
}, true)
