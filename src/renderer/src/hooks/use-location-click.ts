import { useCallback, useEffect, useRef, type MouseEvent } from 'react'

/** Leave native selection intact and ignore a second click before visiting the other pane. */
export function useLocationClick() {
  const pending = useRef(0)
  const down = useRef<{ x: number; y: number } | null>(null)
  const cancel = useCallback(() => window.clearTimeout(pending.current), [])
  useEffect(() => () => cancel(), [cancel])
  return {
    onPointerDownCapture(e: React.PointerEvent) {
      cancel()
      down.current = { x: e.clientX, y: e.clientY }
    },
    onDoubleClickCapture: cancel,
    schedule(e: MouseEvent, visit: () => void) {
      if (e.detail !== 1 || e.shiftKey || e.ctrlKey || e.metaKey || e.altKey || (e.target as Element).closest('a,button,input,textarea,select')) return
      if (down.current && Math.hypot(e.clientX - down.current.x, e.clientY - down.current.y) > 4) return
      if (window.getSelection()?.isCollapsed === false) return
      cancel()
      pending.current = window.setTimeout(() => {
        if (window.getSelection()?.isCollapsed !== false) visit()
      }, 480)
    },
    cancel
  }
}
