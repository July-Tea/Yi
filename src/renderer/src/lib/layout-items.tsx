import type { ReactNode } from 'react'
import { AlignCenter, AlignEndHorizontal, AlignCenterHorizontal, AlignLeft, AlignRight, AlignStartHorizontal, ArrowDown, ArrowLeft, ArrowRight, ArrowUp, Captions, Columns2, Copy, CornerRightDown, Equal, Heading1, Heading2, Heading3, ImageUpscale, List, ListOrdered, Move, Pilcrow, Quote, Rows2, Scaling, StickyNote, Text, Trash2, Type } from 'lucide-react'
import { captionOf, setCaption, setTextAlign, textAlign } from '@shared/captions'
import { widgetOf } from '@shared/widget'
import { sourceKind } from '@shared/source-kind'
import { besideFloat, dissolve, duplicateRows, groupAt, imageLook, imageWidth, isImage, moveTo, removeRows, resize, rowOf, sectionOf, setImageLook, setImageWidth, setValign, shift, shiftColumn, unitOf } from '@shared/columns'
import { kindOf, turnInto, type BlockKind } from '@shared/note-blocks'
import type { MenuItem } from '@/components/menu-groups'

export interface LayoutItem { label: string; icon?: ReactNode; keys?: string; danger?: boolean; on?: boolean; /** 改好的全文各段 */ next?: string[]; /** 二级菜单 */ items?: LayoutItem[][] }
export const toMenu = (list: LayoutItem[], apply: (next: string[]) => void): MenuItem[] =>
  list.map(({ next, items, ...x }) => ({ ...x, ...(next && { run: () => apply(next) }), ...(items && { items: items.map((g) => toMenu(g, apply)) }) }))

const KINDS: [BlockKind, string, ReactNode][] = [
  ['text', '正文', <Pilcrow />], ['h1', '一级标题', <Heading1 />], ['h2', '二级标题', <Heading2 />], ['h3', '三级标题', <Heading3 />],
  ['bullet', '列表', <List />], ['ordered', '编号列表', <ListOrdered />], ['quote', '引用', <Quote />]
]
const can = (label: string, icon: ReactNode, next: string[] | null, more: Partial<LayoutItem> = {}): LayoutItem[] => (next ? [{ label, icon, next, ...more }] : [])
const moves = (blocks: string[], rows: number[], what = '', keys = false): LayoutItem[] => [
  ...can(`${what}上移`, <ArrowUp />, shift(blocks, rows, -1), keys ? { keys: '⌥↑' } : {}),
  ...can(`${what}下移`, <ArrowDown />, shift(blocks, rows, 1), keys ? { keys: '⌥↓' } : {})
]

