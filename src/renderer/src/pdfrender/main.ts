/**
 * 隐藏窗口里的 PDF 渲染器：主进程没有 canvas，所以由这里用 pdf.js 取每页的文本层并渲染成图片，
 * 供视觉复核使用。主进程通过 webContents.executeJavaScript 调用 window.__yiPdf。
 */
import * as pdfjs from 'pdfjs-dist'
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url'
import { pdfOptions } from '@/lib/pdf-options'
import { readTextPage } from '@/lib/pdf-text'
import type { PageLines, PdfRect, PdfTextPage } from '@shared/pdf-location'

pdfjs.GlobalWorkerOptions.workerSrc = workerUrl

let doc: pdfjs.PDFDocumentProxy | null = null
let task: ReturnType<typeof pdfjs.getDocument> | null = null

const api = {
  async open(id: string): Promise<number> {
    return api.load(new Uint8Array(await window.yi.library.readPdf(id)))
  },
  /** 不在库里的 PDF（研究时下载的），内容直接给 */
  openData: (base64: string): Promise<number> => api.load(Uint8Array.from(atob(base64), (c) => c.charCodeAt(0))),
  async load(data: Uint8Array): Promise<number> {
    // 要字体的真名才认得出粗体
    task = pdfjs.getDocument({ ...pdfOptions, fontExtraProperties: true, data })
    doc = await task.promise
    return doc.numPages
  },
  /** 该页文本层；扫描件没有文本层时为空串 */
  async text(n: number): Promise<string> {
    const page = await doc!.getPage(n)
    const content = await page.getTextContent()
    return content.items.map((i) => ('str' in i ? i.str + (i.hasEOL ? '\n' : ' ') : '')).join('').trim()
  },
  /** 该页文字与坐标（0–1） */
  layout: (n: number): Promise<PdfTextPage> => readTextPage(doc!, n),
  /** 该页用粗体排的文字 */
  async bold(n: number): Promise<string[]> {
    const page = await doc!.getPage(n)
    await page.getOperatorList() // 字体的真名要等字体载入后才有
    const { items } = await page.getTextContent()
    const heavy = (id: string) => {
      if (!page.commonObjs.has(id)) return false
      const font = page.commonObjs.get(id) as { name?: string; bold?: boolean; black?: boolean }
      return !!(font.bold || font.black) || /bold|black|heavy|semibold|demi|cmbx|-?BX\d|\.B$/i.test(font.name ?? '')
    }
    return items.flatMap((i) => ('str' in i && i.str.trim() && heavy(i.fontName) ? [i.str] : []))
  },
  /** 该页上画的竖线和横线（坐标 0–1）：连续的深色像素，够长才算，文字的笔画不会这么长 */
  async lines(n: number): Promise<PageLines> {
    const page = await doc!.getPage(n)
    const viewport = page.getViewport({ scale: 1200 / page.getViewport({ scale: 1 }).width })
    const canvas = document.createElement('canvas')
    const [w, h] = [(canvas.width = Math.ceil(viewport.width)), (canvas.height = Math.ceil(viewport.height))]
    await page.render({ canvas, viewport, background: '#fff' }).promise
    const { data } = canvas.getContext('2d')!.getImageData(0, 0, w, h)
    canvas.width = canvas.height = 0
    const dark = (x: number, y: number) => data[(y * w + x) * 4] + data[(y * w + x) * 4 + 1] + data[(y * w + x) * 4 + 2] < 480
    const found: PageLines = { down: [], across: [] }
    for (let x = 0; x < w; x++)
      for (let y = 0, from = -1; y <= h; y++) {
        const on = y < h && dark(x, y)
        if (on && from < 0) from = y
        else if (!on && from >= 0) {
          // 填色块不是线：左右几个像素外都得是空的
          const mid = (from + y) >> 1
          if (y - from >= 24 && !(x > 4 && dark(x - 5, mid) && x < w - 5 && dark(x + 5, mid))) found.down.push({ x: x / w, y0: from / h, y1: y / h })
          from = -1
        }
      }
    for (let y = 0; y < h; y++)
      for (let x = 0, from = -1; x <= w; x++) {
        const on = x < w && dark(x, y)
        if (on && from < 0) from = x
        else if (!on && from >= 0) {
          const mid = (from + x) >> 1
          if (x - from >= 24 && !(y > 4 && dark(mid, y - 5) && y < h - 5 && dark(mid, y + 5))) found.across.push({ y: y / h, x0: from / w, x1: x / w })
          from = -1
        }
      }
    return found
  },
  /** 截取页面的一块，裁掉四周白边，返回 PNG（data URL）；整块空白时返回空串 */
  async crop(n: number, rect: PdfRect): Promise<string> {
    const page = await doc!.getPage(n)
    const base = page.getViewport({ scale: 1 })
    const scale = Math.min(3, 2400 / (rect.w * base.width))
    const [w, h] = [Math.ceil(rect.w * base.width * scale), Math.ceil(rect.h * base.height * scale)]
    const canvas = document.createElement('canvas')
    canvas.width = w
    canvas.height = h
    const viewport = page.getViewport({ scale, offsetX: -rect.x * base.width * scale, offsetY: -rect.y * base.height * scale })
    await page.render({ canvas, viewport, background: '#fff' }).promise
    const { data } = canvas.getContext('2d')!.getImageData(0, 0, w, h)
    let [x0, y0, x1, y1] = [w, h, -1, -1]
    for (let y = 0, i = 0; y < h; y++)
      for (let x = 0; x < w; x++, i += 4)
        if (data[i] < 245 || data[i + 1] < 245 || data[i + 2] < 245) {
          if (x < x0) x0 = x
          if (x > x1) x1 = x
          if (y < y0) y0 = y
          y1 = y
        }
    if (x1 < 0) return ''
    const pad = 12
    ;[x0, y0, x1, y1] = [Math.max(0, x0 - pad), Math.max(0, y0 - pad), Math.min(w, x1 + pad), Math.min(h, y1 + pad)]
    const out = document.createElement('canvas')
    out.width = x1 - x0
    out.height = y1 - y0
    const ctx = out.getContext('2d')!
    ctx.fillStyle = '#fff'
    ctx.fillRect(0, 0, out.width, out.height)
    ctx.drawImage(canvas, -x0, -y0)
    const url = out.toDataURL('image/png')
    canvas.width = canvas.height = out.width = out.height = 0
    return url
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
