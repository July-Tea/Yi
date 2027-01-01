/**
 * 各视图共用的「当前位置」：第几段、段内哪个字、在屏幕上多高。
 * 只在切换视图那一刻（和滚动停下后存盘时）量一次；找段落用二分，不逐段读版面。
 *
 * 滚动容器用 data-place 标明自己的段落怎么认：src / row / pair 是带段号的元素，line 是预览页（按源码行号）。
 */
import { cellIndex } from '@/lib/tables'
import { cellOffset, cellText, tableCells } from '@shared/table-cells'
import { renderedCaretY, renderedOffset } from '@/lib/caret'

/** off 是这一段源码里的偏移；没有就只到段。 */
export type Caret = { row: number; off?: number }
/** cursor 为假时按 d（露出到这一段的几分之几）对齐，不放光标；带着 off 的（查找结果）对准那个字。y 从滚动容器顶上量起。head：停在最开头，换过去也在最开头（各视图顶上的留白不一样）。 */
export type Place = Caret & { d: number; y: number; cursor: boolean; head?: boolean; /** 正看着文末的那一条注释，不是正文里它所在的地方 */ tail?: boolean }
/** 一次切换。rest 记下各栏对齐后停在哪：回头没动过，就沿用原来的位置，来回切换不漂移。 */
export type Arrival = { place: Place; rest: Map<HTMLElement, number>; text: string }

const ATTR = { src: 'data-src', row: 'data-row', pair: 'data-pair' } as const
type Kind = keyof typeof ATTR | 'line'
const kindOf = (scroller: HTMLElement) => scroller.dataset.place as Kind

/** 有序列表里最后一个满足条件的下标；没有为 -1。 */
function lastIndex(length: number, ok: (i: number) => boolean): number {
  let lo = -1
  let hi = length - 1
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1
    if (ok(mid)) lo = mid
    else hi = mid - 1
  }
  return lo
}

/**
 * 一个滚动容器里的各段。长文档有十几万个节点，用选择器找要从头扫到尾；各段都是同一个父元素的孩子，看这一层就够了。
 * 逐段对齐的编辑页里，段号写在每行的格子上，往上再看一层。
 */
export function rowsOf(scroller: HTMLElement, kind: Kind): HTMLElement[] {
  if (kind === 'line') {
    const reading = scroller.querySelector(':scope .reading-column > .reading')
    return reading ? ([...reading.children] as HTMLElement[]).filter((el) => el.hasAttribute('data-line')) : []
  }
  const name = ATTR[kind]
  const first = scroller.querySelector<HTMLElement>(`[${name}]`)
  if (!first) return []
  const line = first.parentElement!.tagName === 'SECTION' ? first.parentElement! : null
  if (!line) return ([...first.parentElement!.children] as HTMLElement[]).filter((el) => el.hasAttribute(name))
  return [...line.parentElement!.children].flatMap((row) => ([...row.children] as HTMLElement[]).find((el) => el.hasAttribute(name)) ?? [])
}

const lineOf = (el: Element) => Number(el.getAttribute('data-line'))
/** 预览里排在文末的各条注释：先后和源码里不一样，不能和正文混在一起二分 */
const notesOf = (scroller: HTMLElement) => [...scroller.querySelectorAll<HTMLElement>(':scope .reading-column > .reading > .footnotes li[data-line]')]
export const rowAtLine = (starts: number[], line: number) => Math.max(0, lastIndex(starts.length, (i) => starts[i] <= line))

