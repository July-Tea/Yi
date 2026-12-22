/**
 * 三个侧栏（文档库、Agent、目录）开合共用的滑动。
 * 排版只在开合那一刻变一次，之后只动 transform，由合成线程完成，长文档不会逐帧重排。
 */
export const SLIDE_MS = 200
export const SLIDE_CURVE = [0.32, 0.72, 0, 1] as const

export const reducedMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches

/** 从偏移 from 滑到 to（像素）。系统开了「减弱动态效果」时返回 null，调用方直接收尾。 */
export const slide = (el: HTMLElement | null, from: number, to = 0) =>
  !el || reducedMotion() ? null : el.animate([{ transform: `translateX(${from}px)` }, { transform: `translateX(${to}px)` }], { duration: SLIDE_MS, easing: `cubic-bezier(${SLIDE_CURVE.join(',')})` })
