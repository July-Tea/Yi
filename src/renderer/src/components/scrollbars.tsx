/**
 * 全局悬浮滚动条：系统原生滚动条已在 CSS 里关掉，这里给指针所在（或正在滚动）的可滚动区域画一条。
 * 不占版面，任何页面、弹窗、编辑器都不用单独接入。
 */
import { useEffect } from 'react'

const SIZE = 6
const GAP = 2
const MIN_THUMB = 32
type Axis = 'y' | 'x'

const canScroll = (el: Element, axis: Axis) => {
  const extra = axis === 'y' ? el.scrollHeight - el.clientHeight : el.scrollWidth - el.clientWidth
  // data-no-scrollbar：只靠滚轮或触控板滚的小浮层，不画滚动条
  return extra > 1 && !el.hasAttribute('data-no-scrollbar') && /auto|scroll/.test(getComputedStyle(el)[axis === 'y' ? 'overflowY' : 'overflowX'])
}

const closest = (from: EventTarget | null, axis: Axis) => {
  for (let el = from instanceof Element ? from : null; el; el = el.parentElement) if (canScroll(el, axis)) return el
  return null
}

export function Scrollbars() {
  useEffect(() => {
    const make = (axis: Axis) => {
      const thumb = document.createElement('div')
      thumb.className = 'yi-scrollbar'
      thumb.dataset.axis = axis
      document.body.appendChild(thumb)
      let target: Element | null = null
      let grab: { at: number; scroll: number; ratio: number } | null = null

      const place = () => {
        if (!target?.isConnected || !canScroll(target, axis) || target.closest('[inert]')) /* inert：被别的页面盖着 */ return void (thumb.style.display = 'none')
        const box = target.getBoundingClientRect()
        const y = axis === 'y'
        const view = y ? target.clientHeight : target.clientWidth
        const full = y ? target.scrollHeight : target.scrollWidth
        const track = (y ? box.height : box.width) - GAP * 2
        const length = Math.max(MIN_THUMB, (track * view) / full)
        const offset = GAP + ((track - length) * (y ? target.scrollTop : target.scrollLeft)) / (full - view)
        Object.assign(thumb.style, {
          display: 'block',
          width: `${y ? SIZE : length}px`,
          height: `${y ? length : SIZE}px`,
          left: `${y ? box.right - SIZE - GAP : box.left + offset}px`,
          top: `${y ? box.top + offset : box.bottom - SIZE - GAP}px`
        })
      }
      const show = (next: Element | null) => { if (!grab) { target = next; place() } }

      // 原生监听并阻止冒泡：拖滚动条不能被弹窗当成「点了外面」
      thumb.addEventListener('pointerdown', (e) => {
        e.preventDefault()
        e.stopPropagation()
        if (!target) return
        const y = axis === 'y'
        const view = y ? target.clientHeight : target.clientWidth
        const full = y ? target.scrollHeight : target.scrollWidth
        const travel = (y ? target.getBoundingClientRect().height : target.getBoundingClientRect().width) - GAP * 2 - (y ? thumb.offsetHeight : thumb.offsetWidth)
        grab = { at: y ? e.clientY : e.clientX, scroll: y ? target.scrollTop : target.scrollLeft, ratio: (full - view) / Math.max(1, travel) }
        thumb.setPointerCapture(e.pointerId)
        thumb.dataset.active = ''
      })
      thumb.addEventListener('pointermove', (e) => {
        if (!grab || !target) return
        const next = grab.scroll + ((axis === 'y' ? e.clientY : e.clientX) - grab.at) * grab.ratio
        if (axis === 'y') target.scrollTop = next
        else target.scrollLeft = next
      })
      thumb.addEventListener('lostpointercapture', () => { grab = null; delete thumb.dataset.active })
      return { thumb, show, place, current: () => target }
    }

    const bars = (['y', 'x'] as const).map((axis) => ({ axis, ...make(axis) }))
    const over = (e: Event) => { if (!bars.some((b) => b.thumb === e.target)) bars.forEach((b) => b.show(closest(e.target, b.axis))) }
    const scrolled = (e: Event) => bars.forEach((b) => { if (e.target instanceof Element && canScroll(e.target, b.axis)) b.show(e.target); else b.place() })
    const refresh = () => bars.forEach((b) => b.place())
    const leave = () => bars.forEach((b) => b.show(null))
    // 内容增减、页面切换时跟着重新摆放
    let frame = 0
    const observer = new MutationObserver((list) => {
      if (frame || list.every((m) => bars.some((b) => b.thumb === m.target))) return
      frame = requestAnimationFrame(() => { frame = 0; refresh() })
    })
    observer.observe(document.body, { childList: true, subtree: true, characterData: true })
    document.addEventListener('pointerover', over)
    document.addEventListener('scroll', scrolled, true)
    document.documentElement.addEventListener('pointerleave', leave)
    window.addEventListener('resize', refresh)
    return () => {
      cancelAnimationFrame(frame)
      observer.disconnect()
      document.removeEventListener('pointerover', over)
      document.removeEventListener('scroll', scrolled, true)
      document.documentElement.removeEventListener('pointerleave', leave)
      window.removeEventListener('resize', refresh)
      bars.forEach((b) => b.thumb.remove())
    }
  }, [])
  return null
}
