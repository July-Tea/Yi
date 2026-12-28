/** 用一个隐藏窗口里的 pdf.js 读取 PDF：逐页文本层与页面图片（供视觉复核）。 */
import { BrowserWindow, nativeImage } from 'electron'
import { join } from 'node:path'
import type { PageLines, PdfRect, PdfTextPage } from '@shared/pdf-location'
import { logger } from './log'

const log = logger('pdfpages')

export class PdfPages {
  private constructor(
    private win: BrowserWindow,
    readonly pages: number
  ) {}

  static open(docId: string): Promise<PdfPages> {
    return PdfPages.load(`window.__yiPdf.open(${JSON.stringify(docId)})`)
  }

  /** 不在库里的 PDF */
  static openData(data: Buffer): Promise<PdfPages> {
    return PdfPages.load(`window.__yiPdf.openData(${JSON.stringify(data.toString('base64'))})`)
  }

  private static async load(script: string): Promise<PdfPages> {
    const win = new BrowserWindow({
      show: false,
      width: 1200,
      height: 1600,
      webPreferences: { preload: join(__dirname, '../preload/index.js'), sandbox: true, contextIsolation: true, backgroundThrottling: false }
    })
    try {
      if (process.env.ELECTRON_RENDERER_URL) await win.loadURL(process.env.ELECTRON_RENDERER_URL + '/pdfrender.html')
      else await win.loadFile(join(__dirname, '../renderer/pdfrender.html'))
      const pages = (await win.webContents.executeJavaScript(script)) as number
      log.info(`PDF 已载入渲染器，共 ${pages} 页`)
      return new PdfPages(win, pages)
    } catch (e) {
      win.destroy()
      throw e
    }
  }

  text(n: number): Promise<string> {
    return this.win.webContents.executeJavaScript(`window.__yiPdf.text(${n})`)
  }

  image(n: number, width = 1100): Promise<string> {
    return this.win.webContents.executeJavaScript(`window.__yiPdf.image(${n}, ${width})`)
  }

  layout(n: number): Promise<PdfTextPage> {
    return this.win.webContents.executeJavaScript(`window.__yiPdf.layout(${n})`)
  }

  /** 该页上画的竖线和横线（坐标 0–1） */
  lines(n: number): Promise<PageLines> {
    return this.win.webContents.executeJavaScript(`window.__yiPdf.lines(${n})`)
  }

  /** 该页用粗体排的文字 */
  bold(n: number): Promise<string[]> {
    return this.win.webContents.executeJavaScript(`window.__yiPdf.bold(${n})`)
  }

  /** 截取页面的一块（坐标 0–1），PNG；整块空白时返回 null */
  async crop(n: number, rect: PdfRect): Promise<Buffer | null> {
    const url = (await this.win.webContents.executeJavaScript(`window.__yiPdf.crop(${n}, ${JSON.stringify(rect)})`)) as string
    return url ? Buffer.from(url.slice(url.indexOf(',') + 1), 'base64') : null
  }

  /** 同上，给模型看的：JPEG（data URL），比 PNG 小得多 */
  async photo(n: number, rect: PdfRect): Promise<string | null> {
    const png = await this.crop(n, rect)
    return png && 'data:image/jpeg;base64,' + nativeImage.createFromBuffer(png).toJPEG(92).toString('base64')
  }

  async close() {
    try {
      await this.win.webContents.executeJavaScript('window.__yiPdf.close()')
    } catch {
      /* 窗口已不可用 */
    }
    if (!this.win.isDestroyed()) this.win.destroy()
  }
}
