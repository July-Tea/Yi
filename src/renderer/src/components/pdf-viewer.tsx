import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Document, Page, pdfjs } from 'react-pdf'
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url'
import 'react-pdf/dist/Page/TextLayer.css'
import { Minus, Plus, ScanLine } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'

pdfjs.GlobalWorkerOptions.workerSrc = workerUrl

const MIN = 0.3
const MAX = 5
const SETTLE_MS = 140 // 手停下多久后，按最终倍率重绘一次

/** 懒渲染的一页：进入视口附近才绘制，其余用同尺寸占位，长文档也不卡。 */
function LazyPage({ n, width, ratio, onVisible }: { n: number; width: number; ratio: number; onVisible(n: number): void }) {
  const box = useRef<HTMLDivElement>(null)
  const [near, setNear] = useState(n <= 2)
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
      {near && <Page pageNumber={n} width={width} renderAnnotationLayer={false} loading={<Skeleton className="size-full rounded-none" />} />}
    </div>
  )
}

/** PDF 阅览：灰底、居中的白纸页、可选中文字；底部浮动小条显示页码与缩放。 */
export function PdfViewer({ docId }: { docId: string }) {
  const scroller = useRef<HTMLDivElement>(null)
  const [data, setData] = useState<Uint8Array | null>(null)
  const [error, setError] = useState(false)
  const [pages, setPages] = useState(0)
  const [ratio, setRatio] = useState(1.414)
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

  useEffect(() => {
    let alive = true
    setData(null); setError(false); setPages(0); setCurrent(1)
    window.yi.library.readPdf(docId).then((b) => alive && setData(b)).catch(() => alive && setError(true))
    return () => { alive = false }
  }, [docId])
  // pdf.js 会接管并清空传入的缓冲区，所以每次给它一份拷贝
  const file = useMemo(() => (data ? { data: data.slice() } : null), [data])

  useEffect(() => {
    const el = scroller.current
    if (!el) return
    const ro = new ResizeObserver(([e]) => setBox(e.contentRect.width))
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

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
    el.addEventListener('wheel', onWheel, { passive: false })
    return () => el.removeEventListener('wheel', onWheel)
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

  const width = Math.max(240, Math.round((box - 48) * zoom))
  const step = (d: number) => setZoom((z) => Math.min(MAX, Math.max(MIN, Math.round((z + d) * 10) / 10)))

  return (
    <div className="bg-muted/40 relative h-full">
      <div ref={scroller} className="h-full overflow-auto">
        {error ? (
          <p className="text-muted-foreground p-8 text-sm">无法读取原始 PDF。</p>
        ) : (
          file && (
            <div ref={stage} className="w-max min-w-full">
            <Document
              file={file}
              suspense={false}
              loading={<div className="space-y-3 p-8"><Skeleton className="h-6 w-1/2" /><Skeleton className="h-4 w-full" /></div>}
              error={<p className="text-muted-foreground p-8 text-sm">这个 PDF 无法显示。</p>}
              onLoadSuccess={async (pdf) => {
                setPages(pdf.numPages)
                const first = await pdf.getPage(1)
                const v = first.getViewport({ scale: 1 })
                setRatio(v.height / v.width)
              }}
              className="flex flex-col items-center gap-3 px-6 pt-6 pb-24"
            >
              {Array.from({ length: pages }, (_, i) => (
                <LazyPage key={i} n={i + 1} width={width} ratio={ratio} onVisible={setCurrent} />
              ))}
            </Document>
            </div>
          )
        )}
      </div>

      {pages > 0 && (
        <div className="bg-background/90 absolute bottom-4 left-1/2 flex -translate-x-1/2 items-center gap-0.5 rounded-full border p-1 shadow-sm backdrop-blur">
          <span className="text-muted-foreground px-3 text-xs tabular-nums">{current} / {pages}</span>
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
