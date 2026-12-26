/**
 * 正文区的右键菜单：整个区域共用一个，点的时候才看指针下是什么。
 * 菜单一打开就会拿走焦点，所以先记下选区；关闭后把焦点和选区放回去，再执行选中的那一项。
 */
import { useRef, useState, type ReactElement, type ReactNode, type RefObject } from 'react'
import { EditorView } from '@codemirror/view'
import { ArrowDownToLine, ArrowUpToLine, Bold, ClipboardPaste, Copy, ExternalLink, FilePenLine, FolderSearch, Highlighter, Image, Languages, Link, ListCollapse, MessageSquareQuote, MessageSquareText, NotebookPen, Pencil, RefreshCw, Scissors, Search, Sigma, Grid3x3, Table, TableCellsMerge, TableCellsSplit, Trash2, ZoomIn } from 'lucide-react'
import { toast } from 'sonner'
import type { PairRow } from '@shared/types'
import type { RowActions } from '@/components/row-editor'
import type { PairActions } from '@/components/pair-view'
import { ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuSeparator, ContextMenuTrigger } from '@/components/ui/context-menu'
import type { ArrangeActions } from '@/components/arrange-layer'
import { layoutItems } from '@/lib/layout-items'
import type { MarkActions } from '@/components/mark-layer'
import { copyText as copyFrom, pasted } from '@/lib/copy'
import { isSecondary } from '@/lib/keys'
import { removeMark } from '@/lib/marks'
import { cellIndex } from '@/lib/tables'
import { mergeAt, mergeCells, pipeGrid, setLooks, shownLayout, splitCell } from '@shared/table-layout'
import { formulaAt, joinLines, layoutFrom, readableText, tableGrid, tableHtml, tableMarkdown, tableText, underPoint } from '@/lib/text-target'

type Item = { label: string; icon: ReactNode; run(): void | Promise<void>; danger?: boolean }
/** 右键时的焦点与选区。 */
type Held = { focus: HTMLElement | null; range: Range | null }


/** 贴进 Excel、Word 时用 HTML（保留合并单元格），贴进纯文本处按制表符分列。 */
export const copyTable = async (table: HTMLTableElement) => {
  const blob = (type: string, text: string) => new Blob([text], { type })
  try {
    await navigator.clipboard.write([new ClipboardItem({ 'text/html': blob('text/html', tableHtml(table)), 'text/plain': blob('text/plain', tableText(tableGrid(table))) })])
  } catch { toast.error('复制失败') }
}
/** 当前文档 assets/ 下的图片路径；图内 SVG、网络图片返回 null。 */
export const assetPath = (img: HTMLImageElement, docId: string): string | null => {
  try {
    const url = new URL(img.currentSrc || img.src)
    const [, id, ...rest] = url.pathname.split('/').map(decodeURIComponent)
    return url.protocol === 'yi-asset:' && id === docId && rest[0] === 'assets' && rest.length === 2 ? rest.join('/') : null
  } catch { return null }
}

const BLOCK = 'p, li, h1, h2, h3, h4, h5, h6, pre, td, th, figcaption'
const blockOf = (node: Node) => (node instanceof Element ? node : node.parentElement)?.closest(BLOCK) ?? null
/** 让原生选区变成 range；已经是了就不动——全选长文时重设一次选区很慢。 */
const setNative = (range: Range | null) => {
  const native = window.getSelection()
  if (!native) return
  const now = native.rangeCount && !native.isCollapsed ? native.getRangeAt(0) : null
  if (now === range || (now && range && now.compareBoundaryPoints(Range.START_TO_START, range) === 0 && now.compareBoundaryPoints(Range.END_TO_END, range) === 0)) return
  native.removeAllRanges()
  if (range) native.addRange(range)
}

