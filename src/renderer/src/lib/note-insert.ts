/** 往笔记里放图、表格、公式：贴、拖、从菜单插入都走这里。图片存成这篇 assets/ 下的新文件，笔记里只写相对路径。 */
import type { EditorView } from '@codemirror/view'
import { toast } from 'sonner'
import { imageLines, placeBlock } from '@shared/notes'
import { widgetLink } from '@shared/widget'
import { openFirstCell } from '@/components/note-block'
import { errorText } from '@/lib/marks'
import { hasCursor, putInNotes } from '@/lib/notes'
import { layoutFrom, tableGrid, tableMarkdown } from '@/lib/text-target'

const TABLE = '|  |  |  |\n| --- | --- | --- |\n|  |  |  |\n|  |  |  |'
const spot = (view: EditorView, docId: string) => (hasCursor(docId) ? view.state.selection.main.to : view.state.doc.length)

/** 放好后光标停在它后面的空行，好接着写 */
function put(view: EditorView, docId: string, block: string, then?: (start: number) => void) {
  const r = placeBlock(view.state.doc.toString(), block, spot(view, docId))
  const more = then ? '' : '\n'.repeat(view.state.sliceDoc(r.to).trim() ? 2 : r.insert.endsWith('\n') ? 1 : 2)
  view.dispatch({ changes: { from: r.from, to: r.to, insert: r.insert + more }, selection: then ? undefined : { anchor: r.end + 2 }, userEvent: 'input.paste', scrollIntoView: !then })
  if (then) then(r.start)
  else view.focus()
}
export const insertTable = (view: EditorView, docId: string) => put(view, docId, TABLE, (start) => { view.contentDOM.blur(); openFirstCell(view, start) })
export const insertMath = (view: EditorView, docId: string) => put(view, docId, '$$\n\n$$', (start) => { view.dispatch({ selection: { anchor: start + 3 }, scrollIntoView: true }); view.focus() })

export const insertCode = (view: EditorView, docId: string) => put(view, docId, '```\n\n```', (start) => { view.dispatch({ selection: { anchor: start + 4 }, scrollIntoView: true }); view.focus() })
export const insertRule = (view: EditorView, docId: string) => put(view, docId, '---')

/** 自己写的、别处来的 HTML 文件：抄一份到 widgets/，笔记里放一个链接 */
export async function insertWidgets(view: EditorView, docId: string, files: File[]) {
  for (const file of files) {
    try {
      const title = file.name.replace(/\.html?$/i, '')
      const text = widgetLink(title, await window.yi.notes.addWidget(docId, title, await file.text()))
      if (view.dom.isConnected) put(view, docId, text)
      else void putInNotes(docId, text, 'end')
    } catch (e) { toast.error('这个组件没放进来', { description: errorText(e) }) }
  }
}
export function pickWidget(view: EditorView, docId: string) {
  const input = document.createElement('input')
  input.type = 'file'
  input.accept = '.html,.htm,text/html'
  input.onchange = () => { if (input.files?.length) void insertWidgets(view, docId, [...input.files]) }
  input.click()
}

export async function insertImages(view: EditorView, docId: string, files: File[]) {
  const paths: string[] = []
  for (const file of files) {
    try { paths.push(await window.yi.notes.addImage(docId, new Uint8Array(await file.arrayBuffer()))) } catch (e) { toast.error('这张图片没放进来', { description: errorText(e) }) }
  }
  if (!paths.length) return
  const text = paths.map((path) => `![](${path})`).join('\n\n')
  if (view.dom.isConnected) put(view, docId, text)
  else void putInNotes(docId, text, 'end') // 存图的工夫换到了别的论文
}
export function pickImages(view: EditorView, docId: string) {
  const input = document.createElement('input')
  input.type = 'file'
  input.multiple = true
  input.accept = 'image/png,image/jpeg,image/webp,image/gif,image/bmp'
  input.onchange = () => { if (input.files?.length) void insertImages(view, docId, [...input.files]) }
  input.click()
}
export const widgetsIn = (data: DataTransfer | null) => [...(data?.files ?? [])].filter((f) => f.type === 'text/html')
export const imagesIn = (data: DataTransfer | null) => [...(data?.files ?? [])].filter((f) => f.type.startsWith('image/'))

/** 贴进来的不是普通文字时接手：图片、从表格软件或预览里复制的表、预览里复制的图。返回 false 就照常贴。 */
export function takePaste(view: EditorView, docId: string, { text, html, files }: { text: string; html: string; files: File[] }): boolean {
  if (!text.trim()) {
    // 从这篇的预览里复制的图：指回原来那张，不另存一份
    const own = new RegExp(`yi-asset://doc/${encodeURIComponent(docId).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/(assets/[^"'?\\s<>]+)`).exec(html)
    if (own) { put(view, docId, `![](${own[1]})`); return true }
    if (files.length) { void insertImages(view, docId, files); return true }
    return false
  }
  if (html.includes('<table') && !/^\s*\|/.test(text)) {
    const page = new DOMParser().parseFromString(html, 'text/html')
    const table = page.querySelector('table')
    // 只有一张表、没有别的文字，才当成贴表格
    if (table && page.querySelectorAll('table').length === 1 && ![...page.body.children].some((el) => !el.contains(table) && el.textContent?.trim() && !/^(?:STYLE|META)$/.test(el.tagName))) {
      const grid = tableGrid(table)
      if (grid.length > 1 && grid[0].length > 1) { put(view, docId, tableMarkdown(grid, layoutFrom(table))); return true }
    }
  }
  const next = imageLines(text)
  if (next === text) return false
  view.dispatch(view.state.replaceSelection(next), { scrollIntoView: true, userEvent: 'input.paste' })
  return true
}
