import { isSliding, SLID } from '@/lib/slide'
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Document, Page, pdfjs } from 'react-pdf'
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url'
import { pdfOptions } from '@/lib/pdf-options'
import 'react-pdf/dist/Page/TextLayer.css'
import { Minus, Plus, ScanLine } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { useReadingPosition } from '@/hooks/use-reading-position'
import { SMART_ZOOM } from '@/lib/smart-zoom'
import type { PDFDocumentProxy } from 'pdfjs-dist'
import type { PdfDestination } from '@shared/pdf-location'
import { useLocationClick } from '@/hooks/use-location-click'
import { scrollToLocation } from '@/lib/location-scroll'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'

pdfjs.GlobalWorkerOptions.workerSrc = workerUrl
// 线程只起一次，几篇 PDF 共用；这个文件空闲时就预先加载，点开原文页不必再等它
const viewerOptions = { ...pdfOptions, worker: new pdfjs.PDFWorker() }

const MIN = 0.3
const MAX = 5
const SETTLE_MS = 140 // 手停下多久后，按最终倍率重绘一次

/** 适合宽度时的页宽：两边各留 24 */
const pageWidth = (box: number) => Math.max(1, box - 48)

/** 一页 PDF 里，横坐标 x 所在那一栏文字的左右边界（跨栏的标题行不参与）。 */
function textColumn(page: Element | null, x: number): { l: number; r: number } | null {
  if (!page) return null
  const width = page.getBoundingClientRect().width
  const runs = [...page.querySelectorAll('.textLayer span')].map((s) => s.getBoundingClientRect()).filter((r) => r.width && r.width < width * 0.6).sort((a, b) => a.left - b.left)
  const columns: { l: number; r: number }[] = []
  for (const r of runs) {
    const last = columns[columns.length - 1]
    if (last && r.left <= last.r + 4) last.r = Math.max(last.r, r.right)
    else columns.push({ l: r.left, r: r.right })
  }
  // 页边的页码、竖排水印之类太窄，不当作一栏
  const real = columns.filter((c) => c.r - c.l > width * 0.2)
  return real.find((c) => x >= c.l && x <= c.r) ?? (real.length ? { l: real[0].l, r: real[real.length - 1].r } : null)
}

/** 懒渲染的一页：进入视口附近才绘制，其余用同尺寸占位，长文档也不卡。 */
const LazyPage = memo(function LazyPage({ n, width, ratio, onVisible }: { n: number; width: number; ratio: number; onVisible(n: number): void }) {
  const box = useRef<HTMLDivElement>(null)
  const [near, setNear] = useState(n <= 2)
  const [renderFailed, setRenderFailed] = useState(false)
  const unavailable = <p className="p-4 text-sm text-neutral-700">第 {n} 页无法显示。</p>
  useEffect(() => {
    const el = box.current
    if (!el) return
    const near$ = new IntersectionObserver(([e]) => setNear(e.isIntersecting), { rootMargin: '1200px 0px' })
    const focus$ = new IntersectionObserver(([e]) => e.isIntersecting && onVisible(n), { rootMargin: '-45% 0px -45% 0px' })
    near$.observe(el)
    focus$.observe(el)
    return () => { near$.disconnect(); focus$.disconnect() }
  }, [n, onVisible])
  return (
    <div ref={box} data-page={n} className="bg-white shadow-sm ring-1 ring-black/5 dark:ring-white/10" style={{ width, height: Math.round(width * ratio) }}>
      {near && <Page pageNumber={n} width={width} renderAnnotationLayer={false} loading={<Skeleton className="size-full rounded-none" />} error={unavailable} onRenderError={() => setRenderFailed(true)} onRenderSuccess={() => setRenderFailed(false)} />}
      {near && renderFailed && <div className="absolute inset-x-0 top-0 bg-white" role="status">{unavailable}</div>}
    </div>
  )
})

