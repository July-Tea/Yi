/**
 * 全局滚动条：滚动全由浏览器做，原生的条在 CSS 里关掉，这里给每个看得见的滚动区画一条。
 * 只画滑块，没有底槽；接鼠标的也只有滑块和标记，边缘留给拖宽度。
 * 条都在 body 上单独一层，不占版面，任何页面、弹窗、编辑器都不用单独接入；轨道上标什么见 lib/scroll-marks.ts。
 * 只有一个循环：滚动、内容或大小变了才转，停稳就停。
 */
import { useEffect } from 'react'
import { scrollToLocation } from '@/lib/location-scroll'
import { groupIn, hitsIn, onMarks, type Hit } from '@/lib/scroll-marks'

type Axis = 'y' | 'x'
const ZONE = 16
/** 旁边能拖宽度时往里让这么多：拖动的范围是分隔线两边各 5px */
const ASIDE = 4
const EDGES = '[role="separator"][aria-orientation="vertical"]'
const END = 3
const MIN_THUMB = 32
const MOST = 0.4
const LINGER = 800
const NEAR = 7
/** 会滚动的都长这样；新写法不在里面的加进来 */
const AREAS = '.overflow-auto, .overflow-y-auto, .overflow-x-auto, .cm-scroller, .yi-lines, .yi-table, .katex-display, .yi-note-tex, textarea, pre, [data-slot="scroll-area-viewport"], [data-radix-select-viewport]'
const WIDE = '.yi-table, .katex-display, .yi-note-tex'

/** 右边留白少、字或高亮会伸到边上的：滚得起来时让出一条道（样式在 index.css） */
const LANE = '[data-lane], textarea, pre, [data-slot="dropdown-menu-content"], [data-slot="context-menu-content"], [data-radix-select-viewport], [data-thread], [data-change], [data-layout-change]'

const clamp = (n: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, n))
const still = () => matchMedia('(prefers-reduced-motion: reduce)').matches
const make = (name: string, parent: Element, tag = 'div') => parent.appendChild(Object.assign(document.createElement(tag), { className: name }))

/** 系统设的是「始终显示」还是「滚动时」：原生的条占不占地方。 */
function takesRoom() {
  const probe = document.createElement('div')
  probe.style.cssText = 'position:fixed;top:-99px;width:60px;height:60px;overflow:scroll;scrollbar-width:auto;visibility:hidden'
  document.body.appendChild(probe)
  const room = probe.offsetWidth - probe.clientWidth
  probe.remove()
  return room > 0
}

interface Placed { mark: Hit; at: number; el: HTMLElement }

class Bar {
  zone: HTMLElement
  thumb: HTMLElement
  hitBox: HTMLElement
  hits: Placed[] = []
  length = 0
  pos = 0
  track = 0
  full = 0
  view = 0
  scroll = -1
  easing = false
  until = 0
  hot = false
  touch = false
  pointer = 0
  grab: { offset: number; from: number; moved: boolean } | null = null
  stop = () => {}
  checked = 0
  covered = false
  /** 量命中位置时内容有多高；-1 是要重量 */
  marked = -1
  markedAt = 0
  shape = ''

