/** 记住每篇文档每个页面读到哪了：按「视口顶上是第几个块、露出到块内什么位置」记，不按像素。 */
import { useEffect, type RefObject } from 'react'

const KEY = 'yi.positions'
const LIMIT = 200
const ANCHORS = '[data-pos], [data-src], [data-line], [data-page]'
type Position = { i: number; d: number }

const readAll = (): Record<string, Position> => {
  try { return JSON.parse(localStorage.getItem(KEY) ?? '{}') } catch { return {} }
}

function save(key: string, value: Position | null) {
  const all = readAll()
  delete all[key] // 重新插入：最近读的排在后面，超额时丢最早的
  if (value) all[key] = value
  localStorage.setItem(KEY, JSON.stringify(Object.fromEntries(Object.entries(all).slice(-LIMIT))))
}

export function useReadingPosition(ref: RefObject<HTMLElement | null>, key: string | undefined) {
  useEffect(() => {
    const el = ref.current
    if (!el || !key) return
    const saved = readAll()[key]
    let restoring = !!saved
    let timer = 0
    let frame = 0

    const current = (): Position | null => {
      if (el.scrollTop < 8) return null
      const top = el.getBoundingClientRect().top
      const list = el.querySelectorAll(ANCHORS)
      for (let i = 0; i < list.length; i++) {
        const box = list[i].getBoundingClientRect()
        if (box.height && box.bottom > top + 1) return { i, d: (top - box.top) / box.height }
      }
      return null
    }
    // 滚动时只做标记；遍历所有块、读版面放到停手之后，长文档滚动才不掉帧
    let dirty = false
    const flush = () => {
      window.clearTimeout(timer)
      timer = 0
      if (dirty) save(key, current())
      dirty = false
    }
    const onScroll = () => {
      if (restoring) return
      dirty = true
      window.clearTimeout(timer)
      timer = window.setTimeout(flush, 300)
    }

    // 内容是陆续出来的（译文、PDF、图片）：出现了就对准，短时间内版面变化时再对准；人一动手就停
    const stop = () => { restoring = false; cancelAnimationFrame(frame) }
    if (saved) {
      const started = performance.now()
      let found = 0
      const align = () => {
        const target = el.querySelectorAll(ANCHORS)[saved.i]
        const now = performance.now()
        if (target) {
          found ||= now
          const box = target.getBoundingClientRect()
          el.scrollTop += box.top - el.getBoundingClientRect().top + saved.d * box.height
        }
        if ((found && now - found > 500) || now - started > 4000) return stop()
        frame = requestAnimationFrame(align)
      }
      frame = requestAnimationFrame(align)
    }
    const inputs = ['wheel', 'pointerdown', 'keydown'] as const
    inputs.forEach((name) => window.addEventListener(name, stop, { capture: true, passive: true }))
    el.addEventListener('scroll', onScroll, { passive: true })
    return () => {
      stop()
      flush()
      inputs.forEach((name) => window.removeEventListener(name, stop, { capture: true }))
      el.removeEventListener('scroll', onScroll)
    }
  }, [ref, key])
}
