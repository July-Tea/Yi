/**
 * 动像素的地方：一个不可见的窗口里用 <canvas> 解码、变换、再编码。
 * 不引入原生依赖，也不启动任何外部程序；图片数据只在本进程内来回，不联网。
 */
import { BrowserWindow } from 'electron'
import { extname } from 'node:path'
import { logger } from './log'
import { MIME, type EngineResult, type ImageEngine, type ImageOp } from './images'

const log = logger('image')

/** 在窗口里执行的脚本。参数以 JSON 嵌入；出错抛带中文说明的 Error。 */
const SCRIPT = (src: string, op: unknown, outMime: string) => `(async () => {
  const src = ${JSON.stringify(src)}, op = ${JSON.stringify(op)}, outMime = ${JSON.stringify(outMime)}
  const img = new Image()
  await new Promise((ok, no) => { img.onload = ok; img.onerror = () => no(new Error('无法解码这张图片')); img.src = src })
  const W = img.naturalWidth, H = img.naturalHeight
  const draw = (w, h, paint) => {
    w = Math.round(w); h = Math.round(h)
    if (w < 1 || h < 1) throw new Error('结果的宽或高不到 1 像素')
    const c = document.createElement('canvas'); c.width = w; c.height = h
    const g = c.getContext('2d'); g.imageSmoothingQuality = 'high'
    if (outMime === 'image/jpeg') { g.fillStyle = '#fff'; g.fillRect(0, 0, w, h) }
    paint(g, w, h)
    return c
  }
  let c
  if (op.op === 'view') {
    const k = Math.min(1, op.maxEdge / Math.max(W, H))
    c = draw(W * k, H * k, (g, w, h) => g.drawImage(img, 0, 0, w, h))
  } else if (op.op === 'crop') {
    let { x, y, width, height } = op
    if (op.unit === 'ratio') { x *= W; y *= H; width *= W; height *= H }
    x = Math.round(x); y = Math.round(y); width = Math.round(width); height = Math.round(height)
    if (x + width > W || y + height > H) throw new Error('裁切区域超出图片范围（图片是 ' + W + '×' + H + '）')
    c = draw(width, height, (g) => g.drawImage(img, x, y, width, height, 0, 0, width, height))
  } else if (op.op === 'rotate') {
    const r = op.degrees * Math.PI / 180, s = Math.abs(Math.sin(r)), co = Math.abs(Math.cos(r))
    const w = Math.round(W * co + H * s), h = Math.round(W * s + H * co)
    c = draw(w, h, (g) => { g.translate(w / 2, h / 2); g.rotate(r); g.drawImage(img, -W / 2, -H / 2) })
  } else if (op.op === 'flip') {
    c = draw(W, H, (g) => { op.axis === 'horizontal' ? (g.translate(W, 0), g.scale(-1, 1)) : (g.translate(0, H), g.scale(1, -1)); g.drawImage(img, 0, 0) })
  } else if (op.op === 'resize') {
    let w = op.width, h = op.height
    if (op.scale !== undefined) { w = W * op.scale; h = H * op.scale }
    else if (w === undefined) w = W * h / H
    else if (h === undefined) h = H * w / W
    c = draw(w, h, (g, cw, ch) => g.drawImage(img, 0, 0, cw, ch))
  } else if (op.op === 'trim') {
    const probe = document.createElement('canvas'); probe.width = W; probe.height = H
    const pg = probe.getContext('2d', { willReadFrequently: true }); pg.drawImage(img, 0, 0)
    const d = pg.getImageData(0, 0, W, H).data, t = op.tolerance
    const blank = (i) => d[i + 3] <= t || (d[i] >= 255 - t && d[i + 1] >= 255 - t && d[i + 2] >= 255 - t)
    let x0 = W, y0 = H, x1 = -1, y1 = -1
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if (!blank((y * W + x) * 4)) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y }
    if (x1 < 0) throw new Error('整张图都是空白，没有可保留的内容')
    x0 = Math.max(0, x0 - op.padding); y0 = Math.max(0, y0 - op.padding); x1 = Math.min(W - 1, x1 + op.padding); y1 = Math.min(H - 1, y1 + op.padding)
    c = draw(x1 - x0 + 1, y1 - y0 + 1, (g) => g.drawImage(img, x0, y0, x1 - x0 + 1, y1 - y0 + 1, 0, 0, x1 - x0 + 1, y1 - y0 + 1))
  } else throw new Error('未知操作')
  return { url: c.toDataURL(outMime, 0.95), width: c.width, height: c.height, srcWidth: W, srcHeight: H }
})()`

export const imageEngine: ImageEngine = {
  async run(input: Buffer, ext: string, op: ImageOp | { op: 'view'; maxEdge: number }): Promise<EngineResult> {
    const mime = MIME[ext.toLowerCase()]
    if (!mime) throw new Error(`不支持 ${ext} 格式`)
    const t = performance.now()
    const win = new BrowserWindow({ show: false, width: 800, height: 600, webPreferences: { sandbox: true, contextIsolation: true, backgroundThrottling: false } })
    try {
      await win.loadURL('about:blank')
      const srcMime = ext.toLowerCase() === '.gif' ? 'image/gif' : ext.toLowerCase() === '.bmp' ? 'image/bmp' : mime
      const out = (await win.webContents.executeJavaScript(SCRIPT(`data:${srcMime};base64,${input.toString('base64')}`, op, mime))) as { url: string; width: number; height: number; srcWidth: number; srcHeight: number }
      const data = Buffer.from(out.url.slice(out.url.indexOf(',') + 1), 'base64')
      log.info(`${op.op} ${ext} ${out.srcWidth}×${out.srcHeight} → ${out.width}×${out.height}，${Math.round(performance.now() - t)}ms`)
      return { data, width: out.width, height: out.height, srcWidth: out.srcWidth, srcHeight: out.srcHeight }
    } catch (e) {
      // executeJavaScript 抛出的错误带着 "Error: " 前缀和包装，只留脚本里写的那句中文
      throw new Error(String((e as Error).message ?? e).replace(/^.*?Error:\s*/s, '').trim() || '图片处理失败')
    } finally {
      if (!win.isDestroyed()) win.destroy()
    }
  }
}
