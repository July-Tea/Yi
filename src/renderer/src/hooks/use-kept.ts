import { useRef, type ReactElement } from 'react'

/**
 * 长列表里沿用没变的那几项：依赖都没变就返回上次的元素，React 直接跳过，不必逐项比较。
 * 沿用的元素带着当时的回调，回调里要用到最新的状态时从 ref 里取。
 */
export function useKept() {
  const kept = useRef(new Map<number, { deps: unknown[]; el: ReactElement }>())
  return (slot: number, deps: unknown[], make: () => ReactElement): ReactElement => {
    const old = kept.current.get(slot)
    if (old && old.deps.length === deps.length && old.deps.every((d, n) => d === deps[n])) return old.el
    const el = make()
    kept.current.set(slot, { deps, el })
    return el
  }
}
