import { useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from 'react'
import { ArrowLeft } from 'lucide-react'
import type { DocRecord } from '@shared/types'
import { splitParagraphs } from '@shared/paragraphs'
import { lineStarts } from '@shared/rows'
import { savedPlace, savePlace } from '@/hooks/use-reading-position'
import { caretAt, hold, placeElement, screenY, topPlace, type Place } from '@/lib/place'
import { flash } from '@/lib/flash'
import { scrollToLocation } from '@/lib/location-scroll'
import { useLocationClick } from '@/hooks/use-location-click'
import { followPlace } from '@shared/follow'
import { Markdown, warmPage } from '@/components/markdown'
import { Button } from '@/components/ui/button'

/** 多久问一次有没有新改动 */
const EVERY = 3000
/** 手停下这么久才换内容：正滚着的时候换，会跟手打架 */
const STILL = 500

type Shown = { text: string; blocks: string[]; starts: number[] }
const layOut = (text: string): Shown => { const blocks = splitParagraphs(text); return { text, blocks, starts: lineStarts(blocks, text) } }

/**
 * 复核时读现在的稿子：各个 Agent 改到哪，这里就显示到哪。只能看：这时改了稿子，复核结果就写不回去。
 * 换内容时眼前那一段留在原来的高度；正在滚动、选着文字时先不换。
 */
export function LiveDraft({ doc, headline, onBack }: { doc: DocRecord; headline: string; onBack(): void }) {
  const file = doc.files[0]
  const load = useCallback(async (now: string | undefined) => (await window.yi.convert.draft(doc.id)) ?? now ?? window.yi.library.read(doc.id, file), [doc.id, file])
  return (
    <div className="flex h-full flex-col">
      <div className="flex h-11 shrink-0 items-center gap-3 border-b px-3">
        <Button variant="ghost" size="sm" autoFocus onClick={onBack}><ArrowLeft /> 回到进度</Button>
        <p role="status" className="text-muted-foreground min-w-0 truncate text-xs">{headline}。改好的地方会自动出现在这里，复核完才能编辑。</p>
      </div>
      <LivePage docId={doc.id} load={load} />
    </div>
  )
}

/**
 * 只能看的稿子，隔一会儿取一次最新的。load 收到的是眼前这一版；live 为假时取一次就停。
 * 和 PDF 并排时：onText 交出眼前这一版，onLocation 是点了哪一段，destination 是要跳到哪一段。
 */
export function LivePage({ docId, load, live = true, onText, onLocation, destination }: {
  docId: string; load(now: string | undefined): Promise<string>; live?: boolean
  onText?(text: string): void; onLocation?(row: number, fraction: number, screenY: number): void; destination?: { row: number; screenY: number } | null
}) {
  const click = useLocationClick()
  const tell = useRef(onText)
  tell.current = onText
  const [shown, setShown] = useState<Shown | null>(null)
  const [error, setError] = useState(false)
  const scroller = useRef<HTMLDivElement>(null)
  const now = useRef<Shown | null>(null)
  const goal = useRef<Place | null>(null)
  const moved = useRef(0)

  useEffect(() => {
    let alive = true
    let timer = 0
    let cancel = () => {}
    const latest = () => load(now.current?.text)
    const busy = () => {
      const picked = getSelection()
      return performance.now() - moved.current < STILL || (!!picked && !picked.isCollapsed && !!scroller.current?.contains(picked.anchorNode))
    }
    const put = (text: string) => {
      if (!alive) return
      // 排好了但手还没停：等一等再换
      if (now.current && busy()) { timer = window.setTimeout(() => put(text), 200); return }
      const next = layOut(text)
      const box = scroller.current
      const old = now.current
      if (old && box) goal.current = followPlace(old.blocks, next.blocks, topPlace(box, old.starts), (row) => {
        const y = screenY(box, { row, d: 0, cursor: false }, old.blocks, old.starts)
        const at = y === null ? null : y - box.getBoundingClientRect().top
        return at !== null && at >= 0 && at < box.clientHeight ? at : null
      })
      else { const p = savedPlace(docId); goal.current = p && { ...p, cursor: false } }
      now.current = next
      setShown(next)
      tell.current?.(text)
      if (live) timer = window.setTimeout(ask, EVERY)
    }
    const ask = () => void latest().then((text) => {
      if (!alive) return
      if (text === now.current?.text) { if (live) timer = window.setTimeout(ask, EVERY) }
      else cancel = warmPage(text, docId, () => put(text), true) // 先在后台排好，换的时候不卡
    }, () => { if (!alive) return; if (now.current) timer = window.setTimeout(ask, EVERY); else setError(true) })
    ask()
    return () => { alive = false; window.clearTimeout(timer); cancel() }
  }, [docId, load, live])

  const letGo = useRef(() => {})
  useLayoutEffect(() => {
    const box = scroller.current
    const p = goal.current
    if (!box || !shown || !p) return
    goal.current = null
    letGo.current()
    if (p.head) return void (box.scrollTop = 0)
    letGo.current = hold(box, () => screenY(box, p, shown.blocks, shown.starts), p.y, new Map(), { watch: box.querySelector('.reading') })
  }, [shown])
  useEffect(() => () => letGo.current(), [])

  useLayoutEffect(() => {
    const box = scroller.current
    const at = now.current
    if (!destination || !box || !at) return
    const target = placeElement(box, destination.row, at.starts)
    if (!target) return
    letGo.current()
    moved.current = performance.now() // 滚过去的途中不换内容
    return scrollToLocation(box, () => {
      const r = target.getBoundingClientRect()
      const view = box.getBoundingClientRect()
      const y = Math.max(view.top + 16, Math.min(view.bottom - 24, destination.screenY))
      return { top: box.scrollTop + r.top + Math.min(r.height / 2, 28) - y }
    }, () => flash(target))
  }, [destination])

  /** 读到哪一处记下来：回到进度再进来、复核完切回平时的页面，都还在这里 */
  const saving = useRef(0)
  const onScroll = useCallback(() => {
    window.clearTimeout(saving.current)
    saving.current = window.setTimeout(() => { if (scroller.current && now.current) savePlace(docId, topPlace(scroller.current, now.current.starts)) }, 300)
  }, [docId])
  useEffect(() => () => window.clearTimeout(saving.current), [])
  const touch = () => { moved.current = performance.now() }

  return (
      <div ref={scroller} className="min-h-0 flex-1 overflow-y-auto" data-draft="" data-place="line" tabIndex={0} onScroll={onScroll} onWheel={touch} onPointerDown={touch} onPointerMove={(e) => { if (e.buttons) touch() }} onKeyDown={touch}
        onPointerDownCapture={click.onPointerDownCapture} onDoubleClickCapture={click.onDoubleClickCapture} onClick={(e) => {
          const box = scroller.current
          if (!onLocation || !box || !shown) return
          const { clientX, clientY } = e
          const at = caretAt(box, e.target as Element, clientX, clientY, shown.blocks, shown.starts, true)
          if (at) click.schedule(e, () => onLocation(at.row, (at.off ?? 0) / Math.max(1, shown.blocks[at.row].length), clientY))
        }}>
        <div className="reading-column px-8 py-10" style={{ '--beside': 0 } as CSSProperties}>
          {error ? <p className="text-destructive text-sm">稿子没有读出来，回到进度再试一次。</p> : shown && <Markdown docId={docId} live>{shown.text}</Markdown>}
        </div>
      </div>
  )
}
