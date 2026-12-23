import { useCallback, useRef } from 'react'

/** 目录浮层的淡入淡出 */
export const POPOVER = { duration: 0.2, ease: [0.4, 0, 0.1, 1] } as const

const SLIDE_MS = 320
const ease = (k: number) => (k < 0.5 ? 4 * k ** 3 : 1 - (2 - 2 * k) ** 3 / 2)
/** 侧栏停稳后在 window 上发出 */
export const SLID = 'yi:slid'
let running = 0
/** 滑动时内容可以伸出面板之外 */
const PANELS: Record<string, string> = { left: 'sidebar-panel', agent: 'agent-panel' }
export const isSliding = () => running > 0

/**
 * 滑动时正文每帧都在变宽变窄、重新换行。几百段一起排会掉帧，所以把看不见的段落按原高度冻住，
 * 每帧只排眼前这几段；停稳后还原。上方的段落冻住，也让正在读的这一行不上下跳。
 */
function freeze(): () => void {
  // 编辑、翻译页的段落本来就跳过屏外排版；只有预览里标题、引文、图片这些没有
  const page = document.querySelector('[data-doc-body] [data-place="line"] .reading-column > .reading')
  const blocks = ([...(page?.children ?? [])] as HTMLElement[])
    .filter((el) => el.tagName !== 'TABLE' && !el.contains(document.activeElement)) // 表格不支持跳过渲染；正在编辑的那段冻住会丢焦点
    .filter((el) => getComputedStyle(el).contentVisibility !== 'auto') // 本来就跳过屏外排版的，浏览器记着原高度，不必再冻
    .map((el) => ({ el, r: el.getBoundingClientRect(), zoom: (el as { currentCSSZoom?: number }).currentCSSZoom ?? 1 }))
    .filter(({ r }) => r.bottom < -40 || r.top > window.innerHeight * 2)
  for (const { el, r, zoom } of blocks) { el.style.contentVisibility = 'hidden'; el.style.height = `${r.height / zoom}px` }
  return () => { for (const { el } of blocks) el.style.contentVisibility = el.style.height = '' }
}

/**
 * 侧栏开合。begin 在开始时改状态，frame 按进度 p（0 收起，1 展开）直接写样式，end 收尾。
 * 滑到一半再点，从眼下的位置往回滑。期间 <html> 上有 data-slide-<name>，供样式用。
 */
export function useSlide(name: string, open: boolean, steps: { /** 要量的尺寸在这里量：之后样式就动了，再量会多排一遍版 */ read?(open: boolean): void; begin(open: boolean, fresh: boolean): void; frame(p: number): void; end(open: boolean): void }) {
  const latest = useRef({ open, steps })
  latest.current = { open, steps }
  const run = useRef({ p: 0, to: false, raf: 0, thaw: () => {} })
  return useCallback((next: boolean) => {
    const s = run.current
    const mark = (on: boolean) => {
      document.documentElement.toggleAttribute(`data-slide-${name}`, on)
      document.getElementById(PANELS[name])?.toggleAttribute('data-sliding', on)
    }
    const fresh = !s.raf
    if (fresh) { s.to = latest.current.open; s.p = s.to ? 1 : 0 }
    if (next === s.to) return
    s.to = next
    if (fresh) { latest.current.steps.read?.(next); running++; s.thaw = freeze(); mark(true) }
    const { begin } = latest.current.steps
    begin(next, fresh)
    const finish = () => {
      s.raf = 0
      latest.current.steps.end(next)
      mark(false)
      s.thaw()
      running--
      window.dispatchEvent(new Event(SLID))
    }
    cancelAnimationFrame(s.raf)
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) return finish()
    const from = s.p
    const to = next ? 1 : 0
    const span = SLIDE_MS * Math.max(0.5, Math.abs(to - from))
    let clock = 0
    let last = 0
    const tick = (now: number) => {
      if (last) clock += Math.min(now - last, 32) // 偶尔卡一帧时接着滑，不跳过去
      last = now
      const k = Math.min(1, clock / span)
      s.p = from + (to - from) * ease(k)
      latest.current.steps.frame(s.p)
      if (k < 1) s.raf = requestAnimationFrame(tick)
      else finish()
    }
    latest.current.steps.frame(s.p)
    s.raf = requestAnimationFrame(tick)
  }, [name])
}