function elementOf(scroller: HTMLElement, row: number, starts: number[]): HTMLElement | null {
  const kind = kindOf(scroller)
  const list = rowsOf(scroller, kind)
  if (kind !== 'line') return list.find((el) => el.getAttribute(ATTR[kind]) === String(row)) ?? null
  const line = starts[row]
  const note = notesOf(scroller).find((el) => lineOf(el) >= line && (row + 1 >= starts.length || lineOf(el) < starts[row + 1]))
  if (note) return note
  // 这一段的第一个元素；注释之类挪到文末的，落在它前面那一段
  const i = lastIndex(list.length, (n) => lineOf(list[n]) < line) + 1
  const found = list[i] && (row + 1 >= starts.length || lineOf(list[i]) < starts[row + 1]) ? list[i] : list[i - 1]
  if (!found?.classList.contains('yi-columns')) return found ?? null
  // 在并排的一组里：到栏里去找
  const inner = cellsIn(found)
  return inner.filter((el) => lineOf(el) <= line).at(-1) ?? inner[0] ?? found
}
const cellsIn = (group: HTMLElement) => [...group.querySelectorAll<HTMLElement>(':scope > .yi-column > [data-line]')]
/** 预览里的每一块：正文的直接子元素，和并排的各栏里的。页底注释不算。 */
export const PIECE = '.reading > [data-line]:not(.yi-columns, .footnotes), .yi-column > [data-line]'
export const pieceRow = (el: Element, starts: number[]) => rowAtLine(starts, lineOf(el))

/** 滚到并排的一组中间：取左起第一栏还露着的那一段。 */
function visibleIn(group: HTMLElement, top: number): HTMLElement {
  const inner = cellsIn(group)
  return inner.find((el) => el.getBoundingClientRect().bottom > top + 1) ?? inner.at(-1) ?? group
}

/** 视口顶上那一段。 */
export function topPlace(scroller: HTMLElement, starts: number[]): Place | null {
  const kind = kindOf(scroller)
  const list = rowsOf(scroller, kind)
  if (!list.length) return null
  const top = scroller.getBoundingClientRect().top
  const i = Math.min(list.length - 1, lastIndex(list.length, (n) => list[n].getBoundingClientRect().bottom <= top + 1) + 1)
  // 正文都滚过去了，看的是文末的注释
  const note = kind === 'line' && i === list.length - 1 && list[i].getBoundingClientRect().bottom <= top + 1 ? notesOf(scroller).find((el) => el.getBoundingClientRect().bottom > top + 1) : undefined
  const at = note ?? (kind === 'line' && list[i].classList.contains('yi-columns') ? visibleIn(list[i], top) : list[i])
  const box = at.getBoundingClientRect()
  const row = kind === 'line' ? rowAtLine(starts, lineOf(at)) : Number(at.getAttribute(ATTR[kind]))
  const y = box.top - top
  return { row, y: Math.max(0, y), d: y < 0 && box.height ? Math.min(1, -y / box.height) : 0, cursor: false, head: scroller.scrollTop < 1 }
}

/** 这个位置现在在屏幕上的高度（量的是光标那一行的中线）；元素还没出来时为 null。 */
export function screenY(scroller: HTMLElement, place: Pick<Place, 'row' | 'off' | 'd' | 'cursor'>, blocks: string[], starts: number[]): number | null {
  const el = elementOf(scroller, place.row, starts)
  if (!el) return null
  const box = el.getBoundingClientRect()
  if (!place.cursor && place.off === undefined) return box.top + place.d * box.height
  const block = blocks[place.row] ?? ''
  if (place.off === undefined) return box.top + Math.min(box.height / 2, 28)
  const reading = kindOf(scroller) === 'line' ? el : el.querySelector<HTMLElement>('.reading')
  return reading && kindOf(scroller) !== 'pair' ? renderedCaretY(reading, block, place.off) : box.top + (place.off / Math.max(1, block.length)) * box.height
}

export const placeElement = elementOf

/** 预览里点到的地方 → 稿子里的位置。exact 为假（显示的是译文）时只到段。 */
export function caretAt(scroller: HTMLElement, target: Element, x: number, y: number, blocks: string[], starts: number[], exact: boolean): Caret | null {
  const el = target.closest<HTMLElement>(PIECE)
  if (!el || !scroller.contains(el)) return null
  const row = rowAtLine(starts, lineOf(el))
  const block = blocks[row]
  if (block === undefined) return null
  if (!exact) return { row }
  const td = target.closest<HTMLElement>('td, th')
  const cells = td && tableCells(block)
  const at = td && cellIndex(el, td)
  if (td && at && cells?.length === at.count) {
    const cell = cells[at.n]
    return { row, off: cellOffset(block, cell, renderedOffset(td, cellText(block, cell), x, y)) }
  }
  return { row, off: renderedOffset(el, block, x, y) }
}

