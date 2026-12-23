import type { ReactNode } from 'react'
import { Columns2, Equal, ImageUpscale, Rows2 } from 'lucide-react'
import { besideNext, dissolve, groupAt, imageWidth, resize, rowOf, setImageWidth } from '@shared/columns'

export interface LayoutItem { label: string; icon: ReactNode; /** 改好的全文各段 */ next: string[] }

/** 右键菜单里和排版有关的几项：预览页、编辑页、原文页共用。 */
export function layoutItems(blocks: string[], row: number): LayoutItem[] {
  if (blocks[row] === undefined) return []
  const out: LayoutItem[] = []
  const group = groupAt(blocks, row)
  if (group) {
    if (group.widths.some((w) => w !== group.widths[0])) out.push({ label: '各栏等宽', icon: <Equal />, next: resize(blocks, row, group.widths.map(() => 1)) })
    out.push({ label: '取消并排', icon: <Rows2 />, next: dissolve(blocks, row) })
  } else {
    const next = besideNext(blocks, row)
    if (next) out.push({ label: '和下一段并排', icon: <Columns2 />, next })
  }
  if (imageWidth(blocks[row]) !== null) out.push({ label: '恢复图片大小', icon: <ImageUpscale />, next: blocks.map((b, i) => (i === row ? setImageWidth(b, null)! : b)) })
  return out
}
/** 选中了几段时。 */
export function rowItem(blocks: string[], rows: number[]): LayoutItem[] {
  const next = rows.length > 1 ? rowOf(blocks, rows) : null
  return next ? [{ label: '排成一行', icon: <Columns2 />, next }] : []
}
