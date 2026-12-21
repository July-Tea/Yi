/**
 * 阅读区的滚动容器：触控板双指放大（像看图一样整体放大，不重新换行，放大后可左右平移），并记住阅读位置。
 * 手势过程中只做 transform，停手后才提交为 CSS zoom，长文档也跟手。
 */
import { useCallback, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState, type HTMLAttributes, type Ref } from 'react'
import { flushSync } from 'react-dom'
import { useReadingPosition } from '@/hooks/use-reading-position'
import { documentOwnsKeys } from '@/lib/keys'
import { SMART_ZOOM } from '@/lib/smart-zoom'
import { cn } from '@/lib/utils'

const MAX = 4
const SETTLE_MS = 140
const SMART = { max: 2.5, ms: 220 }
const PAD = 16

type Span = { l: number; r: number }
type TextAnchor = { range: Range; fraction: number; y: number }

/** 浏览器提交 CSS zoom 后会重新取整行高，长文里不能用整篇高度按比例推算行的位置。 */
function textAnchorAt(stage: HTMLElement, x: number, y: number): TextAnchor | undefined {
  const caret = document.caretRangeFromPoint(x, y)
  if (!caret || !(caret.startContainer instanceof Text) || !stage.contains(caret.startContainer)) return
  const text = caret.startContainer
  if (!text.length) return
  const offset = Math.min(caret.startOffset, text.length - 1)
  caret.setStart(text, offset)
  caret.setEnd(text, offset + 1)
  const rect = caret.getBoundingClientRect()
  if (rect.height && y >= rect.top && y <= rect.bottom) {
    return { range: caret, fraction: (y - rect.top) / rect.height, y }
  }
}

/** 某些元素在版面里横向占的范围（倍率为 1 时的坐标，从版面左缘算起）。 */
function spanOf(stage: HTMLElement, el: Element, zoom: number): Span | null {
  const origin = stage.getBoundingClientRect().left
  const box = el.getBoundingClientRect()
  return box.width ? { l: (box.left - origin) / zoom, r: (box.right - origin) / zoom } : null
}

/**
 * 放大后横向怎么摆：内容放得下就居中、不能左右滑；放不下才可滑，而且只在内容范围里滑，不滑进两侧空白。
 * shift 是版面左缘相对滚动内容的偏移，total 是可滚动的总宽。
 */
function arrange(span: Span, zoom: number, view: number) {
  const w = (span.r - span.l) * zoom
  return w <= view - 1
    ? { total: view, shift: view / 2 - ((span.l + span.r) / 2) * zoom }
    : { total: w + PAD * 2, shift: PAD - span.l * zoom }
}

function centeredScroll(span: Span, zoom: number, view: number, place: ReturnType<typeof arrange>) {
  const center = place.shift + (span.l + span.r) * zoom / 2 - view / 2
  return Math.min(Math.max(0, center), place.total - view)
}

/** 一个页面里的几栏共用一个倍率。⌘0 复位。 */
export function useZoom() {
  const [zoom, setZoom] = useState(1)
  const reset = useCallback(() => setZoom(1), [])
  useEffect(() => {
    if (zoom === 1) return
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key === '0' && documentOwnsKeys()) { e.preventDefault(); reset() }
    }
    window.addEventListener('keydown', onKey, true) // 抢在调字号之前
    return () => window.removeEventListener('keydown', onKey, true)
  }, [zoom, reset])
  return { zoom, setZoom, reset }
}
export type Zoom = ReturnType<typeof useZoom>

export function ZoomBadge({ zoom }: { zoom: Zoom }) {
  if (zoom.zoom === 1) return null
  return (
    <button
      type="button" onClick={zoom.reset} aria-label="恢复原大小"
      className="bg-background/90 text-muted-foreground hover:text-foreground absolute bottom-4 left-1/2 z-20 -translate-x-1/2 rounded-full border px-3 py-1.5 text-xs tabular-nums shadow-sm backdrop-blur select-none"
    >{Math.round(zoom.zoom * 100)}%</button>
  )
}

