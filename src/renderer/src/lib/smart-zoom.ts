/**
 * 触控板「智能缩放」（双指轻点两下）。系统手势由主进程转来；页面里收到的同一手势是一个
 * 位移为零的 ctrl 滚轮事件，留作后备。两条路合成一次，派发给指针下的元素。
 */
export const SMART_ZOOM = 'yi-smartzoom'

let x = 0
let y = 0
let last = -Infinity
let lastNative = -Infinity
let lastFallback = -Infinity
let pinched = -Infinity
let pending = 0

function fire() {
  window.clearTimeout(pending)
  if (performance.now() - last < 300) return false
  last = performance.now()
  document.elementFromPoint(x, y)?.dispatchEvent(new CustomEvent(SMART_ZOOM, { bubbles: true, detail: { x, y } }))
  return true
}

window.addEventListener('pointermove', (e) => { x = e.clientX; y = e.clientY }, true)
window.addEventListener('wheel', (e) => {
  if (!e.ctrlKey) return
  window.clearTimeout(pending)
  if (e.deltaX || e.deltaY) { pinched = performance.now(); return }
  // 捏合中途也可能出现零位移：等一下，确认前后没有捏合
  const now = performance.now()
  if (now - pinched < 300 || now - lastNative < 850) return
  x = e.clientX; y = e.clientY
  pending = window.setTimeout(() => { if (fire()) lastFallback = performance.now() }, 55)
}, { capture: true, passive: true })
window.yi.app.onSmartZoom(() => {
  window.clearTimeout(pending)
  lastNative = performance.now()
  if (lastNative - lastFallback >= 400) fire()
})
