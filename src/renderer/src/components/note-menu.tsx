/** 笔记里的右键菜单，和预览页一个样：指针下是图、表格、公式还是文字，就给哪几项。 */
import { useRef, useState, type ReactElement, type RefObject } from 'react'
import type { EditorView } from '@codemirror/view'
import { Blocks, ClipboardPaste, Code, Copy, ExternalLink, FolderSearch, Image, Minus, Plus, Scissors, Sigma, SquareCode, Table, Trash2, WandSparkles, ZoomIn } from 'lucide-react'
import { toast } from 'sonner'
import { isImage } from '@shared/columns'
import { embedOf } from '@shared/embed'
import type { ArrangeActions } from '@/components/arrange-layer'
import { blockAt } from '@/components/note-block'
import { MenuGroups, type MenuItem as Item } from '@/components/menu-groups'
import { ContextMenu, ContextMenuContent, ContextMenuTrigger } from '@/components/ui/context-menu'
import { assetPath, copyTable } from '@/components/text-menu'
import { copyText, pasted } from '@/lib/copy'
import { toMenu } from '@/lib/layout-items'
import { insertCode, insertMath, insertRule, insertTable, pickImages, pickHtml, takePaste } from '@/lib/note-insert'
import { tableItems } from '@/lib/table-items'
import { cellIndex } from '@/lib/tables'

const insertItems = (view: () => EditorView | null, docId: string): Item[] => {
  const on = (run: (view: EditorView, docId: string) => void) => () => { const v = view(); if (v) run(v, docId) }
  return [
    { label: '插入图片…', icon: <Image />, run: on(pickImages) },
    { label: '插入表格', icon: <Table />, run: on(insertTable) },
    { label: '插入公式', icon: <Sigma />, run: on(insertMath) },
    { label: '插入其他', icon: <Plus />, items: [[
      { label: '代码块', icon: <SquareCode />, run: on(insertCode) },
      { label: '分隔线', icon: <Minus />, run: on(insertRule) },
      { label: 'HTML 文件…', icon: <Blocks />, run: on(pickHtml) }
    ]] }
  ]
}

export function NoteMenu({ docId, view, layout, onView, onAsk, children }: { /** 就这一块让 AI 改 */ onAsk(text: string, from: number): void; docId: string; view: RefObject<EditorView | null>; /** 排版那几项：并排、题注、栏宽 */ layout: RefObject<ArrangeActions | null>; onView(src: string): void; children: ReactElement }) {
  const [groups, setGroups] = useState<Item[][]>([])
  const chosen = useRef<Item | null>(null)
  /** 右键时正在改的那一格 */
  const cell = useRef<{ el: HTMLElement; range: Range | null } | null>(null)
  /** 点在文字下面的空白处：当作末尾 */
  const below = useRef(false)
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
      else if (below.current && !files.length && v.contentDOM.lastElementChild && blockAt(v.contentDOM.lastElementChild)) blockAt(v.contentDOM.lastElementChild)!.api.leave(1) // 末尾是表格、图片：另起一段
      if (cell.current?.el.isConnected) return
      if (!takePaste(v, docId, { text, html, files }) && text) { v.dispatch(v.state.replaceSelection(text), { scrollIntoView: true, userEvent: 'input.paste' }); v.focus() }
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
    const arrange = (list: Parameters<typeof toMenu>[0]) => toMenu(list, (next) => layout.current?.apply(next))
    const block = blockAt(el)
    if (!block) {
      if (!img) out.push(v.state.selection.main.empty ? [pasteItem] : picked)
      const native = window.getSelection()
      if (!v.state.selection.main.empty && native?.rangeCount) out.push(arrange(layout.current?.selected(native.getRangeAt(0)) ?? []))
      out.push(arrange(layout.current?.at(el) ?? []))
      out.push(insertItems(() => view.current, docId))
      return out
    }
    // 并排里的一张图、一张表：只管它自己，不动整组
    const inner = el.closest('.yi-columns') ? layout.current?.pick(el) ?? null : null
    const dom = inner?.el ?? block.dom
    const api = inner ?? block.api
    const { text } = api
    const put = (next: string) => { if (inner) inner.replace(next); else if (!block.api.replace(next)) toast.info('这里刚被改过，请重试') }
    const page = embedOf(text)
    if (page) {
      const open = (how: 'browser' | 'folder') => () => window.yi.notes.openHtml(docId, page.path, how).catch(() => void toast.error('找不到这个网页的文件'))
      out.push([
        { label: '让 AI 改…', icon: <WandSparkles />, run: () => onAsk(text, Math.max(0, v.state.doc.toString().indexOf(text))) },
        { label: '放大查看', icon: <ZoomIn />, run: () => dom.querySelector<HTMLElement>('[data-embed-open]')?.click() },
        { label: '在浏览器中打开', icon: <ExternalLink />, run: open('browser') },
        { label: '在访达中显示', icon: <FolderSearch />, run: open('folder') }
      ])
    }
    out.push(arrange(layout.current?.at(el) ?? []))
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
      const at = td && cellIndex(dom, td)
      if (at) out.push(...tableItems(text, at.n, at.count, td.tagName === 'TH', put))
    }
    const kind = page ? '网页' : table ? '表格' : img && isImage(text) ? '图片' : tex ? '公式' : inner ? '这一段' : '这一块'
    out.push([{ label: '编辑源码', icon: <Code />, run: () => block.api.source(inner?.el) }, { label: `删除${kind}`, icon: <Trash2 />, run: () => api.remove(), danger: true }])
    return out
  }

  return (
    <ContextMenu>
      <ContextMenuTrigger asChild onContextMenu={(e: React.MouseEvent) => {
        const el = e.target as Element
        const v = view.current
        if (!v) return e.preventDefault()
        below.current = !v.dom.contains(el)
        if (below.current) v.dispatch({ selection: { anchor: v.state.doc.length } })
        const box = el.closest<HTMLElement>('.yi-cell')
        const native = window.getSelection()
        cell.current = box ? { el: box, range: native?.rangeCount && box.contains(native.anchorNode) ? native.getRangeAt(0).cloneRange() : null } : null
        if (!below.current && !box && !blockAt(el)) {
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
        void item?.run?.()
      }}>
        <MenuGroups groups={groups} onPick={(item) => { chosen.current = item }} />
      </ContextMenuContent>
    </ContextMenu>
  )
}
