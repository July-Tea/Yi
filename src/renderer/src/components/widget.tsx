/**
 * 笔记里的组件：跑在沙箱 iframe 里，拿不到 Yi 的任何东西，也不能联网。
 * 高度由它自己报；填过的值、上次的高度记在内存里，滚出去再滚回来还是那样。
 */
import { useEffect, useRef, useState } from 'react'

const heights = new Map<string, number>()
const states = new Map<string, unknown[]>()
const TALLEST = 3000

const VARS = { '--fg': '--foreground', '--muted': '--muted-foreground', '--line': '--border', '--card': '--card', '--accent': '--signal' }
function themeNow() {
  const root = document.documentElement
  const style = getComputedStyle(root)
  return { dark: root.classList.contains('dark'), vars: Object.fromEntries(Object.entries(VARS).map(([to, from]) => [to, style.getPropertyValue(from).trim()])) }
}

interface Props { doc: string; path: string; title: string; 'data-line'?: number }
/** 换了文件就整个重来，不留上一个的样子 */
export const Widget = (p: Props) => <Frame key={`${p.doc}/${p.path}`} {...p} />

function Frame({ doc, path, title, 'data-line': line }: Props) {
  const frame = useRef<HTMLIFrameElement>(null)
  const key = `${doc}/${path}`
  const [height, setHeight] = useState(heights.get(key) ?? 160)
  const [error, setError] = useState('')
  const [src] = useState(() => `yi-widget://w/${encodeURIComponent(doc)}/${encodeURIComponent(path.slice('widgets/'.length))}#${encodeURIComponent(JSON.stringify(themeNow()))}`)
  useEffect(() => {
    const el = frame.current!
    const post = (m: unknown) => el.contentWindow?.postMessage(m, '*') // 沙箱里没有来源可写
    const hear = (e: MessageEvent) => {
      if (e.source !== el.contentWindow || typeof e.data !== 'object' || !e.data) return
      const m = e.data as { yi?: string; height?: unknown; values?: unknown; message?: unknown; x?: unknown; y?: unknown }
      if (m.yi === 'size' && typeof m.height === 'number' && m.height >= 0) { const h = Math.min(TALLEST, Math.max(24, m.height)); heights.set(key, h); setHeight(h) }
      if (m.yi === 'ready') { setError(''); if (states.has(key)) post({ yi: 'state', values: states.get(key) }) }
      if (m.yi === 'state' && Array.isArray(m.values)) states.set(key, m.values.slice(0, 500))
      if (m.yi === 'error') setError(String(m.message ?? ''))
      // 点在里面外面收不到：替它说一声，开着的菜单才会收起来
      if (m.yi === 'down') el.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }))
      if (m.yi === 'menu') { const r = el.getBoundingClientRect(); el.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: r.left + Number(m.x), clientY: r.top + Number(m.y) })) }
    }
    window.addEventListener('message', hear)
    const dress = new MutationObserver(() => post({ yi: 'theme', theme: themeNow() }))
    dress.observe(document.documentElement, { attributes: true, attributeFilter: ['class', 'style'] })
    return () => { window.removeEventListener('message', hear); dress.disconnect() }
  }, [key])
  return (
    <div className="yi-widget" data-widget={path} data-line={line}>
      <iframe ref={frame} src={src} title={title || '组件'} sandbox="allow-scripts" referrerPolicy="no-referrer" style={{ height }} />
      {error && <p role="alert" className="yi-widget-error">组件出错了：{error}</p>}
    </div>
  )
}