  constructor(readonly area: Area, readonly axis: Axis, ui: Ui) {
    this.zone = make('yi-scrollbar', ui.host)
    this.zone.dataset.axis = axis
    this.thumb = make('yi-scroll-thumb', this.zone, 'i')
    this.hitBox = make('yi-scroll-hits', this.zone)
    const z = this.zone
    const at = (e: PointerEvent) => { this.pointer = axis === 'y' ? e.clientY - this.start : e.clientX - this.start; this.touch = e.pointerType === 'touch' }
    z.addEventListener('pointerenter', (e) => { at(e); this.hot = true; ui.wake() })
    z.addEventListener('pointerleave', () => { this.hot = false; this.until = performance.now() + LINGER; ui.wake() })
    // 拦下不往外传：点滚动条不能被弹窗当成「点了外面」
    for (const name of ['pointerup', 'mousedown', 'mouseup', 'click', 'dblclick', 'contextmenu'] as const) z.addEventListener(name, (e) => { e.stopPropagation(); if (name === 'contextmenu') e.preventDefault() })
    z.addEventListener('pointerdown', (e) => {
      e.preventDefault()
      e.stopPropagation()
      if (e.button) return
      at(e)
      this.stop()
      this.nudge(new WheelEvent('wheel', { deltaY: 0 })) // 正在自动滚的看见有人动手就停
      z.setPointerCapture(e.pointerId)
      const inside = this.pointer - this.pos
      if (inside >= 0 && inside <= this.length) this.grab = { offset: inside, from: this.pointer, moved: false }
      else this.pick()
      ui.wake()
    })
    z.addEventListener('pointermove', (e) => {
      at(e)
      const g = this.grab
      if (g && (g.moved ||= Math.abs(this.pointer - g.from) > 2)) this.to(((this.pointer - g.offset - END) / Math.max(1, this.track - this.length)) * (this.full - this.view))
      ui.wake()
    })
    z.addEventListener('lostpointercapture', () => {
      const g = this.grab
      this.grab = null
      if (g && !g.moved) this.pick()
      this.until = performance.now() + LINGER
      ui.wake()
    })
    // 滑块不在滚动区里面，滚轮要替它转过去
    z.addEventListener('wheel', (e) => {
      const el = area.el
      if (!this.nudge(e)) return e.preventDefault()
      if (e.ctrlKey) return
      e.preventDefault()
      const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? this.view : 1
      for (let box: Element | null = el; box; box = box.parentElement) {
        const { scrollTop, scrollLeft } = box
        if (box === el || /auto|scroll/.test(getComputedStyle(box).overflowY)) box.scrollBy({ left: e.deltaX * unit, top: e.deltaY * unit, behavior: 'instant' })
        if (box.scrollTop !== scrollTop || box.scrollLeft !== scrollLeft || (box === el && getComputedStyle(el).overscrollBehaviorY === 'contain')) break
      }
    }, { passive: false })
  }

  /** 滑道在窗口里从哪开始 */
  start = 0

  /** 把滚轮照样发给滚动区，捏合放大之类它自己会处理；返回还要不要滚 */
  private nudge(e: WheelEvent) {
    return this.area.el.dispatchEvent(new WheelEvent('wheel', { bubbles: true, cancelable: true, deltaX: e.deltaX, deltaY: e.deltaY, deltaMode: e.deltaMode, ctrlKey: e.ctrlKey, metaKey: e.metaKey, clientX: e.clientX, clientY: e.clientY }))
  }
  private to(n: number) {
    if (this.axis === 'y') this.area.el.scrollTop = n
    else this.area.el.scrollLeft = n
  }
  near(): Placed | null {
    if (this.touch) return null
    return this.hits.reduce<Placed | null>((best, m) => { const d = Math.abs(m.at - this.pointer); return d <= NEAR && (!best || d < Math.abs(best.at - this.pointer)) ? m : best }, null)
  }
  private pick() {
    const it = this.near()
    if (!it) return false
    const el = this.area.el
    this.stop = scrollToLocation(el, () => ({ top: el.scrollTop + it.mark.top() - el.getBoundingClientRect().top - el.clientHeight * 0.35 }), () => {}, false, 420)
    it.mark.pick()
    return true
  }

  private y(mark: { top(): number }, box: DOMRect) {
    return END + (clamp(mark.top() - box.top + this.area.el.scrollTop, 0, this.full) / this.full) * this.track
  }
  readHits(now: number) {
    this.marked = this.full
    this.markedAt = now
    const box = this.area.el.getBoundingClientRect()
    const placed = hitsIn(this.area.el).map((mark) => ({ mark, at: this.y(mark, box) })).sort((a, b) => a.at - b.at)
    // 挤在一起的只画一个，正停着的那一处总要画
    const kept: typeof placed = []
    for (const p of placed) {
      const last = kept.at(-1)
      if (!last || p.at - last.at >= 3) kept.push(p)
      else if (p.mark.now) kept[kept.length - 1] = p
    }
    this.hitBox.replaceChildren()
    this.hits = kept.map((p) => {
      const el = make('', this.hitBox, 'i')
      el.style.top = `${p.at}px`
      if (p.mark.now) el.dataset.now = ''
      return { ...p, el }
    })
  }
  remove() { this.stop(); this.zone.remove() }
}

interface Area {
  el: HTMLElement
  bars: Partial<Record<Axis, Bar>>
  /** 会把它裁掉的外层 */
  clips: Element[]
  z: number
}

