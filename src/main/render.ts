/** 用一个隐藏窗口把稿子照预览的样子排出来，截成图片（复核时和原页对照）。 */
import { BrowserWindow } from 'electron'
import { join } from 'node:path'
import { logger } from './log'

const log = logger('render')
const WIDTH = 900
/** 一张图多高：太高了模型会缩小看，字就糊了 */
const SLICE = 1200
const MAX_SLICES = 5

export class RenderPage {
  private win: Promise<BrowserWindow> | null = null
  /** 只有一个窗口：排完一段截完图，才轮到下一段 */
  private queue: Promise<unknown> = Promise.resolve()
  constructor(private docId: string) {}

  private open(): Promise<BrowserWindow> {
    return (this.win ??= (async () => {
      const win = new BrowserWindow({
        show: false, width: WIDTH, height: SLICE, useContentSize: true,
        webPreferences: { preload: join(__dirname, '../preload/index.js'), sandbox: true, contextIsolation: true, backgroundThrottling: false, offscreen: true }
      })
      try {
        if (process.env.ELECTRON_RENDERER_URL) await win.loadURL(process.env.ELECTRON_RENDERER_URL + '/review.html')
        else await win.loadFile(join(__dirname, '../renderer/review.html'))
        return win
      } catch (e) {
        win.destroy()
        this.win = null
        throw e
      }
    })())
  }

  /** 从上到下切成几张 JPEG（data URL） */
  shots(markdown: string): Promise<string[]> {
    const job = this.queue.then(async () => {
      const win = await this.open()
      const t = performance.now()
      const height = (await win.webContents.executeJavaScript(`window.__yiRender.show(${JSON.stringify(this.docId)}, ${JSON.stringify(markdown)})`)) as number
      const out: string[] = []
      for (let y = 0; y < height && out.length < MAX_SLICES; y += SLICE) {
        const h = Math.min(SLICE, height - y)
        win.setContentSize(WIDTH, Math.max(h, 100))
        // 等这一片画好：滚到位置后隔两帧
        await win.webContents.executeJavaScript(`new Promise((done) => { document.getElementById('root').style.marginTop = '${-y}px'; requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(done, 60))) })`)
        const image = await win.webContents.capturePage({ x: 0, y: 0, width: WIDTH, height: Math.max(h, 100) })
        if (!image.isEmpty()) out.push('data:image/jpeg;base64,' + image.toJPEG(90).toString('base64'))
      }
      await win.webContents.executeJavaScript(`document.getElementById('root').style.marginTop = '0'`)
      log.debug(`排版截图 ${out.length} 张，高 ${height}，${Math.round(performance.now() - t)}ms`)
      return out
    })
    this.queue = job.catch(() => {})
    return job
  }

  async close() {
    const win = await this.win?.catch(() => null)
    if (win && !win.isDestroyed()) win.destroy()
    this.win = null
  }
}