/** PDF 阅览：灰底、居中的白纸页、可选中文字；底部浮动小条显示页码与缩放。 */
export function PdfViewer({ docId, onPdf, onLocation, destination }: {
  docId: string
  onPdf?(pdf: PDFDocumentProxy): void
  onLocation?(page: number, x: number, y: number, screenY: number): void
  destination?: (PdfDestination & { screenY: number; follow?: boolean; mark?: boolean }) | null
}) {
  const scroller = useRef<HTMLDivElement>(null)
  const [data, setData] = useState<Uint8Array | null>(null)
  const [error, setError] = useState(false)
  const [pages, setPages] = useState(0)
  const [ratio, setRatio] = useState(1.414)
  const [ratios, setRatios] = useState<Record<number, number>>({})
  const [geometryReady, setGeometryReady] = useState(false)
  const geometry = useRef(0)
  useEffect(() => () => { geometry.current++ }, [docId])
  const click = useLocationClick()
  const [flash, setFlash] = useState<PdfDestination | null>(null)
  const appliedDestination = useRef<typeof destination>(null)
  const [box, setBox] = useState(0)
  const [zoom, setZoom] = useState(1)
  const stage = useRef<HTMLDivElement>(null)
  const label = useRef<HTMLButtonElement>(null)
  // 捏合手势：过程中只对整块内容做 transform（GPU 合成，不重绘页面），停手后再提交真实倍率
  const gesture = useRef<{ scale: number; ox: number; oy: number; cx: number; cy: number; timer?: number } | null>(null)
  const anchor = useRef<{ ox: number; oy: number; cx: number; cy: number; ratio: number } | null>(null)
  const zoomRef = useRef(1)
  zoomRef.current = zoom
  const [current, setCurrent] = useState(1)
  const haltRestore = useReadingPosition(scroller, `${docId}/pdf`)

  useEffect(() => {
    let alive = true
    setData(null); setError(false); setPages(0); setCurrent(1); setRatios({}); setGeometryReady(false)
    window.yi.library.readPdf(docId).then((b) => alive && setData(b)).catch(() => alive && setError(true))
    return () => { alive = false }
  }, [docId])
  // pdf.js 会接管并清空传入的缓冲区，所以每次给它一份拷贝
  const file = useMemo(() => (data ? { data: data.slice() } : null), [data])

  // 宽度变化时页面跟着缩放、变矮变高：记住视口顶上是哪一页的什么位置，每次都对回去
  const held = useRef<{ page: HTMLElement; y: number; x: number; top: number; left: number } | null>(null)
  const hold = useCallback(() => {
    const el = scroller.current
    if (!el) return
    const view = el.getBoundingClientRect()
    const middle = (r: DOMRect) => (view.left + el.clientWidth / 2 - r.left) / r.width
    // 上次对好之后没再滚动过：沿用同一处，来回开合也不会一点点跑偏
    const h = held.current
    if (h?.page.isConnected && Math.abs(el.scrollTop - h.top) < 1) {
      // 滑动时阅览区变宽，浏览器会把横向位置夹回来几像素，不算滚动
      if (!isSliding() && Math.abs(el.scrollLeft - h.left) >= 1) { h.x = middle(h.page.getBoundingClientRect()); h.left = el.scrollLeft }
      return
    }
    held.current = null
    for (const page of el.querySelectorAll<HTMLElement>('[data-page]')) {
      const r = page.getBoundingClientRect()
      if (r.bottom <= view.top + 1) continue
      held.current = { page, y: (view.top - r.top) / r.height, x: middle(r), top: el.scrollTop, left: el.scrollLeft }
      return
    }
  }, [])
  const putBack = useCallback(() => {
    const el = scroller.current
    const h = held.current
    if (!el || !h?.page.isConnected) return
    const view = el.getBoundingClientRect()
    const r = h.page.getBoundingClientRect()
    if (h.top >= 1) el.scrollTop += r.top + h.y * r.height - view.top // 本来就在最开头的，留在最开头
    el.scrollLeft += r.left + h.x * r.width - view.left - el.clientWidth / 2
    h.top = el.scrollTop
    h.left = el.scrollLeft
  }, [])

  const shown = useRef(0) // 页面眼下是按多宽的阅览区渲染的
  useEffect(() => {
    const el = scroller.current
    if (!el) return
    const settle = () => {
      if (el.clientWidth !== shown.current) { hold(); setBox(el.clientWidth) } // 渲染好后在下面的 layout effect 里收尾
      else if (stage.current?.style.zoom) { hold(); stage.current.style.zoom = ''; putBack() }
    }
    // 侧栏滑动时先按比例缩放现有画面，停稳后才重新渲染
    const ro = new ResizeObserver(() => {
      if (!isSliding() || !shown.current || !stage.current) return settle()
      hold()
      stage.current.style.zoom = String(pageWidth(el.clientWidth) / pageWidth(shown.current))
      putBack()
    })
    ro.observe(el)
    window.addEventListener(SLID, settle)
    return () => { ro.disconnect(); window.removeEventListener(SLID, settle) }
  }, [hold, putBack])
  useLayoutEffect(() => {
    shown.current = box
    if (stage.current) stage.current.style.zoom = ''
    putBack()
  }, [box, putBack])
  // 倍率或页面尺寸变了，同样的滚动位置已不是同一处
  useLayoutEffect(() => { held.current = null }, [zoom, ratio, ratios, docId])

  const commit = useCallback(() => {
    const g = gesture.current
    const el = scroller.current
    if (!g || !el) return
    gesture.current = null
    const next = Math.min(MAX, Math.max(MIN, Math.round(zoomRef.current * g.scale * 100) / 100))
    anchor.current = { ox: g.ox, oy: g.oy, cx: g.cx, cy: g.cy, ratio: next / zoomRef.current }
    setZoom(next)
  }, [])

  useEffect(() => {
    const el = scroller.current
    if (!el) return
    const onWheel = (e: WheelEvent) => {
      const content = stage.current
      if (!e.ctrlKey || !content) return // 普通滚动交给浏览器；触控板双指捏合会以 ctrlKey 滚轮事件到达
      e.preventDefault()
      if (!e.deltaY) return
      const rect = el.getBoundingClientRect()
      let g = gesture.current
      if (!g) {
        const cx = e.clientX - rect.left
        const cy = e.clientY - rect.top
        g = gesture.current = { scale: 1, ox: cx + el.scrollLeft, oy: cy + el.scrollTop, cx, cy }
        content.style.transformOrigin = `${g.ox}px ${g.oy}px`
        content.style.willChange = 'transform'
      }
      const lo = MIN / zoomRef.current
      const hi = MAX / zoomRef.current
      g.scale = Math.min(hi, Math.max(lo, g.scale * Math.exp(-e.deltaY * 0.01)))
      content.style.transform = `scale(${g.scale})`
      if (label.current) label.current.textContent = `${Math.round(zoomRef.current * g.scale * 100)}%`
      window.clearTimeout(g.timer)
      g.timer = window.setTimeout(commit, SETTLE_MS)
    }
    // 双指轻点两下：适合宽度 ↔ 指尖所在的那一栏文字铺满
    const onSmart = (e: Event) => {
      if (gesture.current || !stage.current) return
      const { x, y } = (e as CustomEvent<{ x: number; y: number }>).detail
      const rect = el.getBoundingClientRect()
      const from = zoomRef.current
      const target = e.target as Element
      let column = from === 1 ? textColumn(target.closest('[data-page]'), x) : null
      // 点在跨栏的标题等长行上：以这一行为准，整行都要看得见
      if (column && target.closest('.textLayer span')) {
        const line = target.getBoundingClientRect()
        column = { l: Math.min(column.l, line.left), r: Math.max(column.r, line.right) }
      }
      const next = from !== 1 ? 1 : Math.round(Math.min(2.2, Math.max(1.15, column ? (el.clientWidth - 24) / (column.r - column.l) : 1.6)) * 100) / 100
      const ratio = next / from
      // 放大时对准当前栏，整页仍可横向浏览。
      const mid = column ? (column.l + column.r) / 2 : x
      anchor.current = { ox: mid - rect.left + el.scrollLeft, oy: y - rect.top + el.scrollTop, cx: el.clientWidth / 2, cy: y - rect.top, ratio }
      setZoom(next)
    }
    el.addEventListener(SMART_ZOOM, onSmart)
    el.addEventListener('wheel', onWheel, { passive: false })
    return () => { el.removeEventListener(SMART_ZOOM, onSmart); el.removeEventListener('wheel', onWheel) }
  }, [commit])

  // 提交新倍率后：清掉临时 transform，并让手指下的那一点保持在原处
  useLayoutEffect(() => {
    const el = scroller.current
    const content = stage.current
    if (content) { content.style.transform = ''; content.style.willChange = '' }
    const a = anchor.current
    if (a && el) {
      el.scrollLeft = a.ox * a.ratio - a.cx
      el.scrollTop = a.oy * a.ratio - a.cy
      anchor.current = null
    }
    if (label.current) label.current.textContent = `${Math.round(zoom * 100)}%`
  }, [zoom])

  useLayoutEffect(() => {
    if (!destination) {
      appliedDestination.current = null
      setFlash(null)
      return
    }
    if (!geometryReady || appliedDestination.current === destination) return
    const col = scroller.current
    const page = col?.querySelector<HTMLElement>('[data-page="' + destination.page + '"]')
    if (!col || !page) return
    appliedDestination.current = destination
    haltRestore.current()
    setFlash(null)
    let timer = 0
    const stop = scrollToLocation(col, () => {
      const p = page.getBoundingClientRect()
      const box = col.getBoundingClientRect()
      const r = destination.rect
      const top = col.scrollTop + p.top + (r.y + r.h / 2) * p.height - Math.max(box.top + 16, Math.min(box.bottom - 48, destination.screenY))
      const left = p.left + r.x * p.width
      const right = left + r.w * p.width
      return { top, left: left < box.left + 12 || right > box.right - 12 ? col.scrollLeft + (left + right - box.left - box.right) / 2 : undefined }
    }, () => {
      if (destination.follow && !destination.mark) return
      setFlash(destination)
      timer = window.setTimeout(() => setFlash(null), 1400)
    }, destination.follow)
    return () => { stop(); window.clearTimeout(timer) }
  }, [destination, geometryReady, pages])

  const width = Math.max(240, Math.round(pageWidth(box) * zoom))
  const step = (d: number) => setZoom((z) => Math.min(MAX, Math.max(MIN, Math.round((z + d) * 10) / 10)))

  return (
    <div className="bg-muted/40 relative h-full">
      <div ref={scroller} className="h-full overflow-auto" onPointerDownCapture={click.onPointerDownCapture} onDoubleClickCapture={click.onDoubleClickCapture} onClick={(e) => {
        const page = (e.target as Element).closest<HTMLElement>('[data-page]')
        if (!page || !onLocation || gesture.current) return
        const box = page.getBoundingClientRect()
        const { clientX, clientY } = e
        click.schedule(e, () => onLocation(Number(page.dataset.page), (clientX - box.left) / box.width, (clientY - box.top) / box.height, clientY))
      }}>
        {error ? (
          <p className="text-muted-foreground p-8 text-sm">无法读取原始 PDF。</p>
        ) : (
          file && (
            <div ref={stage} className="w-max min-w-full">
            <Document
              file={file}
              options={viewerOptions}
              suspense={false}
              loading={<div className="space-y-3 p-8"><Skeleton className="h-6 w-1/2" /><Skeleton className="h-4 w-full" /></div>}
              error={<p className="text-muted-foreground p-8 text-sm">这个 PDF 无法显示。</p>}
              onLoadSuccess={async (pdf) => {
                const revision = ++geometry.current
                setPages(pdf.numPages)
                onPdf?.(pdf)
                const sizes: Record<number, number> = {}
                for (let start = 1; start <= pdf.numPages && revision === geometry.current; start += 12) {
                  const count = Math.min(12, pdf.numPages - start + 1)
                  await Promise.all(Array.from({ length: count }, async (_, i) => {
                    const n = start + i
                    try {
                      const v = (await pdf.getPage(n)).getViewport({ scale: 1 })
                      if (v.width > 0 && v.height > 0) sizes[n] = v.height / v.width
                    } catch { /* The page displays its own load error. */ }
                  }))
                  if (revision === geometry.current && start === 1 && sizes[1]) setRatio(sizes[1])
                }
                if (revision !== geometry.current) return
                setRatios(sizes)
                setGeometryReady(true)
              }}
              className="flex flex-col items-center gap-3 px-6 pt-6 pb-24"
            >
              {Array.from({ length: pages }, (_, i) => (
                <div key={i} className="relative">
                  <LazyPage n={i + 1} width={width} ratio={ratios[i + 1] ?? ratio} onVisible={setCurrent} />
                  {flash?.page === i + 1 && <div data-pdf-location-highlight className="pointer-events-none absolute rounded-sm bg-yellow-400/30 ring-1 ring-yellow-500/60" style={{ left: flash.rect.x * 100 + '%', top: flash.rect.y * 100 + '%', width: flash.rect.w * 100 + '%', height: flash.rect.h * 100 + '%' }} />}
                </div>
              ))}
            </Document>
            </div>
          )
        )}
      </div>

      {pages > 0 && (
        <div className="bg-background/90 absolute bottom-4 left-1/2 flex -translate-x-1/2 items-center gap-0.5 rounded-full border p-1 shadow-sm backdrop-blur">
          <span className="shrink-0 whitespace-nowrap text-muted-foreground px-3 text-xs tabular-nums">{current} / {pages}</span>
          <span className="bg-border mx-1 h-4 w-px" />
          <Tooltip><TooltipTrigger asChild><Button size="icon" variant="ghost" className="size-7 rounded-full" aria-label="缩小" disabled={zoom <= MIN} onClick={() => step(-0.1)}><Minus /></Button></TooltipTrigger><TooltipContent>缩小</TooltipContent></Tooltip>
          <button ref={label} type="button" className="text-muted-foreground hover:text-foreground w-11 text-center text-xs tabular-nums" onClick={() => setZoom(1)} aria-label="适合宽度">100%</button>
          <Tooltip><TooltipTrigger asChild><Button size="icon" variant="ghost" className="size-7 rounded-full" aria-label="放大" disabled={zoom >= MAX} onClick={() => step(0.1)}><Plus /></Button></TooltipTrigger><TooltipContent>放大</TooltipContent></Tooltip>
          <Tooltip><TooltipTrigger asChild><Button size="icon" variant="ghost" className="size-7 rounded-full" aria-label="适合宽度" onClick={() => setZoom(1)}><ScanLine /></Button></TooltipTrigger><TooltipContent>适合宽度</TooltipContent></Tooltip>
        </div>
      )}
    </div>
  )
}
