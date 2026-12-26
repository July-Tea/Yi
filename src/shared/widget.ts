/**
 * 笔记里的组件：一个独立的 HTML 文件，放在这篇文档的 widgets/ 下；笔记里只是单独成段的一个普通链接：
 *
 *   [学习率与损失](widgets/学习率与损失-1.html)
 *
 * Yi 把它就地显示成能操作的组件，别的软件里是个点得开的链接。文件写好就不再改，改组件是另存一份、换掉链接，
 * 所以笔记的撤销和历史版本对它一样管用。
 */
const LINK = /^\[([^\]\n]*)\]\(<?(?:\.\/)?(widgets\/[^)\s<>/\\]+\.html)>?\)$/i
export interface WidgetLink { title: string; path: string }
export const widgetOf = (block: string): WidgetLink | null => {
  const m = LINK.exec(block.trim())
  if (!m) return null
  try { return { title: m[1], path: decodeURIComponent(m[2]) } } catch { return { title: m[1], path: m[2] } }
}
export const isWidgetPath = (path: string): boolean => /^widgets\/[^/\\]+\.html$/i.test(path) && !path.includes('..')
export const widgetLink = (title: string, path: string): string => `[${title.replace(/[[\]\n]/g, ' ').trim() || '组件'}](${path})`
/** 文件名：标题里能当文件名的字 */
export const widgetName = (title: string): string => title.normalize('NFC').replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-+|-+$/g, '').slice(0, 40).replace(/-+$/, '') || '组件'

/** 不能联网、不能读本机文件，只能跑写在自己里面的东西。论文正文不可信，照着它写出来的组件也一样 */
export const WIDGET_CSP = "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; media-src data: blob:; base-uri 'none'; form-action 'none'"

/** 自带的样子：单独在浏览器里打开也好看；在 Yi 里颜色跟着应用走（同名的变量由 Yi 换掉） */
const BASE = `:root { color-scheme: light dark; --fg: light-dark(#1f2328, #e6e8eb); --muted: light-dark(#6b7280, #9aa1ab); --line: light-dark(#d9dce1, #363b43); --card: light-dark(#f6f7f9, #1b1e23); --accent: light-dark(#2563c9, #7fb0ff); }
* { box-sizing: border-box; }
html { background: transparent; }
body { margin: 0; padding: 4px; color: var(--fg); font: 14px/1.6 -apple-system, "PingFang SC", system-ui, sans-serif; accent-color: var(--accent); }
button, select, input:not([type=range], [type=checkbox], [type=radio]) { font: inherit; color: inherit; background: var(--card); border: 1px solid var(--line); border-radius: 6px; padding: 4px 10px; }
button { cursor: pointer; }
input[type=range] { width: 100%; margin: 0; }
:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
svg text { fill: currentColor; }`

const escape = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!)
/** 模型给的一段 HTML（或整页）→ 能单独打开的一个文件。 */
export function wrapWidget(title: string, html: string): string {
  const head = `<meta charset="utf-8">\n<meta http-equiv="Content-Security-Policy" content="${WIDGET_CSP}">\n<title>${escape(title)}</title>\n<style>\n${BASE}\n</style>`
  const body = html.trim()
  if (/<html[\s>]/i.test(body)) {
    const open = /<head\b[^>]*>/i.exec(body) ?? /<html\b[^>]*>/i.exec(body)!
    const at = open.index + open[0].length
    return body.slice(0, at) + '\n' + (/^<head/i.test(open[0]) ? head : `<head>\n${head}\n</head>`) + body.slice(at)
  }
  return `<!doctype html>\n<html lang="zh">\n<head>\n${head}\n</head>\n<body>\n${body}\n</body>\n</html>\n`
}

/** 在 Yi 里显示时才加进去的一小段：报高度、跟着换颜色、记住填过的值、把右键交给外面。 */
const RUNTIME = `(() => {
  const say = (m) => parent.postMessage(m, '*')
  const root = document.documentElement
  const theme = (t) => { if (!t) return; root.style.colorScheme = t.dark ? 'dark' : 'light'; for (const k in t.vars) root.style.setProperty(k, t.vars[k]) }
  try { theme(JSON.parse(decodeURIComponent(location.hash.slice(1)))) } catch {}
  const fields = () => [...document.querySelectorAll('input, select, textarea')]
  const value = (f) => (f.type === 'checkbox' || f.type === 'radio' ? f.checked : f.value)
  addEventListener('message', (e) => {
    if (e.source !== parent || !e.data) return
    if (e.data.yi === 'theme') theme(e.data.theme)
    if (e.data.yi === 'state' && Array.isArray(e.data.values)) fields().forEach((f, i) => {
      const v = e.data.values[i]
      if (v === undefined || v === value(f)) return
      if (typeof v === 'boolean') f.checked = v; else f.value = v
      f.dispatchEvent(new Event('input', { bubbles: true })); f.dispatchEvent(new Event('change', { bubbles: true }))
    })
  })
  const keep = () => say({ yi: 'state', values: fields().map(value) })
  addEventListener('input', (e) => e.isTrusted && keep(), true)
  addEventListener('change', (e) => e.isTrusted && keep(), true)
  addEventListener('contextmenu', (e) => { e.preventDefault(); say({ yi: 'menu', x: e.clientX, y: e.clientY }) })
  addEventListener('pointerdown', () => say({ yi: 'down' }), true)
  addEventListener('error', (e) => say({ yi: 'error', message: String(e.message || '').slice(0, 200) }))
  addEventListener('unhandledrejection', (e) => say({ yi: 'error', message: String(e.reason && e.reason.message || e.reason || '').slice(0, 200) }))
  let last = 0, grew = 0
  const size = () => {
    const b = document.body
    if (!b) return
    const s = getComputedStyle(b)
    const h = Math.ceil(Math.max(b.offsetHeight, b.scrollHeight) + parseFloat(s.marginTop) + parseFloat(s.marginBottom))
    if (h === last) return
    // 高度跟着窗口走的写法（100vh 再加边距）会一直涨：涨够了就停
    grew = h > last ? grew + 1 : 0
    if (grew > 40) return
    last = h
    say({ yi: 'size', height: h })
  }
  addEventListener('pointerdown', () => { grew = 0 }, true)
  addEventListener('DOMContentLoaded', () => { document.body.style.overflowY = 'hidden'; new ResizeObserver(size).observe(document.body); new MutationObserver(size).observe(document.body, { childList: true, subtree: true, attributes: true }); size(); say({ yi: 'ready' }) })
})()`
export function servedWidget(file: string): string {
  const at = /<head\b[^>]*>/i.exec(file)
  const script = `<script>${RUNTIME}</script>`
  return at ? file.slice(0, at.index + at[0].length) + script + file.slice(at.index + at[0].length) : script + file
}
export const MISSING_WIDGET = '<!doctype html><html><head><meta charset="utf-8"></head><body style="margin:0;font:13px/1.6 system-ui;color:var(--muted,#888)">找不到这个组件的文件</body></html>'
