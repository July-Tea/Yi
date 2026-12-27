/** 侧边栏正在查找时，把打开的这篇里所有命中都标出来；从结果点过来的那一处更醒目。 */
import { useEffect, type RefObject } from 'react'
import { matcher, searchable, type LibraryQuery } from '@shared/library-search'
import { domHits, scrollToRange } from '@/components/find-bar'
import { cardOfRange, offerHits, topOf } from '@/lib/scroll-marks'

const ALL = 'yi-search'
const NOW = 'yi-search-now'

/** 点过来的那一段；locate 在一栏里找出它的元素 */
export interface Landing { at: number; locate(scroller: HTMLElement): Element | null }

export function SearchMarks({ root, query, landing }: { root: RefObject<HTMLElement | null>; query: LibraryQuery; landing: Landing | null }) {
  useEffect(() => {
    const el = root.current
    if (!el || !searchable(query.query)) return
    const find = matcher(query)
    let timer = 0
    let now: Range[] = []
    let picked = -1 // 从滚动条上点过去的那一处
    let unmark = () => {}
    const paint = () => {
      const ranges = domHits(el, find).map((h) => h.range!)
      const targets = landing ? [...el.querySelectorAll<HTMLElement>('[data-place]')].flatMap((s) => landing.locate(s) ?? []) : []
      now = ranges[picked] ? [ranges[picked]] : targets.flatMap((t) => ranges.find((r) => t.contains(r.startContainer)) ?? [])
      CSS.highlights.set(ALL, new Highlight(...ranges))
      const current = new Highlight(...now)
      current.priority = 1
      CSS.highlights.set(NOW, current)
      unmark()
      unmark = offerHits(ranges.map((r, i) => ({ inside: r.startContainer, now: now.includes(r), top: () => topOf(r), card: () => cardOfRange(r), pick: () => { picked = i; paint() } })))
    }
    const observer = new MutationObserver(() => { window.clearTimeout(timer); timer = window.setTimeout(paint, 120) })
    observer.observe(el, { childList: true, subtree: true, characterData: true })
    paint()
    // 很长的段落或表格里按比例估的位置可能偏出屏幕：停稳后看一眼，人没动过才补一下
    let settle = 0
    const inputs = ['wheel', 'pointerdown', 'keydown'] as const
    const hands = () => window.clearTimeout(settle)
    if (landing && performance.now() - landing.at < 1500) {
      settle = window.setTimeout(() => now.forEach(scrollToRange), 700)
      inputs.forEach((name) => window.addEventListener(name, hands, { capture: true, passive: true }))
    }
    return () => {
      window.clearTimeout(timer)
      hands()
      inputs.forEach((name) => window.removeEventListener(name, hands, true))
      observer.disconnect()
      unmark()
      CSS.highlights.delete(ALL)
      CSS.highlights.delete(NOW)
    }
  }, [root, query, landing])
  return null
}
