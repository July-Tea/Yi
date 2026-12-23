import { startTransition, useCallback, useEffect, useState } from 'react'

const FIRST = 20 // 一屏放得下的段数还有富余
const STEP = 90

/**
 * 长列表分批渲染：第一帧只出 at 附近的，其余由近到远一批批补上，中间随时让位给输入。
 * 返回第 i 项现在要不要渲染。now 为真（要立刻定位到某一项）时一次出完。
 */
export function useGradual(count: number, at: number, now: boolean): (i: number) => boolean {
  const [reach, setReach] = useState(FIRST)
  const done = now || Math.max(at, count - at) <= reach
  useEffect(() => {
    if (done) { setReach(Infinity); return } // 出完一次就不再收回
    const timer = window.setTimeout(() => startTransition(() => setReach((r) => r + STEP)), 0)
    return () => window.clearTimeout(timer)
  }, [done, reach])
  return useCallback((i) => done || Math.abs(i - at) <= reach, [done, at, reach])
}