/** 让某处停在离顶 y 的地方；内容陆续排出来时再对几次；人一动手、或别处（目录、查找）滚动了它，就停。
 * watch：给了正文，它的高度一变就在同一帧里对准，画出来之前就补好，中间不会晃一下。
 * selfScrolling：容器自己会调整滚动位置（CodeMirror），分不清是谁动的，只看人的操作。 */
export function hold(scroller: HTMLElement, measure: () => number | null, y: number, rest: Map<HTMLElement, number>, { once = false, selfScrolling = false, watch }: { once?: boolean; selfScrolling?: boolean; watch?: Element | null } = {}): () => void {
  const inputs = ['wheel', 'pointerdown', 'keydown'] as const
  const started = performance.now()
  let found = 0
  let frame = 0
  let frames = 0
  let last = -1
  const anchoring = scroller.style.overflowAnchor
  scroller.style.overflowAnchor = 'none' // 浏览器自己的滚动补偿会和这里打架
  const sized = watch ? new ResizeObserver(() => {
    const at = measure()
    if (at === null) return
    scroller.scrollTop += at - scroller.getBoundingClientRect().top - Math.max(0, Math.min(y, scroller.clientHeight - 32))
    last = scroller.scrollTop
  }) : null
  const stop = () => {
    cancelAnimationFrame(frame)
    sized?.disconnect()
    scroller.style.overflowAnchor = anchoring
    inputs.forEach((name) => window.removeEventListener(name, stop, true))
  }
  const align = () => {
    if (!scroller.isConnected) return stop()
    // 头两帧里缩放复位也会动它，不算
    if (!selfScrolling && last >= 0 && ++frames > 2 && Math.abs(scroller.scrollTop - last) > 2 && scroller.scrollTop < scroller.scrollHeight - scroller.clientHeight - 2) return stop()
    const at = measure()
    const now = performance.now()
    if (at !== null) {
      found ||= now
      const delta = at - scroller.getBoundingClientRect().top - Math.max(0, Math.min(y, scroller.clientHeight - 32))
      if (Math.abs(delta) > 1) scroller.scrollTop += delta
      last = scroller.scrollTop
      rest.set(scroller, last)
      if (once || now - found > 500) return stop()
    }
    if (now - started > 4000) return stop()
    frame = requestAnimationFrame(align)
  }
  inputs.forEach((name) => window.addEventListener(name, stop, { capture: true, passive: true }))
  align()
  if (watch) sized!.observe(watch)
  return stop
}

export const inView = (scroller: HTMLElement, at: number) => {
  const box = scroller.getBoundingClientRect()
  return at >= box.top && at <= box.bottom
}

export const GRIP = { width: 16, height: 20 }

/** 段落左边那个位置（视口坐标的左上角）：移动把手和书签带都放这里，指上去把手正好盖住书签。 */
export function gripSpot(el: HTMLElement): { left: number; top: number } {
  const home = el.closest<HTMLElement>('.yi-column, .reading')!.getBoundingClientRect()
  const own = el.getBoundingClientRect()
  const wide = el.classList.contains('yi-table') ? Math.min(home.left, own.left) : home.left
  const media = el.classList.contains('cm-line') ? null : el.querySelector('img, table')
  const style = getComputedStyle(el)
  const leading = (parseFloat(style.lineHeight) || 24) + 2 * (parseFloat(style.paddingTop) || 0)
  return { left: wide - GRIP.width - 8, top: media ? media.getBoundingClientRect().top + 2 : own.top + (leading - GRIP.height) / 2 }
}
