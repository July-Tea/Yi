/**
 * 预览和笔记里排版面：指到一段，左侧出现把手；拖到别的段落左右并排，拖到上下换位置；拖两栏之间的缝调宽度，拖图片边缘改大小，拖表格的列边改列宽。
 * 拖动途中只改样式和提示线，松手才改稿子；React 只在换了一段时重渲染这一小层。
 */
import { useEffect, useImperativeHandle, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { GripVertical } from 'lucide-react'
import { endOf, groupAt, imageLook, isImage, markerOf, moveTo, place, removeRows, resize, sectionOf, setImageWidth, unitOf, wholeOf, type Drop } from '@shared/columns'
import { setLooks } from '@shared/table-layout'
import { GRIP, gripSpot, PIECE, pieceRow } from '@/lib/place'
import { columnRuleAt, dragColumn, type ColumnRule } from '@/lib/column-drag'
import { template } from '@/lib/columns'
import { layoutItems, rowItem, type LayoutItem } from '@/lib/layout-items'
import { isSliding } from '@/lib/slide'

export interface ArrangeActions {
  /** 指针下那一段能做的 */
  at(el: Element): LayoutItem[]
  /** 选中的几段能做的 */
  selected(range: Range): LayoutItem[]
  /** 指针下那一段本身：并排里的一张图、一张表也只算它自己 */
  pick(el: Element): { el: HTMLElement; text: string; replace(next: string): void; remove(): void } | null
  /** 把标题 row 管着的一整节挪到 before 那一段前面；null 是末尾 */
  section(row: number, before: number | null): void
  apply(next: string[]): void
}

/** 段落在界面上怎么找。预览按源码行号认，笔记问编辑器。 */
export interface Surface {
  /** 指针下的那一段；标记、空白处没有 */
  piece(target: Element | null | undefined): HTMLElement | null
  row(el: Element): number
  /** 界面上的每一块，按先后；一段可以有几块 */
  all(): HTMLElement[]
  /** 只到最外一层，并排的一组算一个（.yi-columns） */
  tops(): HTMLElement[]
  /** 正文占的那一栏 */
  page(): DOMRect
  /** 图片自己带着调大小的边，不用这里画 */
  ownsImage?(el: Element): boolean
  /** 选中的几段：拖其中一段的把手，一起走 */
  picked?(): number[]
  /** 笔记：标题带着整节走（按住 ⌥ 只挪标题），也能放进并排的栏里 */
  notes?: boolean
}
const previewSurface = (scroller: RefObject<HTMLElement | null>, starts: () => number[]): Surface => ({
  // 右侧卡片里的回答也是排好的段落，不算正文
  piece: (target) => (target?.closest('[data-side-cards]') ? null : target?.closest<HTMLElement>(PIECE) ?? null),
  row: (el) => pieceRow(el, starts()),
  all: () => [...(scroller.current?.querySelectorAll<HTMLElement>(PIECE) ?? [])].filter((el) => !el.closest('[data-side-cards]')),
  tops: () => [...scroller.current!.querySelectorAll<HTMLElement>('.reading-column > .reading > [data-line]:not(.footnotes)')],
  page: () => scroller.current!.querySelector('.reading-column > .reading')!.getBoundingClientRect(),
  picked() {
    const s = window.getSelection()
    if (!s?.rangeCount || s.isCollapsed || !scroller.current?.contains(s.anchorNode)) return []
    const range = s.getRangeAt(0)
    return [...new Set(this.all().filter((el) => range.intersectsNode(el)).map((el) => pieceRow(el, starts())))]
  }
})

type Box = { left: number; top: number; width: number; height: number }
interface Hover { row: number; handle: { x: number; y: number }; image: Box | null; gaps: { x: number; top: number; height: number }[] }

/** 并排的最窄一栏占多少 */
const NARROWEST = 0.12
const MIN_IMAGE = 0.1

export function ArrangeLayer({ scroller, blocks, starts, surface, disabled, actions, onChange }: {
  scroller: RefObject<HTMLElement | null>
  /** 稿子的各段 */
  blocks: string[]
  /** 眼前这份文字里每段从第几行开始 */
  starts?(): number[]
  /** 不是预览页时，段落怎么找 */
  surface?: Surface
  disabled: boolean
  actions: RefObject<ArrangeActions | null>
  onChange(next: string[]): void
}) {
  const layer = useRef<HTMLDivElement>(null)
  const line = useRef<HTMLDivElement>(null)
  const ghost = useRef<HTMLDivElement>(null)
  const [hover, setHover] = useState<Hover | null>(null)
  /** 指着的那条列边；笔记里的表格自己管 */
  const [rule, setRule] = useState<(ColumnRule & { row: number }) | null>(null)
  const latest = useRef({ hover })
  latest.current = { hover }
  const lines = useRef<{ blocks: string[]; starts: number[] } | null>(null)
  const linesNow = () => (lines.current?.blocks === blocks ? lines.current : (lines.current = { blocks, starts: starts!() })).starts
  const on = surface ?? previewSurface(scroller, linesNow)
  const busy = useRef(false)
  const stopDrag = useRef<(() => void) | null>(null)
  // 稿子变了，量好的位置都作废
  useLayoutEffect(() => { lines.current = null; setHover(null); setRule(null); return () => stopDrag.current?.() }, [blocks, disabled])

  // 把手压着书签带时让书签淡出，挪开再淡回来。按位置认，两个本来就在同一个中心
  useLayoutEffect(() => {
    const base = layer.current?.getBoundingClientRect()
    if (!hover || disabled || !base) return
    const x = base.left + hover.handle.x + GRIP.width / 2
    const y = base.top + hover.handle.y + GRIP.height / 2
    const under = [...(scroller.current?.querySelectorAll('[data-bookmark]') ?? [])].filter((el) => {
      const r = el.getBoundingClientRect()
      return Math.abs(r.left + r.width / 2 - x) < 2 && Math.abs(r.top + r.height / 2 - y) < 2
    })
    under.forEach((el) => el.setAttribute('data-gripped', ''))
    return () => under.forEach((el) => el.removeAttribute('data-gripped'))
  }, [hover, disabled, scroller])

  const piecesOf = (row: number) => on.all().filter((el) => on.row(el) === row)

  /** 量一段：把手、图片边、栏缝放在哪（相对这一层）。 */
  const measure = (el: HTMLElement): Hover | null => {
    const box = layer.current?.getBoundingClientRect()
    if (!box) return null
    const row = on.row(el)
    const spot = gripSpot(el)
    const img = isImage(blocks[row] ?? '') && !on.ownsImage?.(el) ? el.querySelector('img') : null
    const pic = img?.getBoundingClientRect()
    const group = el.closest<HTMLElement>('.yi-columns')
    const columns = group ? [...group.children].map((c) => c.getBoundingClientRect()) : []
    const g = group?.getBoundingClientRect()
    return {
      row,
      handle: { x: Math.max(2, spot.left - box.left), y: spot.top - box.top },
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
      let el = on.piece(target)
      // 在左侧留白、栏缝里：看它右边那一段，去够把手的路上不会消失
      if (!el) el = on.piece(document.elementFromPoint(x + GRIP.width + 18, y))
      if (!el && target?.closest('.yi-columns')) return
      const next = el && root.contains(el) ? measure(el) : null
      const edge = on.notes || !el || !next ? null : columnRuleAt(target, x, () => blocks[next.row])
      const base = layer.current!.getBoundingClientRect()
      setRule((was) => (!edge ? null : was?.c === edge.c && was.table === edge.table ? was : { ...edge, row: next!.row, x: edge.x - base.left, top: edge.top - base.top }))
      const now = latest.current.hover
      if (next?.row === now?.row && next?.handle.y === now?.handle.y && next?.handle.x === now?.handle.x && next?.image?.height === now?.image?.height) return
      setHover(next)
    }
    const move = (e: PointerEvent) => {
      if (e.buttons || e.pointerType === 'touch') return
      at = { x: e.clientX, y: e.clientY, target: e.target as Element }
      frame ||= requestAnimationFrame(look)
    }
    const leave = () => { if (!busy.current) { setHover(null); setRule(null) } }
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
    const tops = on.tops()
    const i = tops.findIndex((el) => el.getBoundingClientRect().bottom + 6 >= y)
    const top = tops[i < 0 ? tops.length - 1 : i]
    if (!top) return null
    const page = on.page()
    const flat = (r: DOMRect, after: boolean, over: { left: number; width: number }): Box => ({ left: over.left, top: (after ? r.bottom + 5 : r.top - 7), width: over.width, height: 2 })
    const upright = (at: number, r: { top: number; height: number }): Box => ({ left: at - 1, top: r.top, width: 2, height: r.height })
    /** 图和表带着题注，上下落点让开它们 */
    const edge = (row: number, after: boolean) => { const u = wholeOf(blocks, row); return after ? u.at(-1)! : u[0] }
    const rectOf = (row: number) => { const list = piecesOf(row).map((el) => (isImage(blocks[row]) ? el.querySelector('img') ?? el : el).getBoundingClientRect()); if (!list.length) return top.getBoundingClientRect(); const [a, b] = [list[0], list.at(-1)!]; return new DOMRect(a.left, a.top, a.width, b.bottom - a.top) }

    if (top.classList.contains('yi-columns')) {
      const g = top.getBoundingClientRect()
      const cells = [...top.children].map((c) => ({ el: c as HTMLElement, r: c.getBoundingClientRect() }))
      const firstRow = on.row(cells[0].el.querySelector(':scope > [data-line]')!)
      // 整组的上面、下面
      if (y < g.top + 8 || y > g.bottom - 4 || x < g.left - 4) { const after = y > g.top + g.height / 2; return { drop: { at: firstRow, side: after ? 'after' : 'before', whole: true }, bar: flat(g, after, page) } }
      const k = cells.reduce((best, c, n) => { const off = (r: DOMRect) => Math.max(r.left - x, x - r.right, 0); return off(c.r) < off(cells[best].r) ? n : best }, 0)
      const { el, r } = cells[k]
      const inside = [...el.querySelectorAll<HTMLElement>(':scope > [data-line]')]
      const near = inside.find((p) => p.getBoundingClientRect().bottom + 4 >= y) ?? inside.at(-1)!
      const row = on.row(near)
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
    const row = on.row(top)
    const r = rectOf(row)
    const zone = Math.min(150, page.width * 0.25)
    // 贴着左边往上下拖是换位置：左侧的并排区从正文里面一点开始
    const beside = y >= r.top - 4 && (on.notes ? moving.length === 1 || !moving.some((m) => /^#{1,6}\s/.test(blocks[m])) /* 一整节只能上下挪 */ : (!/^#{1,6}\s/.test(blocks[row]) && !moving.some((m) => /^#{1,6}\s/.test(blocks[m]))))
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
    const picked = on.picked?.().filter((i) => blocks[i] !== undefined && !markerOf(blocks[i])) ?? []
    const section = on.notes && !e.altKey ? sectionOf(blocks, hover.row) : [hover.row]
    const moving = picked.length > 1 && picked.includes(hover.row) ? [...new Set(picked.flatMap((i) => unitOf(blocks, i)))].sort((a, b) => a - b) : section.length > 1 ? section : unitOf(blocks, hover.row)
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
        if (moving.length > 1 && !img) ghost.current!.append(Object.assign(document.createElement('span'), { className: 'text-muted-foreground ml-2', textContent: `共 ${moving.length} 段` }))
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

  // ── 拖表格的列边 ──
  const slide = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!rule || e.button) return
    const { row } = rule
    const handle = e.currentTarget
    const column = dragColumn(rule, blocks[row])
    drag(e, 'col-resize', (x) => {
      const at = column.to(x)
      const base = layer.current!.getBoundingClientRect()
      Object.assign(handle.style, { left: `${at.x - base.left}px`, top: `${at.top - base.top}px`, height: `${at.height}px` })
    }, (ok, moved) => {
      if (!moved) return // 没动就留着：双击要收得到
      setHover(null)
      setRule(null)
      column.done(ok, (next) => commit(blocks.map((b, i) => (i === row ? next : b))))
    })
  }
  const evenly = () => { if (rule) commit(blocks.map((b, i) => (i === rule.row ? setLooks(b, { widths: [] }) : b))) }

  // ── 拖图片边 ──
  const scale = (e: React.PointerEvent, side: -1 | 1) => {
    const img = hover && piecesOf(hover.row)[0]?.querySelector('img')
    if (!img || !hover) return
    const row = hover.row
    const room = (img.closest<HTMLElement>('.yi-column, .reading') ?? img.parentElement!).getBoundingClientRect().width
    const start = img.getBoundingClientRect().width
    const was = { css: img.style.cssText, name: img.className }
    const x0 = e.clientX
    // 居中的图两边一起动；靠边的只动拖的那一边
    const both = imageLook(blocks[row]).align === 'center' ? 2 : 1
    let width = 0
    drag(e, 'ew-resize', (x) => {
      width = Math.min(1, Math.max(MIN_IMAGE, (start + (x - x0) * side * both) / room))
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
      const piece = disabled ? null : on.piece(el)
      return piece && scroller.current?.contains(piece) ? layoutItems(blocks, on.row(piece), on.notes) : []
    },
    selected(range) {
      if (disabled || !scroller.current) return []
      const rows = on.all().filter((el) => range.intersectsNode(el)).map((el) => on.row(el))
      return rows.length > 24 ? [] : rowItem(blocks, [...new Set(rows)], on.notes)
    },
    pick(el) {
      const piece = disabled ? null : on.piece(el)
      const row = piece ? on.row(piece) : -1
      if (!piece || blocks[row] === undefined) return null
      return { el: piece, text: blocks[row], replace: (next) => onChange(blocks.map((b, i) => (i === row ? next : b))), remove: () => onChange(removeRows(blocks, [row])) }
    },
    section(row, before) {
      const rows = sectionOf(blocks, row)
      if (disabled || (before !== null && rows.includes(before))) return
      commit(before === null ? moveTo(blocks, rows, endOf(blocks), 'after') : moveTo(blocks, rows, before, 'before'))
    },
    apply: (next) => onChange(next)
  }))

  const sized = hover && groupAt(blocks, hover.row)
  return (
    <div ref={layer} data-arrange="" className="pointer-events-none absolute inset-0 z-10 overflow-hidden select-none">
      {hover && !disabled && (
        <>
          <button
            key={hover.row} type="button" tabIndex={-1} aria-label="移动这一段" data-grip="" onPointerDown={grab}
            style={{ left: hover.handle.x, top: hover.handle.y }}
            className="yi-grip bg-background text-muted-foreground/60 hover:text-foreground hover:bg-accent pointer-events-auto absolute z-10 flex h-5 w-4 cursor-grab items-center justify-center rounded"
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
      {rule && !disabled && (
        <div data-rule={rule.c} title="拖动改列宽，双击恢复" onPointerDown={slide} onDoubleClick={evenly}
          style={{ left: rule.x, top: rule.top, height: rule.height }} className="pointer-events-auto absolute flex w-2.5 -translate-x-1/2 cursor-col-resize justify-center">
          <span className="bg-signal h-full w-0.5 rounded-full" />
        </div>
      )}
      <div ref={line} hidden data-drop-line="" className="bg-signal absolute rounded-full" />
      <div ref={ghost} hidden data-ghost="" className="bg-popover text-popover-foreground absolute top-0 left-0 max-w-56 truncate rounded-md border px-2 py-1 text-xs shadow-md [&_img]:max-h-24 [&_img]:max-w-40 [&_img]:rounded-sm" />
    </div>
  )
}
