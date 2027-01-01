/** 右键表格的一格能做的：预览以外的几页都用这一份。改不了的不列。 */
import { AlignCenter, AlignLeft, AlignRight, ArrowDownToLine, ArrowDownAZ, ArrowLeftToLine, ArrowRightToLine, ArrowUpAZ, ArrowUpToLine, Bold, Columns3, Copy, Grid3x3, MoveDown, MoveLeft, MoveRight, MoveUp, Rows3, TableCellsMerge, TableCellsSplit, TableProperties, Trash2 } from 'lucide-react'
import type { ReactNode } from 'react'
import { alignColumn, columnAligns, duplicateRow, insertColumn, insertRow, layoutOf, mergeAt, mergeCells, moveColumn, moveRow, pipeGrid, removeColumn, removeRow, setLayout, setLooks, shownLayout, sortRows, splitCell } from '@shared/table-layout'
import type { MenuItem } from '@/components/menu-groups'

export function tableItems(text: string, n: number, count: number, head: boolean, put: (next: string) => void): MenuItem[][] {
  const grid = pipeGrid(text)
  if (!grid || count !== grid.length * grid[0].length) return []
  const [r, c] = [Math.floor(n / grid[0].length), n % grid[0].length]
  const edit = (label: string, icon: ReactNode, next: string | null, more: Partial<MenuItem> = {}): MenuItem[] => (next === null || next === text ? [] : [{ label, icon, run: () => put(next), ...more }])
  const look = shownLayout(text)
  const own = mergeAt(look, r, c)
  const align = columnAligns(text)[c]
  const to = (label: string, icon: ReactNode, value: 'left' | 'center' | 'right'): MenuItem => ({ label, icon, on: align === value, run: () => { const next = alignColumn(text, c, align === value ? null : value); if (next) put(next) } })
  const heads = look?.header ?? 1
  return [
    [
      ...edit('在上方加一行', <ArrowUpToLine />, insertRow(text, r)),
      ...edit('在下方加一行', <ArrowDownToLine />, insertRow(text, r + own.rows)),
      ...edit('在左边加一列', <ArrowLeftToLine />, insertColumn(text, c)),
      ...edit('在右边加一列', <ArrowRightToLine />, insertColumn(text, c + own.cols))
    ], [
      { label: '这一行', icon: <Rows3 />, items: [[
        ...edit('上移一行', <MoveUp />, moveRow(text, r, -1)), ...edit('下移一行', <MoveDown />, moveRow(text, r, 1)), ...edit('复制这一行', <Copy />, duplicateRow(text, r))
      ]] },
      { label: '这一列', icon: <Columns3 />, items: [
        [to('左对齐', <AlignLeft />, 'left'), to('居中对齐', <AlignCenter />, 'center'), to('右对齐', <AlignRight />, 'right')],
        [...edit('左移一列', <MoveLeft />, moveColumn(text, c, -1)), ...edit('右移一列', <MoveRight />, moveColumn(text, c, 1))],
        [...edit('升序排列', <ArrowDownAZ />, sortRows(text, c, 1)), ...edit('降序排列', <ArrowUpAZ />, sortRows(text, c, -1))]
      ] },
      { label: '整张表', icon: <TableProperties />, items: [[
        ...(r + 1 < grid.length && r + 1 !== heads ? edit(`前 ${r + 1} 行作表头`, <Rows3 />, setLayout(text, { ...(look ?? { merges: [] }), header: r + 1 })) : []),
        ...(layoutOf(text)?.widths ? edit('列宽按内容排', <Columns3 />, setLooks(text, { widths: [] })) : [])
      ]] }
    ], [
      ...edit('与右边的格子合并', <TableCellsMerge />, mergeCells(text, r, c, 0, 1)),
      ...edit('与下面的格子合并', <TableCellsMerge />, mergeCells(text, r, c, 1, 0)),
      ...(own.rows * own.cols > 1 ? edit('拆分单元格', <TableCellsSplit />, splitCell(text, r, c)) : []),
      ...edit(look?.lines ? '改成三线表' : '显示网格线', <Grid3x3 />, setLooks(text, look?.lines ? { lines: null, rules: [], parts: [] } : { lines: 'grid' })),
      ...(head ? edit(look?.bold ? '表头不加粗' : '表头加粗', <Bold />, setLooks(text, { bold: !look?.bold })) : [])
    ], [
      ...edit('删除这一行', <Trash2 />, removeRow(text, r), { danger: true }),
      ...edit('删除这一列', <Trash2 />, removeColumn(text, c), { danger: true })
    ]
  ]
}
