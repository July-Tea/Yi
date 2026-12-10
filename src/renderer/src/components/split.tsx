/** 双栏（编辑 / 对照）共用：可拖动并记忆的中缝，以及「拖选只选当前这一栏」。 */
import { useEffect, useState } from 'react'

const KEY = 'yi.split'
const GUTTER = '3rem' // 左侧段号栏，不参与比例
const clamp = (r: number) => Math.min(0.75, Math.max(0.25, r))

export function useSplit() {
  const [ratio, setRatio] = useState(() => clamp(Number(localStorage.getItem(KEY)) || 0.5))
  useEffect(() => localStorage.setItem(KEY, String(ratio)), [ratio])
  return {
    ratio,
    setRatio: (r: number) => setRatio(clamp(r)),
    /** 逐行对齐时每行的列：段号 | 左 | 右 */
    rows: { gridTemplateColumns: `${GUTTER} minmax(0,${ratio}fr) minmax(0,${1 - ratio}fr)` },
    /** 两栏独立滚动时：左（含段号）| 右 */
    columns: { gridTemplateColumns: `calc(${GUTTER} + (100% - ${GUTTER}) * ${ratio}) minmax(0,1fr)` }
  }
}

export function SplitHandle({ split }: { split: ReturnType<typeof useSplit> }) {
  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label="拖动调整两栏宽度（双击复位）"
      className="group/split absolute inset-y-0 z-10 flex w-2.5 -translate-x-1/2 cursor-col-resize justify-center select-none"
      style={{ left: `calc(${GUTTER} + (100% - ${GUTTER}) * ${split.ratio})` }}
      onPointerDown={(e) => { e.preventDefault(); e.currentTarget.setPointerCapture(e.pointerId) }}
      onPointerMove={(e) => {
        if (!e.currentTarget.hasPointerCapture(e.pointerId)) return
        const box = e.currentTarget.parentElement!.getBoundingClientRect()
        const gutter = 3 * parseFloat(getComputedStyle(document.documentElement).fontSize)
        split.setRatio((e.clientX - box.left - gutter) / (box.width - gutter))
      }}
      onDoubleClick={() => split.setRatio(0.5)}
    >
      <span className="bg-foreground/30 w-px opacity-0 transition-opacity group-hover/split:opacity-100 group-active/split:opacity-100" />
    </div>
  )
}

/**
 * 在某一栏按下鼠标后，另一栏暂时不可选：跨段拖选只会囊括当前这一栏。
 * 挂在两栏的公共父节点上；栏用 data-col="a" / "b" 标记。
 */
export const columnSelect = {
  onMouseDownCapture: (e: React.MouseEvent<HTMLElement>) => {
    const col = (e.target as Element).closest<HTMLElement>('[data-col]')?.dataset.col
    if (col) e.currentTarget.dataset.selecting = col
  }
}
