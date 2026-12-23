/**
 * 隐藏窗口里的排版页：用预览的同一个组件、同一套样式把一段稿子排出来，供复核时截图和原页对照。
 * 主进程通过 webContents.executeJavaScript 调用 window.__yiRender。
 */
import { createRoot } from 'react-dom/client'
import { flushSync } from 'react-dom'
import { Markdown } from '@/components/markdown'
import '../index.css'

const root = createRoot(document.getElementById('root')!)
// 看的是整块内容：不要预览里「屏外不排版」和限高的滚动条
document.body.style.cssText = 'margin:0;overflow:visible;background:#fff'

const api = {
  /** 排好并等图片、字体到齐，返回总高度 */
  async show(docId: string, text: string): Promise<number> {
    flushSync(() => root.render(<div style={{ padding: 32 }}><Markdown key={Math.random()} docId={docId}>{text}</Markdown></div>))
    const loaded = [...document.images].map((img) => img.decode().catch(() => {}))
    await Promise.race([Promise.all([document.fonts.ready, ...loaded]), new Promise((done) => setTimeout(done, 8000))])
    return Math.ceil(document.getElementById('root')!.getBoundingClientRect().height)
  }
}

;(window as unknown as { __yiRender: typeof api }).__yiRender = api