/** expandable：分栏里的一栏。放大时铺满整页（盖住另一栏），复原回到原位；父级格子不能有别的定位内容。 */
export function Zoomable({ zoom: { zoom, setZoom }, memory, ref, className, expandable, children, ...rest }: HTMLAttributes<HTMLDivElement> & { zoom: Zoom; memory?: string; ref?: Ref<HTMLDivElement>; expandable?: boolean }) {
  const scroller = useRef<HTMLDivElement>(null)
  const stage = useRef<HTMLDivElement>(null)
  useImperativeHandle(ref, () => scroller.current!, [])
  // width：版面排版宽度（放大期间保持不变，换行位置才不变）；view：可视区宽度
  const [width, setWidth] = useState(0)
  const [view, setView] = useState(0)
  const openingRef = useRef(false)
  const expanded = !!expandable && zoom !== 1
  const level = useRef(zoom)
  const applied = useRef(zoom)
  level.current = zoom
  const frame = useRef<HTMLDivElement>(null)
  // px：指尖下那一点在版面里的横坐标（倍率为 1）
  const gesture = useRef<{ scale: number; px: number; oy: number; cx: number; cy: number; x: number; timer?: number } | null>(null)
  const anchor = useRef<{ px: number; oy: number; cx: number; cy: number; x?: number; range?: Span | null; viewportWidth?: number; text?: TextAnchor } | null>(null)
  // 智能缩放指定的横向范围
  const focus = useRef<Span | null>(null)
  // 挂载时就可能带着倍率（切页签、切联动），宽度要在第一帧之前量好
  useLayoutEffect(() => { setWidth(scroller.current!.clientWidth); setView(scroller.current!.clientWidth) }, [])
  useReadingPosition(scroller, memory)

  useEffect(() => {
    const el = scroller.current!
    const ro = new ResizeObserver(() => {
      setView(el.clientWidth)
      if (level.current === 1 && !openingRef.current) setWidth(el.clientWidth)
    })
    ro.observe(el)
    let paint = 0
    const commit = () => {
      const g = gesture.current
      if (!g) return
      cancelAnimationFrame(paint)
      paint = 0
      gesture.current = null
      const content = stage.current!
      content.style.transform = content.style.willChange = ''
      let next = Math.round(level.current * g.scale * 100) / 100
      if (next < 1.04) next = 1
      if (next === level.current) return
      anchor.current = g
      focus.current = null
      setZoom(next)
    }
    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey) return // 普通滚动交给浏览器；双指捏合会以带 ctrlKey 的滚轮事件到达
      e.preventDefault()
      if (!e.deltaY || animating) return
      const content = stage.current!
      let g = gesture.current
      if (!g) {
        const rect = el.getBoundingClientRect()
        const cx = e.clientX - rect.left
        const cy = e.clientY - rect.top
        const px = (e.clientX - content.getBoundingClientRect().left) / level.current
        g = gesture.current = { scale: 1, px, oy: cy + el.scrollTop, cx, cy, x: e.clientX }
        content.style.transformOrigin = `${px}px ${g.oy / level.current}px`
        content.style.willChange = 'transform'
      }
      g.scale = Math.min(MAX / level.current, Math.max(1 / level.current, g.scale * Math.exp(-e.deltaY * 0.01)))
      // 滚轮事件可能比帧率密：样式每帧只写一次
      paint ||= requestAnimationFrame(() => { paint = 0; if (gesture.current) content.style.transform = `scale(${gesture.current.scale})` })
      window.clearTimeout(g.timer)
      g.timer = window.setTimeout(commit, SETTLE_MS)
    }
    // 双指轻点两下：把指针下的那一块放大到铺满，再来一次复原。只做整体缩放，不重新换行
    let animating = 0
    const onSmart = (e: Event) => {
      if (animating || gesture.current) return
      const { x, y } = (e as CustomEvent<{ x: number; y: number }>).detail
      const content = stage.current!
      const from = level.current
      const target = e.target as Element
      const block = from === 1 ? target.closest('img, table, pre, .katex-display, p, li, blockquote, h1, h2, h3, h4, .reading')
        ?? target.closest('[data-col]')?.querySelector('.reading') ?? content.querySelector('.reading-column > .reading') : null
      if (from === 1 && !block) return
      const immediate = matchMedia('(prefers-reduced-motion: reduce)').matches
      const box = el.getBoundingClientRect()
      const opening = !!expandable && from === 1
      const viewport = opening && el.offsetParent instanceof HTMLElement ? el.offsetParent : el
      const viewportBox = opening ? viewport.getBoundingClientRect() : box
      const cy = y - box.top
      const span = block ? spanOf(content, block, 1) : null
      const viewportWidth = viewport.clientWidth
      const fit = span ? (viewportWidth - PAD * 2) / (span.r - span.l) : 1
      let to = span ? Math.round(Math.min(SMART.max, Math.max(1, fit)) * 100) / 100 : 1
      if (to < 1.04) to = 1
      if (to === from) return
      const s = to / from
      const text = textAnchorAt(content, x, y)
      // 纵向让指尖下的内容留在原处
      const top = Math.min(Math.max(0, (el.scrollTop + cy) * s - cy), Math.max(0, el.scrollHeight * s - el.clientHeight))
      // 排版宽度在放大时固定，倍率提交前就能量好横向范围。
      const range = to === 1 ? null : spanOf(content, content.querySelector('.reading-column > .reading') ?? content, from)
      const scrollTop = el.scrollTop
      const commit = () => {
        animating = 0
        content.style.transform = content.style.transition = content.style.clipPath = content.style.marginLeft = ''
        if (opening) content.style.width = ''
        openingRef.current = false
        delete el.dataset.zoomOpening
        focus.current = to === 1 ? null : span
        anchor.current = { px: 0, oy: top, cx: 0, cy: 0, range, viewportWidth, text }
        flushSync(() => setZoom(to))
      }
      if (immediate) return commit()
      // 动画起点与终点：版面左缘在可视区里的位置
      const x1 = content.getBoundingClientRect().left - viewportBox.left
      let x2 = expandable ? el.parentElement!.getBoundingClientRect().left - box.left : 0
      if (span && range) {
        const place = arrange(range, to, viewportWidth)
        x2 = place.shift - centeredScroll(span, to, viewportWidth, place)
      }
      // 只把起止视口需要的区域交给合成器，避免放大时为整篇长文生成动画图层。
      const clipTop = Math.max(0, Math.min(scrollTop / from, top / to) - box.height / from)
      const clipBottom = Math.max((scrollTop + box.height) / from, (top + box.height) / to) + box.height / to
      const contentHeight = content.offsetHeight
      content.style.clipPath = 'inset(' + clipTop + 'px 0 ' + Math.max(0, contentHeight - clipBottom) + 'px 0)'
      if (opening) {
        openingRef.current = true
        content.style.width = el.clientWidth + 'px'
        content.style.marginLeft = box.left - viewportBox.left + 'px'
        el.dataset.zoomOpening = ''
      }
      content.style.transformOrigin = '0 0'
      content.style.transition = `transform ${SMART.ms}ms cubic-bezier(.2,.7,.2,1)`
      // stage 自带 CSS zoom，里面的长度会被再乘一次
      content.style.transform = `translate(${(x2 - x1) / from}px, ${(el.scrollTop - top) / from}px) scale(${s})`
      animating = window.setTimeout(commit, SMART.ms)
    }
    el.addEventListener(SMART_ZOOM, onSmart)
    el.addEventListener('wheel', onWheel, { passive: false })
    return () => {
      ro.disconnect()
      cancelAnimationFrame(paint)
      window.clearTimeout(gesture.current?.timer)
      window.clearTimeout(animating)
      el.removeEventListener(SMART_ZOOM, onSmart)
      el.removeEventListener('wheel', onWheel)
    }
  }, [setZoom, expandable])

  // 倍率变了：先按内容摆好横向，再让手指下（别的栏则是左上角）的那一点留在原处
  useLayoutEffect(() => {
    const el = scroller.current!
    const content = stage.current!
    const box = frame.current!
    const before = applied.current
    applied.current = zoom
    const a = anchor.current
    anchor.current = null
    if (openingRef.current) return // 展开动画途中，别动版面
    const span = focus.current
    box.style.width = box.style.overflowX = content.style.marginLeft = ''
    let shift = 0
    let centered = 0
    if (zoom !== 1) {
      // 只量固定排版容器，避免读屏外段落的几何信息，触发懒排版。
      const range = a?.range ?? spanOf(content, content.querySelector('.reading-column > .reading') ?? content, zoom)
      if (range) {
        const viewportWidth = a?.viewportWidth ?? el.clientWidth
        const place = arrange(range, zoom, viewportWidth)
        shift = place.shift
        if (span) centered = centeredScroll(span, zoom, viewportWidth, place)
        box.style.width = `${place.total}px`
        box.style.overflowX = 'clip'
        content.style.marginLeft = `${shift / zoom}px`
      }
    }
    if (before === zoom) return
    const ratio = zoom / before
    const { px, oy, cx, cy, x } = a ?? { px: el.scrollLeft / before, oy: el.scrollTop, cx: 0, cy: 0, x: undefined }
    // 捏合让这一栏铺开后，指尖相对可视区左缘的距离变了
    el.scrollLeft = span && zoom !== 1 ? centered : shift + px * zoom - (x === undefined ? cx : x - el.getBoundingClientRect().left)
    const text = a?.text
    const line = text && content.contains(text.range.startContainer) ? text.range.getBoundingClientRect() : null
    el.scrollTop = text && line?.height ? el.scrollTop + line.top + line.height * text.fraction - text.y
      : a?.viewportWidth !== undefined ? oy : oy * ratio - cy
  }, [zoom, view])

  // 复位（⌘0、点百分比、别的栏复位）后忘掉智能缩放的状态
  useEffect(() => { if (zoom === 1) focus.current = null }, [zoom])

  return (
    <div ref={scroller} className={cn('overflow-auto data-[zoom-opening]:absolute data-[zoom-opening]:inset-0 data-[zoom-opening]:z-10 data-[zoom-opening]:bg-background', className, expanded && 'bg-background absolute inset-0 z-10')} {...rest}>
      <div ref={frame} data-stage="" className="grid min-h-full grid-cols-[minmax(0,1fr)]">
        {/* 放大后宽度固定为原来的栏宽，换行位置不变 */}
        <div ref={stage} data-stage="" style={zoom === 1 ? undefined : { width, zoom }}>{children}</div>
      </div>
    </div>
  )
}
