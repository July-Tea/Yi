/**
 * 笔记里的网页：跑在沙箱 iframe 里，拿不到 Yi 的任何东西，也不能联网。
 * 宽度跟着笔记，高度由它自己报；颜色、字体用笔记正在用的那套。填过的值、上次的高度记在内存里，滚出去再滚回来还是那样。
 */
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Maximize2 } from 'lucide-react'
import { embedUrl } from '@shared/embed'
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog'

const heights = new Map<string, number>()
const states = new Map<string, unknown[]>()
const TALLEST = 6000

const VARS = { '--bg': '--background', '--fg': '--foreground', '--muted': '--muted-foreground', '--line': '--border', '--card': '--card', '--soft': '--muted', '--accent': '--signal', '--warn': '--warn', '--bad': '--destructive' }
/** 从放它的地方取：纸张底色、阅读字体字号都跟着正文 */
function themeOf(el: Element) {
  const s = getComputedStyle(el)
  const size = parseFloat(s.fontSize)
  return { dark: document.documentElement.classList.contains('dark'), vars: {
    ...Object.fromEntries(Object.entries(VARS).map(([to, from]) => [to, s.getPropertyValue(from).trim()])),
    '--font': s.fontFamily, '--size': size + 'px', '--leading': String(Math.round((parseFloat(s.lineHeight) / size) * 1000) / 1000 || 1.85)
  } }
}

interface Props { doc: string; path: string; title: string; 'data-line'?: number }
/** 换了文件就整个重来，不留上一个的样子 */
export const Embed = (p: Props) => <Inline key={`${p.doc}/${p.path}`} {...p} />

function Inline({ doc, path, title, 'data-line': line }: Props) {
  const [large, setLarge] = useState(false)
  const back = useRef<() => void>(null)
  return (
    <div className="yi-embed" data-embed={path} data-line={line}>
      <Frame doc={doc} path={path} title={title} back={back} />
      <button type="button" className="yi-embed-open" data-embed-open="" aria-label="放大查看" title="放大查看" onClick={() => setLarge(true)}><Maximize2 /></button>
      <Dialog open={large} onOpenChange={(open) => { setLarge(open); if (!open) back.current?.() }}>
        <DialogContent className="yi-paper block max-h-[92vh] w-[min(1100px,94vw)] max-w-none overflow-y-auto p-0 sm:max-w-none" aria-describedby={undefined}>
          <DialogTitle className="sr-only">{title || '网页'}</DialogTitle>
          <div className="reading px-10 py-12"><div className="yi-embed"><Frame doc={doc} path={path} title={title} large /></div></div>
        </DialogContent>
      </Dialog>
    </div>
  )
}

function Frame({ doc, path, title, large = false, back }: { doc: string; path: string; title: string; large?: boolean; /** 放大看的时候动过：关掉后让原处跟上 */ back?: React.RefObject<(() => void) | null> }) {
  const frame = useRef<HTMLIFrameElement>(null)
  const key = `${doc}/${path}`
  const place = key + (large ? '|large' : '')
  const [height, setHeight] = useState(heights.get(place) ?? 160)
  const [ready, setReady] = useState(false)
  const [error, setError] = useState('')
  const [src, setSrc] = useState<string>()
  // 第一次就带着颜色去，不会先闪一下别的样子
  useLayoutEffect(() => setSrc(`${embedUrl(doc, path)}#${encodeURIComponent(JSON.stringify(themeOf(frame.current!)))}`), [doc, path])
  useEffect(() => {
    const el = frame.current!
    const post = (m: unknown) => el.contentWindow?.postMessage(m, '*') // 沙箱里没有来源可写
    const fill = () => { if (states.has(key)) post({ yi: 'state', values: states.get(key) }) }
    if (back) back.current = fill
    let worn = ''
    const wear = () => { const theme = themeOf(el); const now = JSON.stringify(theme); if (now !== worn) { worn = now; post({ yi: 'theme', theme }) } }
    const hear = (e: MessageEvent) => {
      if (e.source !== el.contentWindow || typeof e.data !== 'object' || !e.data) return
      const m = e.data as { yi?: string; height?: unknown; values?: unknown; message?: unknown; x?: unknown; y?: unknown }
      if (m.yi === 'size' && typeof m.height === 'number' && m.height >= 0) { const h = Math.min(TALLEST, Math.max(24, m.height)); heights.set(place, h); setHeight(h) }
      if (m.yi === 'ready') { setError(''); setReady(true); wear(); fill() }
      if (m.yi === 'state' && Array.isArray(m.values)) states.set(key, m.values.slice(0, 500))
      if (m.yi === 'error') setError(String(m.message ?? ''))
      // 点在里面外面收不到：替它说一声，开着的菜单才会收起来
      if (m.yi === 'down') el.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }))
      if (m.yi === 'menu' && !large) { const r = el.getBoundingClientRect(); el.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: r.left + Number(m.x), clientY: r.top + Number(m.y) })) }
    }
    window.addEventListener('message', hear)
    const dress = new MutationObserver(wear)
    dress.observe(document.documentElement, { attributes: true, attributeFilter: ['class', 'style', 'data-paper'] })
    return () => { window.removeEventListener('message', hear); dress.disconnect() }
  }, [key, place, large, back])
  return (
    <>
      <iframe ref={frame} src={src} title={title || '网页'} sandbox="allow-scripts" referrerPolicy="no-referrer" data-ready={ready || undefined} style={{ height }} />
      {error && <p role="alert" className="yi-embed-error">网页出错了：{error}</p>}
    </>
  )
}
