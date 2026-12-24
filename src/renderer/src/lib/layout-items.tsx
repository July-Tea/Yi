import type { ReactNode } from 'react'
import { AlignCenter, AlignLeft, Captions, Columns2, Equal, ImageUpscale, Rows2, StickyNote, Text } from 'lucide-react'
import { captionOf, setCaption } from '@shared/captions'
import { sourceKind } from '@shared/source-kind'
import { besideFloat, dissolve, groupAt, imageWidth, resize, rowOf, setImageWidth } from '@shared/columns'

export interface LayoutItem { label: string; icon: ReactNode; /** 改好的全文各段 */ next: string[] }

/** 右键菜单里和排版有关的几项：预览页、编辑页、原文页共用。 */
export function layoutItems(blocks: string[], row: number): LayoutItem[] {
  if (blocks[row] === undefined) return []
  const out: LayoutItem[] = []
  const group = groupAt(blocks, row)
  if (group) {
    if (group.widths.some((w) => w !== group.widths[0])) out.push({ label: '各栏等宽', icon: <Equal />, next: resize(blocks, row, group.widths.map(() => 1)) })
    out.push({ label: '取消并排', icon: <Rows2 />, next: dissolve(blocks, row) })
  }
  if (imageWidth(blocks[row]) !== null) out.push({ label: '恢复图片大小', icon: <ImageUpscale />, next: blocks.map((b, i) => (i === row ? setImageWidth(b, null)! : b)) })
  if (['text', 'quote', 'caption', 'list'].includes(sourceKind(blocks[row]))) {
    const now = captionOf(blocks[row])
    const near = !!now || besideFloat(blocks, row) // 离图表远的正文不多出这几项
    const set = (label: string, icon: ReactNode, to: Parameters<typeof setCaption>[1]) => out.push({ label, icon, next: blocks.map((b, i) => (i === row ? setCaption(b, to) : b)) })
    if (now) set((now.kind === 'note' ? '附注' : '题注') + (now.align === 'center' ? '靠左' : '居中'), now.align === 'center' ? <AlignLeft /> : <AlignCenter />, { kind: now.kind, align: now.align === 'center' ? 'left' : 'center' })
    if (near && now?.kind !== 'caption') set('设为题注', <Captions />, { kind: 'caption', align: now?.align })
    if (near && now?.kind !== 'note') set('设为附注', <StickyNote />, { kind: 'note', align: now?.align })
    if (now) set('设为正文', <Text />, null)
  }
  return out
}
/** 选中了几段时。 */
export function rowItem(blocks: string[], rows: number[]): LayoutItem[] {
  const next = rows.length > 1 ? rowOf(blocks, rows) : null
  return next ? [{ label: '排成一行', icon: <Columns2 />, next }] : []
}
