/**
 * 复制出去的内容带着图片时，写成这台电脑上的完整路径，贴到别处也找得到；贴回这篇稿子时换回 assets/…。
 * ⌘C、⌘V 在整个窗口上统一处理，各处的复制按钮用 copyText。
 */
import { useEffect } from 'react'
import { absolutePaths, relativePaths } from '@shared/export'

const folders = new Map<string, string>()
export async function folderOf(id: string): Promise<string> {
  const known = folders.get(id)
  if (known) return known
  const path = await window.yi.library.path(id)
  folders.set(id, path)
  return path
}
export const copyText = async (id: string, text: string) => navigator.clipboard.writeText(absolutePaths(text, await folderOf(id)))
/** 从剪贴板读来的文字，放进这篇之前 */
export const pasted = (id: string, text: string) => { const folder = folders.get(id); return folder ? relativePaths(text, folder) : text }

/** 图太多时不逐张停下来取字：纯文本里就不带图片路径了，带格式的那份仍然有 */
const MANY = 40
const ASSET = 'img[src^="yi-asset:"]'
function imagePath(img: HTMLImageElement): string | null {
  try {
    const [, id, ...rest] = new URL(img.src).pathname.split('/').map(decodeURIComponent)
    const folder = folders.get(id)
    return folder && rest.length ? folder + '/' + rest.join('/') : null
  } catch { return null }
}
/** 选中的是排好版的正文，里面有图：图的位置写上路径。 */
function withImages(selection: Selection): { text: string; html: string } | null {
  if (!selection.rangeCount || selection.isCollapsed) return null
  const range = selection.getRangeAt(0)
  const root = range.commonAncestorContainer
  if (!(root instanceof Element)) return null
  const images = [...root.querySelectorAll<HTMLImageElement>(ASSET)].filter((img) => range.intersectsNode(img))
  const paths = images.map(imagePath)
  if (!images.length || paths.some((path) => !path)) return null
  const holder = document.createElement('div')
  holder.append(range.cloneContents())
  holder.querySelectorAll<HTMLImageElement>(ASSET).forEach((img, i) => { if (paths[i]) img.setAttribute('src', 'file://' + paths[i]!.split('/').map(encodeURIComponent).join('/')) })
  const html = holder.innerHTML
  if (images.length > MANY) return { text: selection.toString(), html }
  // 一截一截取字，取完把选区放回去
  const parts: string[] = []
  const cut = range.cloneRange()
  images.forEach((img, i) => {
    cut.setEndBefore(img)
    selection.removeAllRanges()
    selection.addRange(cut)
    parts.push(selection.toString().trim(), paths[i]!)
    cut.setEnd(range.endContainer, range.endOffset)
    cut.setStartAfter(img)
  })
  selection.removeAllRanges()
  selection.addRange(cut)
  parts.push(selection.toString().trim())
  selection.removeAllRanges()
  selection.addRange(range)
  return { text: parts.filter(Boolean).join('\n\n'), html }
}

export function useCopyPaths(id: string) {
  useEffect(() => {
    void folderOf(id).catch(() => {})
    const copy = (e: ClipboardEvent) => {
      const folder = folders.get(id)
      if (!folder || !e.clipboardData) return
      const field = document.activeElement
      const own = field instanceof HTMLTextAreaElement
      const text = e.defaultPrevented ? e.clipboardData.getData('text/plain') : own ? field.value.slice(field.selectionStart, field.selectionEnd) : ''
      if (text) {
        const next = absolutePaths(text, folder)
        if (next === text) return
        e.clipboardData.setData('text/plain', next)
        e.preventDefault()
      } else if (!own && !e.defaultPrevented) {
        const selection = window.getSelection()
        const rich = selection && withImages(selection)
        if (!rich) return
        e.clipboardData.setData('text/plain', rich.text)
        e.clipboardData.setData('text/html', rich.html)
        e.preventDefault()
      }
    }
    // 贴回来的换回相对路径：原来的事件拦下，换一份内容再发一次，各编辑框照常处理
    const paste = (e: ClipboardEvent) => {
      const text = e.clipboardData?.getData('text/plain') ?? ''
      const next = e.isTrusted ? pasted(id, text) : text
      if (next === text || !(e.target instanceof Element)) return
      e.preventDefault()
      e.stopImmediatePropagation()
      const data = new DataTransfer()
      data.setData('text/plain', next)
      if (e.target.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }))) document.execCommand('insertText', false, next)
    }
    document.addEventListener('copy', copy)
    document.addEventListener('paste', paste, true)
    return () => { document.removeEventListener('copy', copy); document.removeEventListener('paste', paste, true) }
  }, [id])
}
