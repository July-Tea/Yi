/** 与预览的 Place 同一个样子 */
type Spot = { row: number; d: number; y: number; cursor: boolean; head?: boolean }

/**
 * 稿子换了内容，眼前的位置该落到新稿子的哪里：找一段没变的，让它留在原来的高度。
 * 先看屏幕上露出开头的（段落顶边量得最准），再看压着顶边的那一段；都变了，就按前面最近一段没变的推算。
 * seen 给出旧稿子第几段的顶边在屏幕上多高，不在屏幕上为 null。
 */
export function followPlace(old: string[], next: string[], top: Spot | null, seen: (row: number) => number | null): Spot | null {
  if (!top) return null
  if (top.head) return top
  const at = new Map<string, number[]>()
  next.forEach((b, i) => at.set(b, [...(at.get(b) ?? []), i]))
  /** 一样的话出现几次时，取和前后文最接近的一处 */
  let shift = 0
  const find = (row: number) => at.get(old[row])?.reduce((a, b) => (Math.abs(b - row - shift) < Math.abs(a - row - shift) ? b : a))
  // 前面增删了几段，先照上文没变、又只出现一次的那段估
  for (let k = top.row; k >= 0; k--) { const one = at.get(old[k]); if (one?.length === 1) { shift = one[0] - k; break } }
  for (let row = top.row + 1; row < old.length; row++) {
    const y = seen(row)
    if (y === null) break
    const found = find(row)
    if (found !== undefined) return { row: found, d: 0, y, cursor: false }
  }
  const same = find(top.row)
  if (same !== undefined) return { ...top, row: same }
  return { ...top, row: Math.max(0, Math.min(next.length - 1, top.row + shift)) }
}