export function TextMenu({ marks, arrange, docId, onViewImage, root, rows, pairs, pairRows, running, onQuote, onRedoTable, onFind, onEditSource, translated, onToggleTranslated, children }: {
  /** 预览页才有：高亮、评论 */
  marks?: RefObject<MarkActions | null>
  /** 预览页才有：排版面 */
  arrange?: RefObject<ArrangeActions | null>
  docId: string
  onViewImage(src: string): void
  root: RefObject<HTMLDivElement | null>
  rows: RefObject<RowActions | null>
  pairs: RefObject<PairActions | null>
  pairRows: PairRow[] | null
  running: boolean
  onQuote(text: string): void
  /** 有 PDF 且显示的是原文时才给：让 AI 对照 PDF 重做这张表 */
  onRedoTable?(source: string): void
  onFind(text: string): void
  /** 翻译页：到编辑页改这一段原文 */
  onEditSource(row: PairRow): void
  translated: boolean
  /** 预览页且有译文时才给 */
  onToggleTranslated?(): void
  children: ReactElement
}) {
  const copyText = async (text: string) => { try { await copyFrom(docId, text) } catch { toast.error('复制失败') } }
  const readClipboard = async () => {
    try { return pasted(docId, (await navigator.clipboard.readText()).replace(/\r\n?/g, '\n')) } catch { toast.error('无法读取剪贴板'); return '' }
  }
  const [groups, setGroups] = useState<Item[][]>([])
  const pressed = useRef<Range | null>(null) // 按下时压着的原生选区
  const held = useRef<Held>({ focus: null, range: null })
  const chosen = useRef<Item | null>(null)
  const marked = useRef<Element | null>(null)
  const mark = (el: Element | null) => {
    marked.current?.removeAttribute('data-context')
    marked.current = el
    el?.setAttribute('data-context', '')
  }

  const collect = (el: Element, x: number, y: number): Item[][] => {
    const quote = (text: string): Item => ({ label: '引用到 Agent 对话', icon: <MessageSquareQuote />, run: () => onQuote(text) })
    /** 输入框（含跨段选区的代理框）和原生选区：与 ⌘C、⌘X、⌘V 走同一条路。 */
    const command = (name: 'copy' | 'cut') => () => { if (!document.execCommand(name)) toast.error('复制失败') }
    /** text 等真要用时才取：全选长文时很大。short 是短到能拿去查找的文字。 */
    const picked = (text: () => string, short: string, copy: () => void, edit?: { cut(): void; paste(): void }): Item[][] => [
      [
        { label: '复制', icon: <Copy />, run: copy },
        ...(edit ? [{ label: '剪切', icon: <Scissors />, run: edit.cut }, { label: '粘贴', icon: <ClipboardPaste />, run: edit.paste }] : [])
      ],
      [
        { label: '引用到 Agent 对话', icon: <MessageSquareQuote />, run: () => onQuote(text().trim()) },
        ...(short.trim() && !short.includes('\n') && short.length <= 200 ? [{ label: '查找选中内容', icon: <Search />, run: () => onFind(short) }] : [])
      ]
    ]
    const insert = async () => {
      const text = await readClipboard()
      if (text) document.execCommand('insertText', false, text)
    }

    // ── 选中了文字 ──
    const proxy = root.current?.querySelector<HTMLTextAreaElement>('textarea[data-selection]')
    if (proxy?.value) {
      held.current = { focus: proxy, range: null }
      return picked(() => proxy.value, proxy.value, command('copy'), { cut: command('cut'), paste: () => void insert() })
    }
    const field = el.closest('textarea')
    if (field) {
      held.current = { focus: field, range: null }
      const text = field.value.slice(field.selectionStart, field.selectionEnd)
      return text ? picked(() => text, text, command('copy'), { cut: command('cut'), paste: () => void insert() }) : [[{ label: '粘贴', icon: <ClipboardPaste />, run: insert }]]
    }
    const cell = el.closest<HTMLElement>('.yi-cell')
    if (cell) {
      const native = window.getSelection()
      const range = held.current.range ?? (native?.rangeCount && cell.contains(native.anchorNode) ? native.getRangeAt(0).cloneRange() : null)
      held.current = { focus: cell, range }
      const text = range?.toString() ?? ''
      if (text) return picked(() => text, text, command('copy'), { cut: command('cut'), paste: () => void insert() })
    }
    const editorEl = el.closest<HTMLElement>('.cm-editor')
    const view = editorEl && EditorView.findFromDOM(editorEl)
    const paste = async () => {
      const text = await readClipboard()
      if (text && view) view.dispatch(view.state.replaceSelection(text), { scrollIntoView: true, userEvent: 'input.paste' })
    }
    if (view) {
      held.current = { focus: view.contentDOM, range: null }
      const { from, to } = view.state.selection.main
      const text = view.state.sliceDoc(from, to)
      if (text) {
        const cut = () => void copyText(text).then(() => view.dispatch(view.state.replaceSelection(''), { userEvent: 'delete.cut' }))
        return picked(() => text, text, () => void copyText(text), { cut, paste: () => void paste() })
      }
    }
    const range = held.current.range
    if (range && !range.collapsed) {
      // 带段落换行的文字；执行时选区已经放回去了
      const text = () => window.getSelection()?.toString() ?? ''
      const inPdf = !!el.closest('.react-pdf__Document')
      const groups = picked(inPdf ? () => joinLines(text()) : text, inPdf || (blockOf(range.startContainer) && blockOf(range.startContainer) === blockOf(range.endContainer)) ? text() : '', command('copy'))
      const m = marks?.current
      const together = (arrange?.current?.selected(range) ?? []).map((x): Item => ({ label: x.label, icon: x.icon, run: () => arrange!.current?.apply(x.next) }))
      return m ? [groups[0], [
        { label: '高亮', icon: <Highlighter />, run: () => void m.highlight() },
        { label: '记笔记', icon: <NotebookPen />, run: () => void m.note() },
        { label: '评论', icon: <MessageSquareText />, run: () => void m.comment() }
      ], together, ...groups.slice(1)] : groups
    }

    // ── 没选文字：先是指针下的图片、公式、链接、表格，再是这一段 ──
    const out: Item[][] = []
    const own = marks?.current?.at(x, y)
    if (own) out.push([
      { label: own.comments.length ? '查看评论' : '评论', icon: <MessageSquareText />, run: () => marks!.current?.open(own.id) },
      { label: own.comments.length ? '删除高亮和评论' : '删除高亮', icon: <Trash2 />, run: () => removeMark(docId, own), danger: true }
    ])
    if (el instanceof HTMLImageElement && el.closest('.reading') && el.naturalWidth) {
      const path = assetPath(el, docId)
      out.push([
        { label: '放大查看', icon: <ZoomIn />, run: () => onViewImage(el.currentSrc || el.src) },
        { label: '复制图片', icon: <Image />, run: () => window.yi.images.copyAt(x, y).catch(() => void toast.error('复制失败')) },
        ...(path ? [{ label: '在访达中显示图片', icon: <FolderSearch />, run: () => window.yi.images.reveal(docId, path).catch(() => void toast.error('找不到这张图片')) }] : [])
      ])
    }
    const tex = formulaAt(el, x, y)?.querySelector('annotation[encoding="application/x-tex"]')?.textContent
    if (tex) out.push([{ label: '复制 LaTeX', icon: <Sigma />, run: () => copyText(tex) }])
    const href = el.closest('.reading a[href]')?.getAttribute('href') ?? ''
    if (/^(https?|mailto):/i.test(href)) {
      out.push([
        { label: '打开链接', icon: <ExternalLink />, run: () => void window.open(href) },
        { label: '复制链接', icon: <Link />, run: () => copyText(href.replace(/^mailto:/i, '')) }
      ])
    }

    const table = el.closest<HTMLTableElement>('.reading table')
    if (table) {
      out.push([
        { label: '复制表格', icon: <Table />, run: () => copyTable(table) },
        { label: '复制为 Markdown 表格', icon: <Copy />, run: () => copyText(tableMarkdown(tableGrid(table), layoutFrom(table))) },
        ...(onRedoTable ? [{ label: '对照 PDF 重做', icon: <RefreshCw />, run: () => {
          const i = el.closest('[data-src], [data-row]')
          const own = i && rows.current?.blocks[Number(i.getAttribute('data-src') ?? i.getAttribute('data-row'))]
          onRedoTable(own || tableMarkdown(tableGrid(table), layoutFrom(table)))
        } }] : [])
      ])
    }

    const pairEl = el.closest('[data-pair]')
    if (pairEl) {
      const row = pairRows?.[Number(pairEl.getAttribute('data-pair'))]
      if (!row) return out
      mark(pairEl)
      const side = el.closest('[data-col="b"]') && row.translation ? row.translation : row.source
      const own = !row.verbatim
      out.push([
        { label: '复制原文', icon: <Copy />, run: () => copyText(row.source) },
        ...(own && row.translation ? [{ label: '复制译文', icon: <Copy />, run: () => copyText(row.translation!) }] : []),
        quote(side)
      ])
      out.push([
        ...(own && !running ? [
          { label: '编辑译文', icon: <Pencil />, run: () => pairs.current?.edit(row.index) },
          { label: row.translation ? '重新翻译此段' : '翻译此段', icon: <RefreshCw />, run: () => pairs.current?.retranslate(row.index) }
        ] : []),
        { label: '去编辑页改原文', icon: <FilePenLine />, run: () => onEditSource(row) }
      ])
      return out
    }

    const rowEl = el.closest('[data-src], [data-row]')
    const api = rows.current
    if (rowEl && api) {
      const i = Number(rowEl.getAttribute('data-src') ?? rowEl.getAttribute('data-row'))
      const text = api.blocks[i]
      if (text === undefined) return out
      mark(rowEl.closest('[data-row]') ?? rowEl)
      /** 菜单开着时稿子被别处改了（如 Agent 的改动）：段号可能已经对不上，不动。 */
      const act = (run: (a: RowActions) => void) => () => {
        const now = rows.current
        if (now?.blocks[i] === text) run(now)
        else toast.info('这一段刚被改过，请重试')
      }
      out.push([
        ...(cell ? [{ label: '粘贴', icon: <ClipboardPaste />, run: insert }] : []),
        ...(api.editing === i ? (view ? [{ label: '粘贴', icon: <ClipboardPaste />, run: paste }] : []) : [{ label: table && el.closest('.yi-inline') ? '编辑表格源码' : '编辑此段', icon: <Pencil />, run: act((a) => a.edit(i)) }]),
        ...(text.trim() ? [{ label: '复制此段 Markdown', icon: <Copy />, run: () => copyText(text) }, quote(text)] : [])
      ])
      // 合并、拆分单元格：只改表格后面的版式注释，表格还是原生 Markdown
      const td = el.closest<HTMLElement>('.reading [data-cell]')
      const grid = td && pipeGrid(text)
      const at = td && grid && cellIndex(td.closest<HTMLElement>('.reading')!, td)
      if (grid && at && at.count === grid.length * grid[0].length) {
        const [r, c] = [Math.floor(at.n / grid[0].length), at.n % grid[0].length]
        const now = mergeAt(shownLayout(text), r, c)
        const join = (dr: number, dc: number) => mergeCells(text, r, c, dr, dc)
        const [right, down] = [join(0, 1), join(1, 0)]
        out.push([
          ...(right ? [{ label: '与右边的格子合并', icon: <TableCellsMerge />, run: act((a) => a.replace(i, right)) }] : []),
          ...(down ? [{ label: '与下面的格子合并', icon: <TableCellsMerge />, run: act((a) => a.replace(i, down)) }] : []),
          ...(now.rows * now.cols > 1 ? [{ label: '拆分单元格', icon: <TableCellsSplit />, run: act((a) => a.replace(i, splitCell(text, r, c))) }] : []),
          { label: shownLayout(text)?.lines ? '改成三线表' : '显示网格线', icon: <Grid3x3 />, run: act((a) => a.replace(i, setLooks(text, shownLayout(text)?.lines ? { lines: null, rules: [] } : { lines: 'grid' }))) },
          ...(td.tagName === 'TH' ? [{ label: shownLayout(text)?.bold ? '表头不加粗' : '表头加粗', icon: <Bold />, run: act((a) => a.replace(i, setLooks(text, { bold: !shownLayout(text)?.bold }))) }] : [])
        ])
      }
      if (!api.caret()) out.push(layoutItems(api.blocks, i).map((x) => ({ label: x.label, icon: x.icon, run: act((a) => a.relayout(x.next)) })))
      out.push([
        { label: '在上方插入段落', icon: <ArrowUpToLine />, run: act((a) => a.insert(i, 0)) },
        { label: '在下方插入段落', icon: <ArrowDownToLine />, run: act((a) => a.insert(i, 1)) },
        ...(api.canMerge(i) ? [{ label: '与上一段合并', icon: <ListCollapse />, run: act((a) => a.merge(i)) }] : [])
      ])
      out.push([{ label: '删除此段', icon: <Trash2 />, run: act((a) => a.remove(i)), danger: true }])
      return out
    }
    if (view) return [[{ label: '粘贴', icon: <ClipboardPaste />, run: paste }]] // 整篇源码模式

    const block = el.closest('.reading :is(p, li, h1, h2, h3, h4, h5, h6, blockquote, pre, table)')
    const text = block ? readableText(block) : ''
    if (text) {
      mark(block)
      out.push([{ label: '复制此段', icon: <Copy />, run: () => copyText(text) }, quote(text)])
    }
    if (onToggleTranslated) out.push([{ label: translated ? '显示原文' : '显示译文', icon: <Languages />, run: onToggleTranslated }])
    const beside = arrange?.current?.at(el) ?? []
    if (beside.length) out.push(beside.map((x) => ({ label: x.label, icon: x.icon, run: () => arrange!.current?.apply(x.next) })))
    return out
  }

  return (
    <ContextMenu onOpenChange={(open) => { if (!open) mark(null) }}>
      <ContextMenuTrigger
        asChild
        onMouseDownCapture={(e: React.MouseEvent) => {
          if (!isSecondary(e)) return
          const native = window.getSelection()
          const range = native?.rangeCount && !native.isCollapsed ? native.getRangeAt(0) : null
          pressed.current = range && underPoint([range], e.clientX, e.clientY) ? range.cloneRange() : null
          // 右键不该把焦点和选区带走；编辑器和输入框自己处理
          if (!(e.target as Element).closest('.cm-editor, textarea, input')) e.preventDefault()
        }}
        onContextMenu={(e: React.MouseEvent) => {
          const el = e.target as Element
          // 弹窗的事件会沿组件树冒上来，不归这里管
          if (!root.current?.contains(el)) return e.preventDefault()
          const range = pressed.current
          pressed.current = null
          const editor = el.closest<HTMLElement>('.cm-editor')
          const view = editor && EditorView.findFromDOM(editor)
          // macOS 会顺手选中指针下的词，那不是用户选的：编辑器里换成光标，别处取消
          if (view) {
            const { from, to } = view.state.selection.main
            const at = view.posAtCoords({ x: e.clientX, y: e.clientY })
            if (at !== null && (at < from || at > to || from === to)) view.dispatch({ selection: { anchor: at } })
          } else if (!el.closest('textarea')) {
            setNative(range)
          }
          const active = document.activeElement
          held.current = { focus: active instanceof HTMLElement && active !== document.body ? active : null, range }
          chosen.current = null
          mark(null)
          const next = collect(el, e.clientX, e.clientY).filter((g) => g.length)
          if (!next.length) return e.preventDefault()
          setGroups(next)
        }}
      >
        {children}
      </ContextMenuTrigger>
      <ContextMenuContent
        className="min-w-44 data-[state=closed]:animate-none"
        onCloseAutoFocus={(e) => {
          e.preventDefault()
          const { focus, range } = held.current
          if (focus?.isConnected) focus.focus({ preventScroll: true })
          if (range?.startContainer.isConnected) setNative(range)
          const item = chosen.current
          chosen.current = null
          void item?.run()
        }}
      >
        {groups.map((group, g) => [
          g > 0 && <ContextMenuSeparator key={`line-${g}`} />,
          ...group.map((item) => (
            <ContextMenuItem key={item.label} variant={item.danger ? 'destructive' : 'default'} onSelect={() => { chosen.current = item }}>{item.icon} {item.label}</ContextMenuItem>
          ))
        ])}
      </ContextMenuContent>
    </ContextMenu>
  )
}