/** 所有条共用的那一层，和拖动时的分组气泡 */
class Ui {
  host = make('yi-scrollbars', document.body)
  bubble = make('yi-scroll-bubble', this.host)
  constructor(readonly wake: () => void) { this.host.setAttribute('aria-hidden', 'true') }
}

function start() {
  const areas = new Map<Element, Area>()
  const edges = new Set<Element>()
  let always = takesRoom()
  let frame = 0
  let last = 0
  let idle = 0
  let later = 0
  const wake = () => { idle = 0; frame ||= requestAnimationFrame(tick) }
  const ui = new Ui(wake)

  const enter = (el: HTMLElement) => {
    if (areas.has(el)) return
    const clips: Element[] = []
    let z = 39
    for (let up: Element | null = el; up && up !== document.body; up = up.parentElement) {
      const style = getComputedStyle(up)
      if (up !== el && style.overflow !== 'visible') clips.push(up)
      if (style.position !== 'static') z = Math.max(z, Number(style.zIndex) || 0)
    }
    areas.set(el, { el, bars: {}, clips, z: z + 1 })
    sizes.observe(el)
    for (const child of [...el.children].slice(0, 4)) sizes.observe(child)
    wake()
  }
  const leave = (el: Element) => {
    const area = areas.get(el)
    if (!area) return
    for (const bar of Object.values(area.bars)) bar.remove()
    areas.delete(el)
    sizes.unobserve(el)
    for (const child of [...el.children].slice(0, 4)) sizes.unobserve(child)
  }
  const sizes = new ResizeObserver(wake)
  const seen = new IntersectionObserver((list) => {
    for (const { target, isIntersecting } of list) {
      if (isIntersecting) enter(target as HTMLElement)
      else { leave(target); if (!target.isConnected) seen.unobserve(target) }
    }
  })
  const find = (node: Element) => { if (node.matches(AREAS)) seen.observe(node); node.querySelectorAll(AREAS).forEach((el) => seen.observe(el)); if (node.matches(EDGES)) edges.add(node); node.querySelectorAll(EDGES).forEach((el) => edges.add(el)) }

  /** 只读版面，不写 */
  const measure = (area: Area) => {
    const { el } = area
    if (!el.isConnected || el.hasAttribute('data-no-scrollbar') || el.closest('[inert]') || !el.checkVisibility({ visibilityProperty: true })) return null
    const extra = { y: el.scrollHeight - el.clientHeight, x: el.scrollWidth - el.clientWidth }
    if (extra.y <= 1 && extra.x <= 1) return null
    const style = getComputedStyle(el)
    const y = extra.y > 1 && /auto|scroll/.test(style.overflowY)
    const x = extra.x > 1 && /auto|scroll/.test(style.overflowX)
    if (!y && !x) return null
    const box = el.getBoundingClientRect()
    const k = box.width / (el.offsetWidth || 1) // 放大过的里面，边框也跟着放大
    const inner = { left: box.left + el.clientLeft * k, top: box.top + el.clientTop * k, right: box.left + (el.clientLeft + el.clientWidth) * k, bottom: box.top + (el.clientTop + el.clientHeight) * k }
    const clip = { left: 0, top: 0, right: innerWidth, bottom: innerHeight }
    for (const up of area.clips) {
      const c = up.getBoundingClientRect()
      clip.left = Math.max(clip.left, c.left)
      clip.top = Math.max(clip.top, c.top)
      clip.right = Math.min(clip.right, c.right)
      clip.bottom = Math.min(clip.bottom, c.bottom)
    }
    return { y, x, inner, clip, style, top: el.scrollTop, left: el.scrollLeft, sh: el.scrollHeight, sw: el.scrollWidth, ch: el.clientHeight, cw: el.clientWidth }
  }

  const tick = (now: number) => {
    frame = 0
    const dt = Math.min(0.05, (now - last) / 1000)
    last = now
    let moving = false
    let next = Infinity
    for (const el of edges) if (!el.isConnected) edges.delete(el)
    const lines = [...edges].map((el) => el.getBoundingClientRect()).filter((r) => r.height > 100)
    const list = [...areas.values()].map((area) => ({ area, m: measure(area) }))
    for (const { area, m } of list) {
      const { el } = area
      // 右边留白不够的，滚得起来时让出一条道，条不压着字
      const lane = !!m?.y && (el.hasAttribute('data-lane-on') || parseFloat(m.style.paddingRight) < ZONE) && el.matches(LANE)
      if (lane !== el.hasAttribute('data-lane-on')) { el.toggleAttribute('data-lane-on', lane); moving = true }
      for (const axis of ['y', 'x'] as const) {
        const old = area.bars[axis]
        if (!m?.[axis]) { if (old) { old.remove(); delete area.bars[axis] } continue }
        const bar = (area.bars[axis] ??= new Bar(area, axis, ui))
        const { inner, clip } = m
        const isY = axis === 'y'
        const wide = !isY && el.matches(WIDE)
        const depth = isY ? ZONE : 14
        let left: number, top: number, long: number
        let pinned = false
        let beside = false
        let cut = ''
        let gone: boolean
        if (isY) {
          const right = Math.min(inner.right, innerWidth)
          beside = lines.some((r) => Math.abs((r.left + r.right) / 2 - right) < 8 && r.top < inner.bottom && r.bottom > inner.top)
          left = right - depth - (beside ? ASIDE : 0)
          top = inner.top
          long = inner.bottom - inner.top
          gone = inner.right > clip.right + 2 || clip.bottom - top < 24 || inner.bottom - clip.top < 24
          if (top < clip.top - 1 || inner.bottom > clip.bottom + 1) cut = `inset(${Math.max(0, clip.top - top)}px 0 ${Math.max(0, inner.bottom - clip.bottom)}px -40px)`
        } else {
          left = Math.max(inner.left, clip.left)
          long = Math.min(inner.right, clip.right) - left - (m.y ? ZONE : 0)
          pinned = inner.bottom > clip.bottom + 1
          // 宽表、公式下面有空当，条就放在那里，不压最后一行
          top = pinned ? clip.bottom - depth : wide && inner.bottom + 10 <= clip.bottom ? inner.bottom - 3 : inner.bottom - depth
          gone = long < 48 || top < Math.max(inner.top, clip.top) + 12
        }
        bar.start = isY ? top : left
        bar.view = isY ? m.ch : m.cw
        bar.track = Math.max(1, long - END * 2)
        const full = isY ? m.sh : m.sw
        const scroll = isY ? m.top : m.left
        const want = Math.min(bar.track, clamp((bar.track * bar.view) / full, MIN_THUMB, Math.max(MIN_THUMB, bar.track * MOST)))
        // 只有内容变多变少才缓着变；刚出来、窗口大小变了直接到位
        const jump = !bar.length || still() || full === bar.full
        bar.full = full
        if (Math.abs(want - bar.length) < 0.5 || (jump && !bar.easing)) { bar.length = want; bar.easing = false }
        else { bar.easing = true; bar.length += (want - bar.length) * (1 - Math.exp(-14 * dt)); moving = true }
        bar.pos = END + (bar.track - bar.length) * clamp(scroll / Math.max(1, full - bar.view), 0, 1)
        const rolling = bar.scroll >= 0 && Math.abs(bar.scroll - scroll) > 0.5
        if (rolling) { bar.until = now + LINGER; moving = true }
        bar.scroll = scroll

        // 被别的东西盖住就不画。隔一会儿看一次；滚着的时候不看，查一次要重排刚进来的段落
        if (!rolling && now - bar.checked > 150) {
          bar.checked = now
          const mid = bar.pos + bar.length / 2
          const [px, py] = isY ? [left + depth - 5, top + mid] : [left + mid, Math.min(top + 7, inner.bottom - 2)]
          const over = document.elementsFromPoint(px, py).find((e) => !ui.host.contains(e))
          bar.covered = !!over && !el.contains(over) && !over.contains(el) && !over.closest('[data-menu-backdrop], [data-separator]')
        } else next = Math.min(next, Math.max(now, bar.checked) + 160)

        const dragging = !!bar.grab?.moved
        const on = always || bar.hot || !!bar.grab || now < bar.until
        if (!always && !bar.hot && !bar.grab && now < bar.until) next = Math.min(next, bar.until)
        const { zone, thumb } = bar
        const hide = gone || (bar.covered && !bar.grab)
        const shape = [hide, left, top, long, cut, pinned, beside, on, bar.hot, dragging, area.z, bar.pos, bar.length].join()
        if (shape !== bar.shape) {
          bar.shape = shape
          moving = true
          zone.hidden = hide
          Object.assign(zone.style, { zIndex: area.z, [isY ? 'height' : 'width']: `${long}px`, transform: `translate(${isY ? left + depth : left}px, ${top}px)`, clipPath: cut })
          Object.assign(thumb.style, { [isY ? 'height' : 'width']: `${bar.length}px`, transform: isY ? `translateY(${bar.pos}px)` : `translateX(${bar.pos}px)` })
          zone.toggleAttribute('data-on', on)
          zone.toggleAttribute('data-rest', !always)
          zone.toggleAttribute('data-hot', bar.hot)
          zone.toggleAttribute('data-drag', !!bar.grab)
          zone.toggleAttribute('data-pinned', pinned)
          zone.toggleAttribute('data-beside', beside)
        }
        if (!isY || hide) continue
        marks(bar, now)
        if (bar.marked !== bar.full) next = Math.min(next, bar.markedAt + 200)
        if (dragging) {
          const word = groupIn(el)
          if (word) {
            if (ui.bubble.textContent !== word) ui.bubble.textContent = word
            ui.bubble.style.transform = `translate(${left - 10}px, ${top + bar.pos + bar.length / 2}px) translate(-100%, -50%)`
          }
          ui.bubble.toggleAttribute('data-on', !!word)
          bubbling = bar
        } else if (bubbling === bar) { bubbling = null; ui.bubble.removeAttribute('data-on') }
      }
    }
    if (bubbling && !bubbling.zone.isConnected) { bubbling = null; ui.bubble.removeAttribute('data-on') }
    if (moving) idle = 0
    // 版面可能还在挪（弹窗出场、侧栏滑动）：多看几帧，停稳了再停
    if (++idle < 12) frame ||= requestAnimationFrame(tick)
    else { window.clearTimeout(later); if (next < Infinity) later = window.setTimeout(wake, Math.max(16, next - now)) }
  }
  let bubbling: Bar | null = null

  const marks = (bar: Bar, now: number) => {
    if (bar.marked !== bar.full && (bar.marked < 0 || now - bar.markedAt > 180)) bar.readHits(now)
    const near = bar.hot && !bar.grab?.moved ? bar.near() : null
    for (const h of bar.hits) h.el.toggleAttribute('data-near', h === near)
  }

  const changes = new MutationObserver((list) => {
    let any = false
    for (const { target, addedNodes } of list) {
      if (ui.host.contains(target)) continue
      any = true
      addedNodes.forEach((n) => { if (n instanceof Element && n !== ui.host) find(n) })
    }
    if (any) wake()
  })
  const settled = (e: Event) => { if (!ui.host.contains(e.target as Node)) wake() }
  const probe = () => { always = takesRoom(); wake() }
  // 宽表的条不在手边：指针到了表上就露一下，不用先滚
  const over = (e: PointerEvent) => {
    const el = e.target instanceof Element ? e.target.closest(WIDE) : null
    const bar = el && areas.get(el)?.bars.x
    if (bar) { bar.until = performance.now() + LINGER; wake() }
  }
  const unmark = onMarks(() => { for (const { bars } of areas.values()) if (bars.y) bars.y.marked = -1; wake() })

  changes.observe(document.body, { childList: true, subtree: true, characterData: true })
  find(document.body)
  document.addEventListener('scroll', wake, true)
  document.addEventListener('pointermove', over, { passive: true })
  document.addEventListener('transitionend', settled, true)
  document.addEventListener('animationend', settled, true)
  window.addEventListener('resize', probe)
  window.addEventListener('focus', probe)
  return () => {
    cancelAnimationFrame(frame)
    window.clearTimeout(later)
    changes.disconnect()
    seen.disconnect()
    sizes.disconnect()
    unmark()
    document.removeEventListener('scroll', wake, true)
    document.removeEventListener('pointermove', over)
    document.removeEventListener('transitionend', settled, true)
    document.removeEventListener('animationend', settled, true)
    window.removeEventListener('resize', probe)
    window.removeEventListener('focus', probe)
    ui.host.remove()
  }
}

export function Scrollbars() {
  useEffect(start, [])
  return null
}
