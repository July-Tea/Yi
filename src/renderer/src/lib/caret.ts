import { sourceOffset, visibleOffset } from '@shared/source-offset'

/** 源码段落（单个文本节点的 pre）里的光标几何。 */
const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v))

/** 屏幕像素：放大阅读时要乘上倍率，才能和 getBoundingClientRect 对得上。 */
export const lineHeight = (el: Element) => (parseFloat(getComputedStyle(el).lineHeight) || 22) * ((el as { currentCSSZoom?: number }).currentCSSZoom ?? 1)

/** 坐标 → 段内偏移；点在段落上方 / 下方分别算段首 / 段尾。 */
export function offsetAt(pre: HTMLElement, x: number, y: number): number {
  const box = pre.getBoundingClientRect()
  const length = pre.textContent?.length ?? 0
  if (y < box.top) return 0
  if (y > box.bottom) return length
  const hit = document.caretRangeFromPoint(clamp(x, box.left + 1, box.right - 1), y)
  if (hit && hit.startContainer !== pre && pre.contains(hit.startContainer)) return hit.startOffset
  return x < box.left + box.width / 2 ? 0 : length
}

export function caretRect(pre: HTMLElement, off: number): DOMRect {
  const node = pre.firstChild
  const text = node?.textContent ?? ''
  const range = document.createRange()
  if (!node) return pre.getBoundingClientRect()
  // 折叠的 range 在换行处可能没有矩形，改量相邻的字符
  const edge = (from: number, right: boolean) => {
    range.setStart(node, from)
    range.setEnd(node, from + 1)
    const r = range.getClientRects()[0]
    return r && new DOMRect(right ? r.right : r.left, r.top, 0, r.height)
  }
  const found = off < text.length && text[off] !== '\n' ? edge(off, false) : off > 0 && text[off - 1] !== '\n' ? edge(off - 1, true) : off < text.length ? edge(off, false) : undefined
  return found ?? pre.getBoundingClientRect()
}

/** 渲染文字上的点击位置 → 源码光标。 */
export function renderedOffset(el: HTMLElement, source: string, x: number, y: number): number {
  const hit = document.caretRangeFromPoint(x, y)
  const box = el.getBoundingClientRect()
  if (!hit || !el.contains(hit.startContainer)) return y < box.top + box.height / 2 ? 0 : source.length
  const visible = (set: (r: Range) => void) => {
    const r = document.createRange()
    r.selectNodeContents(el)
    set(r)
    const part = r.cloneContents()
    part.querySelectorAll('.katex').forEach((k) => k.remove())
    part.querySelectorAll('br').forEach((br) => br.replaceWith('\n'))
    return part.textContent ?? ''
  }
  const before = visible((r) => r.setEnd(hit.startContainer, hit.startOffset))
  const at = sourceOffset(source, before, visible((r) => r.setStart(hit.startContainer, hit.startOffset)), 'end')
  // 点在词首、行首：光标落在空白后面
  return before.trim() && /\s$/.test(before) ? at + /^\s*/.exec(source.slice(at))![0].length : at
}

/** 源码光标对应的预览文字高度，按视觉换行取坐标。 */
export function renderedCaretY(el: HTMLElement, source: string, caret: number): number {
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT, {
    acceptNode: (node) => node.parentElement?.closest('.katex') ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT
  })
  const nodes: Text[] = []
  for (let node = walker.nextNode(); node; node = walker.nextNode()) nodes.push(node as Text)
  let offset = visibleOffset(source, nodes.map((node) => node.data).join(''), caret)
  if (offset !== undefined) {
    for (const node of nodes) {
      if (offset < node.length) {
        const range = document.createRange()
        const length = (node.data.codePointAt(offset) ?? 0) > 0xffff ? 2 : 1
        range.setStart(node, offset)
        range.setEnd(node, offset + length)
        const rect = range.getBoundingClientRect()
        if (rect.height) return rect.top + rect.height / 2
        break
      }
      offset -= node.length
    }
  }
  const rect = el.getBoundingClientRect()
  return rect.top + rect.height / 2
}

export function scrollerOf(el: Element | null): HTMLElement | null {
  let box = el instanceof HTMLElement ? el : null
  while (box && !(box.scrollHeight > box.clientHeight && /auto|scroll/.test(getComputedStyle(box).overflowY))) box = box.parentElement
  return box
}

/** 让段内某处露出来（只在看不见时滚动）。 */
export function showCaret(pre: HTMLElement, off: number) {
  const box = scrollerOf(pre)
  if (!box) return
  const outer = box.getBoundingClientRect()
  if (pre.getBoundingClientRect().bottom < outer.top || pre.getBoundingClientRect().top > outer.bottom) pre.scrollIntoView({ block: 'nearest' }) // 屏外段落先排版
  const r = caretRect(pre, off)
  if (r.top < outer.top + 8) box.scrollTop -= outer.top + 8 - r.top
  else if (r.bottom > outer.bottom - 8) box.scrollTop += r.bottom - outer.bottom + 8
}

/** 按字或按词走一步的落点；到头返回 null（该换段了）。 */
export function stepOffset(text: string, off: number, dir: -1 | 1, unit: 'grapheme' | 'word'): number | null {
  if (dir < 0 ? off <= 0 : off >= text.length) return null
  const segments = [...new Intl.Segmenter(undefined, { granularity: unit }).segment(text)]
  const stops = segments.filter((s) => unit === 'grapheme' || s.isWordLike).map((s) => (dir < 0 ? s.index : s.index + s.segment.length))
  return dir < 0 ? (stops.filter((s) => s < off).pop() ?? 0) : (stops.find((s) => s > off) ?? text.length)
}
