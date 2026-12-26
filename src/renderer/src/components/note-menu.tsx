/** 笔记里的右键菜单，和预览页一个样：指针下是图、表格、公式还是文字，就给哪几项。 */
import { useRef, useState, type ReactElement, type ReactNode, type RefObject } from 'react'
import type { EditorView } from '@codemirror/view'
import { ArrowDownToLine, ArrowLeftToLine, ArrowRightToLine, ArrowUpToLine, Bold, ClipboardPaste, Code, Copy, FolderSearch, Grid3x3, Image, ImageUpscale, Scissors, Sigma, Table, TableCellsMerge, TableCellsSplit, Trash2, ZoomIn } from 'lucide-react'
import { toast } from 'sonner'
import { imageWidth, isImage, setImageWidth } from '@shared/columns'
import { insertColumn, insertRow, mergeAt, mergeCells, pipeGrid, removeColumn, removeRow, setLooks, shownLayout, splitCell } from '@shared/table-layout'
import { blockAt } from '@/components/note-block'
import { ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuSeparator, ContextMenuTrigger } from '@/components/ui/context-menu'
import { assetPath, copyTable } from '@/components/text-menu'
import { copyText, pasted } from '@/lib/copy'
import { insertMath, insertTable, pickImages, takePaste } from '@/lib/note-insert'
import { cellIndex } from '@/lib/tables'

type Item = { label: string; icon: ReactNode; run(): unknown; danger?: boolean }

export const insertItems = (view: () => EditorView | null, docId: string): Item[] => {
  const on = (run: (view: EditorView, docId: string) => void) => () => { const v = view(); if (v) run(v, docId) }
  return [
    { label: '图片…', icon: <Image />, run: on(pickImages) },
    { label: '表格', icon: <Table />, run: on(insertTable) },
    { label: '公式', icon: <Sigma />, run: on(insertMath) }
  ]
}

