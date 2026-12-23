/**
 * 预览里排版面：指到一段，左侧出现把手；拖到别的段落左右并排，拖到上下换位置；拖两栏之间的缝调宽度，拖图片边缘改大小。
 * 拖动途中只改样式和提示线，松手才改稿子；React 只在换了一段时重渲染这一小层。
 */
import { useEffect, useImperativeHandle, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { GripVertical } from 'lucide-react'
import { groupAt, isImage, place, resize, setImageWidth, unitOf, wholeOf, type Drop } from '@shared/columns'
import { PIECE, pieceRow } from '@/lib/place'
import { template } from '@/lib/columns'
import { layoutItems, rowItem, type LayoutItem } from '@/lib/layout-items'
import { isSliding } from '@/lib/slide'

export interface ArrangeActions {
  /** 指针下那一段能做的 */
  at(el: Element): LayoutItem[]
  /** 选中的几段能做的 */
  selected(range: Range): LayoutItem[]
  apply(next: string[]): void
}

type Box = { left: number; top: number; width: number; height: number }
interface Hover { row: number; handle: { x: number; y: number }; image: Box | null; gaps: { x: number; top: number; height: number }[] }

const HANDLE = 20
/** 并排的最窄一栏占多少 */
const NARROWEST = 0.12
const MIN_IMAGE = 0.1

export function ArrangeLayer({ scroller, blocks, starts, disabled, actions, onChange }: {
  scroller: RefObject<HTMLElement | null>
  /** 稿子的各段 */
  blocks: string[]
  /** 眼前这份文字里每段从第几行开始 */
  starts(): number[]
  disabled: boolean
  actions: RefObject<ArrangeActions | null>
  onChange(next: string[]): void
}) {
  const layer = useRef<HTMLDivElement>(null)
  const line = useRef<HTMLDivElement>(null)
  const ghost = useRef<HTMLDivElement>(null)
  const [hover, setHover] = useState<Hover | null>(null)
  const latest = useRef({ blocks, starts, onChange, hover })
  latest.current = { blocks, starts, onChange, hover }
  const lines = useRef<{ blocks: string[]; starts: number[] } | null>(null)
  const linesNow = () => (lines.current?.blocks === blocks ? lines.current : (lines.current = { blocks, starts: starts() })).starts
  const busy = useRef(false)
  const stopDrag = useRef<(() => void) | null>(null)
  // 稿子变了，量好的位置都作废
  useLayoutEffect(() => { lines.current = null; setHover(null); return () => stopDrag.current?.() }, [blocks, disabled])

  const piecesOf = (row: number) => [...(scroller.current?.querySelectorAll<HTMLElement>(PIECE) ?? [])].filter((el) => pieceRow(el, linesNow()) === row)

  /** 量一段：把手、图片边、栏缝放在哪（相对这一层）。 */
  const measure = (el: HTMLElement): Hover | null => {
    const box = layer.current?.getBoundingClientRect()
    if (!box) return null
    const row = pieceRow(el, linesNow())
    const home = el.closest<HTMLElement>('.yi-column, .reading')!.getBoundingClientRect()
    const own = el.getBoundingClientRect()
    const wide = el.classList.contains('yi-table') ? Math.min(home.left, own.left) : home.left
    const media = el.querySelector('img, table')
    const leading = parseFloat(getComputedStyle(el).lineHeight) || 24
    const img = isImage(blocks[row] ?? '') ? el.querySelector('img') : null
    const pic = img?.getBoundingClientRect()
    const group = el.closest<HTMLElement>('.yi-columns')
    const columns = group ? [...group.children].map((c) => c.getBoundingClientRect()) : []
    const g = group?.getBoundingClientRect()
    return {
      row,
      handle: { x: Math.max(2, wide - box.left - HANDLE - 4), y: (media?.getBoundingClientRect() ?? own).top - box.top + (media ? 2 : (leading - HANDLE) / 2) },
      image: pic && pic.width > 60 ? { left: pic.left - box.left, top: pic.top - box.top, width: pic.width, height: pic.height } : null,
      gaps: columns.slice(1).map((c, i) => ({ x: (columns[i].right + c.left) / 2 - box.left, top: g!.top - box.top, height: g!.height }))
    }
  }

  useEffect(() => {
    const root = scroller.current
    if (!root || disabled) return
    let frame = 0
    let at = { x: 0, y: 0, target: null as Element | null }
    const look = () => {
      frame = 0
      if (busy.current || isSliding()) return
      const { x, y, target } = at
      if (target && layer.current?.contains(target)) return // 停在把手上
      let el = target?.closest<HTMLElement>(PIECE) ?? null
      // 在左侧留白、栏缝里：看它右边那一段，去够把手的路上不会消失
      if (!el) el = document.elementFromPoint(x + HANDLE + 14, y)?.closest<HTMLElement>(PIECE) ?? null
      if (!el && target?.closest('.yi-columns')) return
      const next = el && root.contains(el) ? measure(el) : null
      const now = latest.current.hover
      if (next?.row === now?.row && next?.handle.y === now?.handle.y && next?.handle.x === now?.handle.x && next?.image?.height === now?.image?.height) return
      setHover(next)
    }
    const move = (e: PointerEvent) => {
      if (e.buttons || e.pointerType === 'touch') return
      at = { x: e.clientX, y: e.clientY, target: e.target as Element }
      frame ||= requestAnimationFrame(look)
    }
    const leave = () => { if (!busy.current) setHover(null) }
    const box = root.parentElement!
    box.addEventListener('pointermove', move, { passive: true })
    box.addEventListener('pointerleave', leave)
    root.addEventListener('scroll', leave, { passive: true })
    root.addEventListener('pointerdown', leave)
    return () => { cancelAnimationFrame(frame); box.removeEventListener('pointermove', move); box.removeEventListener('pointerleave', leave); root.removeEventListener('scroll', leave); root.removeEventListener('pointerdown', leave) }
  }, [scroller, disabled, blocks])

  /** 按住拖：move 每帧一次，done 收尾（commit 为假是取消）。 */
  const drag = (e: React.PointerEvent, cursor: string, move: (x: number, y: number) => void, done: (commit: boolean, moved: boolean) => void) => {
    if (e.button) return
    e.preventDefault()
    e.stopPropagation()
    const from = { x: e.clientX, y: e.clientY }
    let to = from
    let moved = false
    let frame = 0
    busy.current = true
    const step = () => { frame = 0; move(to.x, to.y) }
    const onMove = (ev: PointerEvent) => {
      to = { x: ev.clientX, y: ev.clientY }
      if (!moved && Math.hypot(to.x - from.x, to.y - from.y) < 4) return
      if (!moved) { moved = true; document.documentElement.style.cursor = cursor; document.documentElement.setAttribute('data-arranging', cursor) }
      frame ||= requestAnimationFrame(step)
    }
    const end = (commit: boolean) => {
      cancelAnimationFrame(frame)
      if (commit && moved) step()
      cancelAnimationFrame(frame)
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', up)
      window.removeEventListener('pointercancel', cancel)
      window.removeEventListener('keydown', key, true)
      document.documentElement.style.cursor = ''
      document.documentElement.removeAttribute('data-arranging')
      busy.current = false
      stopDrag.current = null
      done(commit, moved)
    }
    const up = () => end(true)
    const cancel = () => end(false)
    const key = (ev: KeyboardEvent) => { if (ev.key === 'Escape') { ev.preventDefault(); ev.stopPropagation(); end(false) } }
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', up)
    window.addEventListener('pointercancel', cancel)
    window.addEventListener('keydown', key, true)
    stopDrag.current = cancel
  }

  const commit = (next: string[] | null) => { if (next) onChange(next) }

  // ── 拖一段 ──
  /** 指针下的落点，和提示线画在哪。 */
  const resolve = (moving: number[], x: number, y: number): { drop: Drop; bar: Box } | null => {
    const root = scroller.current!
    const view = root.getBoundingClientRect()
    if (x < view.left - 40 || x > view.right + 40) return null
    const tops = [...root.querySelectorAll<HTMLElement>('.reading-column > .reading > [data-line]:not(.footnotes)')]
    const i = tops.findIndex((el) => el.getBoundingClientRect().bottom + 6 >= y)
    const top = tops[i < 0 ? tops.length - 1 : i]
    if (!top) return null
    const page = top.parentElement!.getBoundingClientRect()
    const flat = (r: DOMRect, after: boolean, over: { left: number; width: number }): Box => ({ left: over.left, top: (after ? r.bottom + 5 : r.top - 7), width: over.width, height: 2 })
    const upright = (at: number, r: { top: number; height: number }): Box => ({ left: at - 1, top: r.top, width: 2, height: r.height })
    /** 图和表带着题注，上下落点让开它们 */
    const edge = (row: number, after: boolean) => { const u = wholeOf(blocks, row); return after ? u.at(-1)! : u[0] }
    const rectOf = (row: number) => { const list = piecesOf(row).map((el) => (isImage(blocks[row]) ? el.querySelector('img') ?? el : el).getBoundingClientRect()); const [a, b] = [list[0], list.at(-1)!]; return new DOMRect(a.left, a.top, a.width, b.bottom - a.top) }

    if (top.classList.contains('yi-columns')) {
      const g = top.getBoundingClientRect()
      const cells = [...top.children].map((c) => ({ el: c as HTMLElement, r: c.getBoundingClientRect() }))
      const firstRow = pieceRow(cells[0].el.querySelector(':scope > [data-line]')!, linesNow())
      // 整组的上面、下面
      if (y < g.top + 8 || y > g.bottom - 4 || x < g.left - 4) { const after = y > g.top + g.height / 2; return { drop: { at: firstRow, side: after ? 'after' : 'before', whole: true }, bar: flat(g, after, page) } }
      const k = cells.reduce((best, c, n) => { const off = (r: DOMRect) => Math.max(r.left - x, x - r.right, 0); return off(c.r) < off(cells[best].r) ? n : best }, 0)
      const { el, r } = cells[k]
      const inside = [...el.querySelectorAll<HTMLElement>(':scope > [data-line]')]
      const near = inside.find((p) => p.getBoundingClientRect().bottom + 4 >= y) ?? inside.at(-1)!
      const row = pieceRow(near, linesNow())
      const zone = Math.min(56, r.width * 0.25)
      if (x < r.left + zone || x > r.right - zone) {
        const right = x > r.left + r.width / 2
        const other = cells[k + (right ? 1 : -1)]?.r
        return { drop: { at: row, side: right ? 'right' : 'left' }, bar: upright(other ? (right ? (r.right + other.left) / 2 : (other.right + r.left) / 2) : right ? r.right + 8 : r.left - 8, g) }
      }
      const b = near.getBoundingClientRect()
      const after = y > b.top + b.height / 2
      const at = edge(row, after)
      return { drop: { at, side: after ? 'after' : 'before' }, bar: flat(rectOf(at), after, r) }
    }
    const row = pieceRow(top, linesNow())
    const r = rectOf(row)
    const zone = Math.min(150, page.width * 0.25)
    // 贴着左边往上下拖是换位置：左侧的并排区从正文里面一点开始
    const beside = y >= r.top - 4 && !/^#{1,6}\s/.test(blocks[row]) && !moving.some((m) => /^#{1,6}\s/.test(blocks[m]))
    if (beside && ((x > page.left + 24 && x < page.left + zone) || x > page.right - zone)) {
      const right = x > page.left + page.width / 2
      const u = wholeOf(blocks, row)
      const [a, b] = [rectOf(u[0]), rectOf(u.at(-1)!)]
      return { drop: { at: row, side: right ? 'right' : 'left' }, bar: upright(right ? page.right + 6 : page.left - 6, { top: a.top, height: b.bottom - a.top }) }
    }
    const after = y > r.top + r.height / 2
    const at = edge(row, after)
    return { drop: { at, side: after ? 'after' : 'before' }, bar: flat(rectOf(at), after, page) }
  }

  const grab = (e: React.PointerEvent) => {
    const root = scroller.current
    const el = hover && piecesOf(hover.row)[0]
    if (!root || !el || !hover) return
    const moving = unitOf(blocks, hover.row)
    const lifted = moving.flatMap(piecesOf)
    const press = { x: e.clientX, y: e.clientY }
    let next: string[] | null = null
    let key = ''
    let scrolling = 0
    let speed = 0
    let last = press
    const show = () => {
      const bar = line.current!
      const base = layer.current!.getBoundingClientRect()
      const hit = resolve(moving, last.x, last.y)
      const id = hit ? `${hit.drop.at}/${hit.drop.side}/${hit.drop.whole ?? ''}` : ''
      if (id !== key) { key = id; next = hit && place(blocks, moving, hit.drop, wholeOf(blocks, hit.drop.at)) }
      bar.hidden = !next
      if (hit && next) Object.assign(bar.style, { left: `${hit.bar.left - base.left}px`, top: `${hit.bar.top - base.top}px`, width: `${hit.bar.width}px`, height: `${hit.bar.height}px` })
      Object.assign(ghost.current!.style, { transform: `translate(${last.x - base.left + 12}px, ${last.y - base.top + 10}px)` })
    }
    const roll = () => { if (!speed) { scrolling = 0; return } root.scrollTop += speed; show(); scrolling = requestAnimationFrame(roll) }
    drag(e, 'grabbing', (x, y) => {
      last = { x, y }
      if (ghost.current!.hidden) {
        ghost.current!.hidden = false
        const img = el.querySelector('img')
        ghost.current!.replaceChildren(img ? Object.assign(new Image(), { src: img.currentSrc || img.src, alt: '' }) : document.createTextNode((el.textContent ?? '').trim().slice(0, 60) || '这一段'))
        lifted.forEach((p) => p.setAttribute('data-lifted', ''))
      }
      const v = root.getBoundingClientRect()
      speed = y < v.top + 48 ? -Math.ceil((v.top + 48 - y) / 4) : y > v.bottom - 48 ? Math.ceil((y - v.bottom + 48) / 4) : 0
      if (speed && !scrolling) scrolling = requestAnimationFrame(roll)
      show()
    }, (ok, moved) => {
      speed = 0
      cancelAnimationFrame(scrolling)
      line.current!.hidden = ghost.current!.hidden = true
      lifted.forEach((p) => p.removeAttribute('data-lifted'))
      if (ok && !moved) {
        // 只是点了一下：打开这一段的菜单
        el.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: press.x, clientY: press.y + 8 }))
        return
      }
      setHover(null)
      if (ok) commit(next)
    })
  }

  // ── 拖栏缝 ──
  const stretch = (e: React.PointerEvent, k: number) => {
    const group = hover && piecesOf(hover.row)[0]?.closest<HTMLElement>('.yi-columns')
    if (!group || !hover) return
    const row = hover.row
    const cells = [...group.children].map((c) => c.getBoundingClientRect())
    const widths = cells.map((c) => c.width)
    const total = widths.reduce((a, b) => a + b, 0)
    const before = group.style.gridTemplateColumns
    const x0 = e.clientX
    let now = widths
    drag(e, 'col-resize', (x) => {
      const pair = widths[k] + widths[k + 1]
      const least = Math.min(total * NARROWEST, pair / 2)
      let left = Math.min(pair - least, Math.max(least, widths[k] + x - x0))
      if (Math.abs(left - pair / 2) < 6) left = pair / 2 // 对半时吸住
      now = widths.map((w, i) => (i === k ? left : i === k + 1 ? pair - left : w))
      group.style.gridTemplateColumns = template(now.map((w) => Math.round((w / total) * 1000)))
      const base = layer.current!.getBoundingClientRect()
      const bar = layer.current!.querySelector<HTMLElement>(`[data-gap="${k}"]`)
      const [a, b] = [group.children[k].getBoundingClientRect(), group.children[k + 1].getBoundingClientRect()]
      if (bar) bar.style.left = `${(a.right + b.left) / 2 - base.left}px`
    }, (ok, moved) => {
      const next = ok && moved ? resize(blocks, row, now.map((w) => Math.round((w / total) * 1000) / 10)) : null
      const same = !next || next.every((b, i) => b === blocks[i])
      if (same) group.style.gridTemplateColumns = before
      if (moved) setHover(null) // 没动就留着：双击要收得到
      if (!same) commit(next)
    })
  }

  // ── 拖图片边 ──
  const scale = (e: React.PointerEvent, side: -1 | 1) => {
    const img = hover && piecesOf(hover.row)[0]?.querySelector('img')
    if (!img || !hover) return
    const row = hover.row
    const room = (img.closest<HTMLElement>('.yi-column, .reading') ?? img.parentElement!).getBoundingClientRect().width
    const start = img.getBoundingClientRect().width
    const was = { css: img.style.cssText, name: img.className }
    const x0 = e.clientX
    let width = 0
    drag(e, 'ew-resize', (x) => {
      // 图是居中的，两边一起动
      width = Math.min(1, Math.max(MIN_IMAGE, (start + (x - x0) * side * 2) / room))
      if (width > 0.985) width = 1
      img.classList.add('yi-sized')
      img.style.width = `${width * 100}%`
      const base = layer.current!.getBoundingClientRect()
      const r = img.getBoundingClientRect()
      for (const el of layer.current!.querySelectorAll<HTMLElement>('[data-image-edge]')) Object.assign(el.style, { left: `${(el.dataset.imageEdge === '1' ? r.right - 14 : r.left + 2) - base.left}px`, top: `${r.top + r.height / 2 - base.top}px` })
    }, (ok, moved) => {
      const next = ok && moved ? setImageWidth(blocks[row], width * 100) : null
      if (!next || next === blocks[row]) { img.style.cssText = was.css; img.className = was.name }
      if (moved) setHover(null)
      if (next && next !== blocks[row]) commit(blocks.map((b, i) => (i === row ? next : b)))
    })
  }
  const natural = () => { if (hover) commit(blocks.map((b, i) => (i === hover.row ? setImageWidth(b, null) ?? b : b))) }

  useImperativeHandle(actions, () => ({
    at(el) {
      const piece = disabled ? null : el.closest<HTMLElement>(PIECE)
      return piece && scroller.current?.contains(piece) ? layoutItems(blocks, pieceRow(piece, linesNow())) : []
    },
    selected(range) {
      if (disabled || !scroller.current) return []
      const rows = [...scroller.current.querySelectorAll<HTMLElement>(PIECE)].filter((el) => range.intersectsNode(el)).map((el) => pieceRow(el, linesNow()))
      return rows.length > 24 ? [] : rowItem(blocks, [...new Set(rows)])
    },
    apply: (next) => onChange(next)
  }))

  const sized = hover && groupAt(blocks, hover.row)
  return (
    <div ref={layer} data-arrange="" className="pointer-events-none absolute inset-0 z-10 overflow-hidden select-none">
      {hover && !disabled && (
        <>
          <button
            type="button" tabIndex={-1} aria-label="移动这一段" data-grip="" onPointerDown={grab}
            style={{ left: hover.handle.x, top: hover.handle.y }}
            className="text-muted-foreground/60 hover:text-foreground hover:bg-accent pointer-events-auto absolute z-10 flex h-5 w-4 cursor-grab items-center justify-center rounded"
          ><GripVertical className="size-3.5" /></button>
          {sized && hover.gaps.map((g, k) => (
            <div key={k} data-gap={k} onPointerDown={(e) => stretch(e, k)} onDoubleClick={() => commit(resize(blocks, hover.row, sized.widths.map(() => 1)))}
              style={{ left: g.x, top: g.top, height: g.height }} className="group/gap pointer-events-auto absolute flex w-3 -translate-x-1/2 cursor-col-resize justify-center">
              <span className="bg-foreground/0 group-hover/gap:bg-foreground/25 group-active/gap:bg-signal h-full w-0.5 rounded-full transition-colors" />
            </div>
          ))}
          {hover.image && ([-1, 1] as const).map((side) => (
            <div key={side} data-image-edge={side} onPointerDown={(e) => scale(e, side)} onDoubleClick={natural}
              style={{ left: side > 0 ? hover.image!.left + hover.image!.width - 14 : hover.image!.left + 2, top: hover.image!.top + hover.image!.height / 2, height: Math.min(56, hover.image!.height * 0.5) }}
              className="pointer-events-auto absolute flex w-3 -translate-y-1/2 cursor-ew-resize items-center justify-center">
              <span className="h-full w-1 rounded-full border border-white/80 bg-black/45" />
            </div>
          ))}
        </>
      )}
      <div ref={line} hidden data-drop-line="" className="bg-signal absolute rounded-full" />
      <div ref={ghost} hidden data-ghost="" className="bg-popover text-popover-foreground absolute top-0 left-0 max-w-56 truncate rounded-md border px-2 py-1 text-xs shadow-md [&_img]:max-h-24 [&_img]:max-w-40 [&_img]:rounded-sm" />
    </div>
  )
}
