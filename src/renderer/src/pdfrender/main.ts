/**
 * 隐藏窗口里的 PDF 渲染器：主进程没有 canvas，所以由这里用 pdf.js 取每页的文本层并渲染成图片，
 * 供视觉复核使用。主进程通过 webContents.executeJavaScript 调用 window.__yiPdf。
 */
import * as pdfjs from 'pdfjs-dist'
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url'
import { pdfOptions } from '@/lib/pdf-options'

pdfjs.GlobalWorkerOptions.workerSrc = workerUrl

let doc: pdfjs.PDFDocumentProxy | null = null
let task: ReturnType<typeof pdfjs.getDocument> | null = null

const api = {
  async open(id: string): Promise<number> {
    const bytes = await window.yi.library.readPdf(id)
    task = pdfjs.getDocument({ ...pdfOptions, data: new Uint8Array(bytes) })
    doc = await task.promise
    return doc.numPages
  },
  /** 该页文本层；扫描件没有文本层时为空串 */
  async text(n: number): Promise<string> {
    const page = await doc!.getPage(n)
    const content = await page.getTextContent()
    return content.items.map((i) => ('str' in i ? i.str + (i.hasEOL ? '\n' : ' ') : '')).join('').trim()
  },
  /** 渲染成指定宽度的 JPEG（data URL） */
  async image(n: number, width: number): Promise<string> {
    const page = await doc!.getPage(n)
    const base = page.getViewport({ scale: 1 })
    const viewport = page.getViewport({ scale: width / base.width })
    const canvas = document.createElement('canvas')
    canvas.width = Math.ceil(viewport.width)
    canvas.height = Math.ceil(viewport.height)
    await page.render({ canvas, viewport }).promise
    const url = canvas.toDataURL('image/jpeg', 0.85)
    canvas.width = canvas.height = 0
    return url
  },
  async close() {
    await task?.destroy()
    task = null
    doc = null
  }
}

;(window as unknown as { __yiPdf: typeof api }).__yiPdf = api