export function NoteMenu({ docId, view, onView, children }: { docId: string; view: RefObject<EditorView | null>; onView(src: string): void; children: ReactElement }) {
  const [groups, setGroups] = useState<Item[][]>([])
  const chosen = useRef<Item | null>(null)
  /** 右键时正在改的那一格 */
  const cell = useRef<{ el: HTMLElement; range: Range | null } | null>(null)
  const copy = (text: string) => copyText(docId, text).catch(() => void toast.error('复制失败'))

  const paste = async () => {
    const v = view.current
    if (!v) return
    try {
      let [text, html] = ['', '']
      const files: File[] = []
      for (const item of await navigator.clipboard.read()) {
        for (const type of item.types) {
          const blob = await item.getType(type)
          if (type === 'text/plain') text = await blob.text()
          else if (type === 'text/html') html = await blob.text()
          else if (type.startsWith('image/')) files.push(new File([blob], 'image', { type }))
        }
      }
      text = pasted(docId, text.replace(/\r\n?/g, '\n'))
      if (cell.current?.el.isConnected) document.execCommand('insertText', false, text)
      else if (!takePaste(v, docId, { text, html, files }) && text) { v.dispatch(v.state.replaceSelection(text), { scrollIntoView: true, userEvent: 'input.paste' }); v.focus() }
    } catch { toast.error('无法读取剪贴板') }
  }
  const command = (name: 'copy' | 'cut') => () => { if (!document.execCommand(name)) toast.error('复制失败') }

  const collect = (el: Element, x: number, y: number): Item[][] => {
    const v = view.current
    if (!v) return []
    const pasteItem: Item = { label: '粘贴', icon: <ClipboardPaste />, run: paste }
    const picked: Item[] = [{ label: '剪切', icon: <Scissors />, run: command('cut') }, { label: '复制', icon: <Copy />, run: command('copy') }, pasteItem]
    const out: Item[][] = []
    if (cell.current?.range?.toString()) out.push(picked)
    const img = el instanceof HTMLImageElement && el.naturalWidth ? el : null
    const path = img && assetPath(img, docId)
    if (img) out.push([
      { label: '放大查看', icon: <ZoomIn />, run: () => onView(img.currentSrc || img.src) },
      { label: '复制图片', icon: <Copy />, run: () => window.yi.images.copyAt(x, y).catch(() => void toast.error('复制失败')) },
      ...(path ? [{ label: '在访达中显示图片', icon: <FolderSearch />, run: () => window.yi.images.reveal(docId, path).catch(() => void toast.error('找不到这张图片')) }] : [])
    ])
    const block = blockAt(el)
    if (!block) {
      if (!img) out.push(v.state.selection.main.empty ? [pasteItem] : picked)
      out.push(insertItems(() => view.current, docId).map((x) => ({ ...x, label: '插入' + x.label })))
      return out
    }
    const { api, dom } = block
    const { text } = api
    /** 改完的样子；改不了的不列 */
    const edit = (label: string, icon: ReactNode, next: string | null, danger?: boolean): Item[] => (next === null || next === text ? [] : [{ label, icon, danger, run: () => { if (!api.replace(next)) toast.info('这里刚被改过，请重试') } }])
    if (isImage(text) && imageWidth(text) !== null) out.push(edit('恢复原来的大小', <ImageUpscale />, setImageWidth(text, null)))
    const tex = !img && el.closest('.katex')?.querySelector('annotation[encoding="application/x-tex"]')?.textContent
    if (tex) out.push([{ label: '复制 LaTeX', icon: <Sigma />, run: () => copy(tex) }])
    const table = el.closest<HTMLTableElement>('table')
    if (table) {
      if (cell.current && !cell.current.range?.toString()) out.push([pasteItem])
      out.push([
        { label: '复制表格', icon: <Table />, run: () => copyTable(table) },
        { label: '复制为 Markdown 表格', icon: <Copy />, run: () => copy(text) }
      ])
      const td = el.closest<HTMLElement>('[data-cell]')
      const grid = pipeGrid(text)
      const at = td && cellIndex(dom, td)
      if (grid && at && at.count === grid.length * grid[0].length) {
        const [r, c] = [Math.floor(at.n / grid[0].length), at.n % grid[0].length]
        const look = shownLayout(text)
        const own = mergeAt(look, r, c)
        out.push([
          ...edit('在上方加一行', <ArrowUpToLine />, insertRow(text, r)),
          ...edit('在下方加一行', <ArrowDownToLine />, insertRow(text, r + own.rows)),
          ...edit('在左边加一列', <ArrowLeftToLine />, insertColumn(text, c)),
          ...edit('在右边加一列', <ArrowRightToLine />, insertColumn(text, c + own.cols))
        ], [
          ...edit('与右边的格子合并', <TableCellsMerge />, mergeCells(text, r, c, 0, 1)),
          ...edit('与下面的格子合并', <TableCellsMerge />, mergeCells(text, r, c, 1, 0)),
          ...(own.rows * own.cols > 1 ? edit('拆分单元格', <TableCellsSplit />, splitCell(text, r, c)) : []),
          ...edit(look?.lines ? '改成三线表' : '显示网格线', <Grid3x3 />, setLooks(text, look?.lines ? { lines: null, rules: [] } : { lines: 'grid' })),
          ...(td!.tagName === 'TH' ? edit(look?.bold ? '表头不加粗' : '表头加粗', <Bold />, setLooks(text, { bold: !look?.bold })) : [])
        ], [
          ...edit('删除这一行', <Trash2 />, removeRow(text, r), true),
          ...edit('删除这一列', <Trash2 />, removeColumn(text, c), true)
        ])
      }
    }
    const kind = table ? '表格' : img ? '图片' : tex ? '公式' : '这一块'
    out.push([{ label: '编辑源码', icon: <Code />, run: () => api.source() }, { label: `删除${kind}`, icon: <Trash2 />, run: () => api.remove(), danger: true }])
    return out
  }

  return (
    <ContextMenu>
      <ContextMenuTrigger asChild onContextMenu={(e: React.MouseEvent) => {
        const el = e.target as Element
        const v = view.current
        if (!v?.dom.contains(el)) return e.preventDefault()
        const box = el.closest<HTMLElement>('.yi-cell')
        const native = window.getSelection()
        cell.current = box ? { el: box, range: native?.rangeCount && box.contains(native.anchorNode) ? native.getRangeAt(0).cloneRange() : null } : null
        if (!box && !blockAt(el)) {
          // macOS 会顺手选中指针下的词：没点在选区里就只把光标放过去
          const { from, to } = v.state.selection.main
          const at = v.posAtCoords({ x: e.clientX, y: e.clientY })
          if (at !== null && (at < from || at > to || from === to)) v.dispatch({ selection: { anchor: at } })
        }
        chosen.current = null
        const next = collect(el, e.clientX, e.clientY).filter((g) => g.length)
        if (!next.length) return e.preventDefault()
        setGroups(next)
      }}>{children}</ContextMenuTrigger>
      <ContextMenuContent className="min-w-44 data-[state=closed]:animate-none" onCloseAutoFocus={(e) => {
        e.preventDefault()
        const item = chosen.current
        chosen.current = null
        const held = cell.current
        if (held?.el.isConnected) {
          held.el.focus({ preventScroll: true })
          if (held.range?.startContainer.isConnected) { const s = window.getSelection(); s?.removeAllRanges(); s?.addRange(held.range) }
        } else if (item) view.current?.contentDOM.focus({ preventScroll: true })
        void item?.run()
      }}>
        {groups.map((group, g) => [
          g > 0 && <ContextMenuSeparator key={`line-${g}`} />,
          ...group.map((item) => <ContextMenuItem key={item.label} variant={item.danger ? 'destructive' : 'default'} onSelect={() => { chosen.current = item }}>{item.icon} {item.label}</ContextMenuItem>)
        ])}
      </ContextMenuContent>
    </ContextMenu>
  )
}
