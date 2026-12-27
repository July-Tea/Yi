/**
 * 滚动条上标什么：查找命中的位置、拖动时报的分组。
 * 各处只管交出「是什么、在哪」，画和点都由 components/scrollbars.tsx 统一做。位置在要用时才量，长文里不提前量。
 */
export interface Hit {
  /** 在哪个滚动区里，看它就知道 */
  inside: Node
  /** 离窗口顶上多远 */
  top(): number
  /** 当前停着的那一处 */
  now: boolean
  pick(): void
}

const hits = new Map<object, Hit[]>()
const groups = new Map<Element, () => string>()
const listeners = new Set<() => void>()
const tell = () => listeners.forEach((f) => f())
export const onMarks = (f: () => void) => { listeners.add(f); return () => void listeners.delete(f) }

/** 返回的函数把它撤掉。 */
export function offerHits(list: Hit[]) {
  const key = {}
  hits.set(key, list)
  tell()
  return () => { hits.delete(key); tell() }
}
/** 分了组的长列表：拖滑块时报出眼前是哪一组。 */
export function offerGroup(box: Element, now: () => string) {
  groups.set(box, now)
  return () => void groups.delete(box)
}
export const hitsIn = (box: Element) => [...hits.values()].flatMap((l) => l.filter((h) => box.contains(h.inside)))
export const groupIn = (box: Element) => groups.get(box)?.() ?? ''

const laidOut = (el: Element) => el.checkVisibility({ contentVisibilityAuto: true })

/** 屏外的段落没排版，里面的字量不得（一量就逼它排）：改量那一段，按 part 估在段里的位置。 */
export function topOf(at: Element | Range, part = 0.5): number {
  let el = at instanceof Range ? at.startContainer.parentElement : at
  if (!el) return 0
  if (at instanceof Range && laidOut(el)) {
    const r = at.getBoundingClientRect()
    if (r.height) return r.top + r.height / 2
  }
  while (!laidOut(el) && el.parentElement) el = el.parentElement
  const r = el.getBoundingClientRect()
  return r.top + r.height * part
}
