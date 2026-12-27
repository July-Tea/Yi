type Position = { top: number; left?: number }

/** Read the target again as lazy content lays out during the jump. */
export function scrollToLocation(el: HTMLElement, target: () => Position, arrived: () => void, instant = false, ms = 330) {
  const start = { top: el.scrollTop, left: el.scrollLeft }
  const duration = instant || matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : ms
  const inputs = ['wheel', 'pointerdown', 'touchstart'] as const
  let frame = 0
  let started: number | undefined
  let settle = 0
  const stop = () => {
    cancelAnimationFrame(frame)
    inputs.forEach((event) => el.removeEventListener(event, stop, true))
    window.removeEventListener('keydown', stop, true)
  }
  const step = (now: number) => {
    if (!el.isConnected) return stop()
    started ??= now
    const progress = duration ? Math.min(1, (now - started) / duration) : 1
    const ease = 1 - (1 - progress) ** 3
    const end = target()
    const top = Math.max(0, Math.min(el.scrollHeight - el.clientHeight, end.top))
    const left = end.left === undefined ? el.scrollLeft : Math.max(0, Math.min(el.scrollWidth - el.clientWidth, end.left))
    el.scrollTo({ top: start.top + (top - start.top) * ease, left: end.left === undefined ? left : start.left + (left - start.left) * ease, behavior: 'instant' })
    if (progress < 1 || ++settle < 3) frame = requestAnimationFrame(step)
    else { stop(); arrived() }
  }
  inputs.forEach((event) => el.addEventListener(event, stop, { capture: true, passive: true }))
  window.addEventListener('keydown', stop, true)
  if (duration) frame = requestAnimationFrame(step)
  else step(performance.now())
  return stop
}