/** 右键菜单里和排版有关的几项：预览页、编辑页、原文页、笔记共用。notes 是笔记里才有的：换成标题、列表，复制、删除整段。 */
export function layoutItems(blocks: string[], row: number, notes = false): LayoutItem[] {
  const block = blocks[row]
  if (block === undefined) return []
  const out: LayoutItem[] = []
  const change = (next: string | null) => blocks.map((b, i) => (i === row ? next ?? b : b))
  const group = groupAt(blocks, row)
  if (group) {
    if (group.widths.some((w) => w !== group.widths[0])) out.push({ label: '各栏等宽', icon: <Equal />, next: resize(blocks, row, group.widths.map(() => 1)) })
    out.push({ label: '取消并排', icon: <Rows2 />, next: dissolve(blocks, row) })
    const now = group.valign ?? 'top'
    out.push({ label: '这一栏', icon: <Columns2 />, items: [
      [...can('往左换', <ArrowLeft />, shiftColumn(blocks, row, -1)), ...can('往右换', <ArrowRight />, shiftColumn(blocks, row, 1)), ...can('移到并排外面', <CornerRightDown />, moveTo(blocks, unitOf(blocks, row), row, 'after'))],
      ([['top', '各栏顶端对齐', <AlignStartHorizontal />], ['middle', '各栏上下居中', <AlignCenterHorizontal />], ['bottom', '各栏底端对齐', <AlignEndHorizontal />]] as const).map(([v, label, icon]) => ({ label, icon, on: now === v, next: setValign(blocks, row, v) }))
    ] })
  }
  if (isImage(block)) {
    const look = imageLook(block)
    if (imageWidth(block) !== null) out.push({ label: '恢复图片大小', icon: <ImageUpscale />, next: change(setImageWidth(block, null)) })
    out.push({ label: '大小和位置', icon: <Scaling />, items: [
      ([['left', '图片靠左', <AlignLeft />], ['center', '图片居中', <AlignCenter />], ['right', '图片靠右', <AlignRight />]] as const).map(([align, label, icon]) => ({ label, icon, on: look.align === align, next: change(setImageLook(block, { align, ...(align !== 'center' && look.width === null ? { width: 60 } : {}) })) })),
      [25, 50, 75, 100].map((width) => ({ label: `宽 ${width}%`, on: look.width === width, next: change(setImageLook(block, { width })) }))
    ] })
  }
  const kind = widgetOf(block) ? 'widget' : sourceKind(block)
  if (['text', 'quote', 'caption', 'list'].includes(kind)) {
    const now = captionOf(block)
    const near = !!now || besideFloat(blocks, row) // 离图表远的正文不多出这几项
    const set = (label: string, icon: ReactNode, to: Parameters<typeof setCaption>[1]) => out.push({ label, icon, next: change(setCaption(block, to)) })
    if (now) set((now.kind === 'note' ? '附注' : '题注') + (now.align === 'center' ? '靠左' : '居中'), now.align === 'center' ? <AlignLeft /> : <AlignCenter />, { kind: now.kind, align: now.align === 'center' ? 'left' : 'center' })
    if (near && now?.kind !== 'caption') set('设为题注', <Captions />, { kind: 'caption', align: now?.align })
    if (near && now?.kind !== 'note') set('设为附注', <StickyNote />, { kind: 'note', align: now?.align })
    if (now) set('设为正文', <Text />, null)
  }
  const own = notes ? kindOf(block) : null
  if ((kind === 'text' || (notes && /^h\d$/.test(own ?? ''))) && !captionOf(block)) {
    const now = textAlign(block)
    out.push({ label: '文字对齐', icon: <AlignLeft />, items: [([['left', '文字靠左', <AlignLeft />], ['center', '文字居中', <AlignCenter />], ['right', '文字靠右', <AlignRight />]] as const).map(([align, label, icon]) => ({ label, icon, on: now === align, next: change(setTextAlign(block, align)) }))] })
  }
  if (own) out.push({ label: '转成', icon: <Type />, items: [KINDS.map(([to, label, icon]) => ({ label, icon, on: own === to, next: change(turnInto(block, to)) }))] })
  const unit = unitOf(blocks, row)
  const section = notes ? sectionOf(blocks, row) : [row]
  out.push({ label: '移动', icon: <Move />, items: [moves(blocks, section.length > 1 ? section : unit, section.length > 1 ? '整节' : '', notes), section.length > 1 ? moves(blocks, [row], '只把标题') : []] })
  if (notes) out.push({ label: '复制一份', icon: <Copy />, keys: '⌘D', next: duplicateRows(blocks, unit) })
  return out
}
/** 选中了几段时。 */
export function rowItem(blocks: string[], rows: number[], notes = false): LayoutItem[] {
  if (rows.length < 2) return []
  const next = rowOf(blocks, rows, notes)
  return [
    ...can('排成一行', <Columns2 />, next),
    ...(notes ? [
      { label: '移动', icon: <Move />, items: [moves(blocks, rows, '', true)] },
      { label: '都转成', icon: <Type />, items: [KINDS.map(([to, label, icon]) => ({ label, icon, next: blocks.map((b, i) => (rows.includes(i) && kindOf(b) ? turnInto(b, to) : b)) }))] },
      { label: '复制一份', icon: <Copy />, keys: '⌘D', next: duplicateRows(blocks, rows) },
      { label: '删除这几段', icon: <Trash2 />, danger: true, next: removeRows(blocks, rows) }
    ] : [])
  ]
}
