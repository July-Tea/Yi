/**
 * 笔记里的网页：一份独立的 HTML，放在这篇文档的 html/ 下；笔记里只是单独成段的一个普通链接：
 *
 *   [学习率与损失](html/学习率与损失-1.html)
 *
 * Yi 把它就地显示出来，别的软件里是个点得开的链接。文件写好就不再改，改动是另存一份、换掉链接，
 * 所以笔记的撤销和历史版本对它一样管用。
 *
 * 文件里只有写的人自己的源码。颜色字体的变量、报高度的脚本、自带的库都在显示时才加（composePage）。
 * 0.6.5 以前的放在 widgets/ 下，文件里已经包好了一层，照原样显示（servedLegacy）。
 */
const LINK = /^\[([^\]\n]*)\]\(<?(?:\.\/)?((?:html|widgets)\/[^)\s<>/\\]+\.html)>?\)$/i
export interface EmbedLink { title: string; path: string }
export const embedOf = (block: string): EmbedLink | null => {
  const m = LINK.exec(block.trim())
  if (!m) return null
  try { return { title: m[1], path: decodeURIComponent(m[2]) } } catch { return { title: m[1], path: m[2] } }
}
export const isEmbedPath = (path: string): boolean => /^(?:html|widgets)\/[^/\\]+\.html$/i.test(path) && !path.includes('..')
export const isLegacyPath = (path: string): boolean => /^widgets\//i.test(path)
export const embedLink = (title: string, path: string): string => `[${title.replace(/[[\]\n]/g, ' ').trim() || '网页'}](${path})`
/** 文件名：标题里能当文件名的字 */
export const embedName = (title: string): string => title.normalize('NFC').replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-+|-+$/g, '').slice(0, 40).replace(/-+$/, '') || '网页'
/** 放进 iframe 的地址。html/ 下的直接挂在文档名后面，里面写 assets/x.png 就正好指到这篇的图片 */
export const embedUrl = (doc: string, path: string): string => `yi-html://w/${encodeURIComponent(doc)}/${isLegacyPath(path) ? 'widgets/' : ''}${encodeURIComponent(path.slice(path.indexOf('/') + 1))}`

/** 不能联网、不能读本机文件，只能跑写在自己里面的东西和看这篇论文的图片。论文正文不可信，照着它写出来的网页也一样 */
export const htmlCsp = (images = ''): string => `default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:${images && ' ' + images}; font-src data:; media-src data: blob:; base-uri 'none'; form-action 'none'`

/**
 * 打底的样子，全在 @layer 里：网页自己写的任何样式都盖得过它，所以只是起点，不是限制。
 * 变量在 Yi 里由外面换成笔记正在用的颜色和字体；单独在浏览器里打开时用这里的。
 */
const BASE = `@font-face { font-family: "Yi Latin Serif"; src: local("IowanOldStyle-Roman"), local("Charter-Roman"); unicode-range: U+0020-024F; }
@font-face { font-family: "Yi Latin Serif"; font-weight: 600 900; src: local("IowanOldStyle-Bold"), local("Charter-Bold"); unicode-range: U+0020-024F; }
@font-face { font-family: "Yi Latin Serif"; font-style: italic; src: local("IowanOldStyle-Italic"), local("Charter-Italic"); unicode-range: U+0020-024F; }
@font-face { font-family: "Yi Latin Serif"; font-style: italic; font-weight: 600 900; src: local("IowanOldStyle-BoldItalic"), local("Charter-BoldItalic"); unicode-range: U+0020-024F; }
@layer yi {
:root {
  color-scheme: light dark;
  --bg: light-dark(oklch(.995 0 0), oklch(.17 0 0)); --fg: light-dark(oklch(.15 0 0), oklch(.95 0 0)); --muted: light-dark(oklch(.48 0 0), oklch(.7 0 0));
  --line: light-dark(oklch(.915 0 0), oklch(1 0 0 / 14%)); --card: light-dark(oklch(1 0 0), oklch(.205 0 0)); --soft: light-dark(oklch(.962 0 0), oklch(.25 0 0));
  --accent: light-dark(oklch(.52 .075 200), oklch(.74 .08 195)); --good: light-dark(#007a14, #3cc451); --warn: light-dark(#96600a, #e0a63c); --bad: light-dark(oklch(.56 .17 27), oklch(.68 .15 25));
  --c1: light-dark(#257de0, #338ced); --c2: light-dark(#f47230, #e76624); --c3: light-dark(#00b894, #00a888); --c4: light-dark(#f2a600, #d28e05); --c5: light-dark(#ee7fac, #e24d8b); --c6: light-dark(#008a17, #0aac23);
  --font: "Yi Latin Serif", "Source Han Serif SC", "Noto Serif CJK SC", "Songti SC", "STSong", serif;
  --ui: -apple-system, BlinkMacSystemFont, "PingFang SC", "Noto Sans CJK SC", system-ui, sans-serif; --mono: ui-monospace, "SF Mono", Menlo, monospace;
  --size: 16px; --leading: 1.85;
}
*, ::before, ::after { box-sizing: border-box; }
html { margin: 0 !important; padding: 4px !important; background: transparent; -webkit-text-size-adjust: none; }
body { margin: 0; min-height: 0 !important; height: auto !important; display: flow-root; color: var(--fg); font-family: var(--font); font-size: var(--size); line-height: var(--leading); overflow-wrap: break-word; text-autospace: normal; text-spacing-trim: trim-start; accent-color: var(--accent); }
body > :nth-child(1 of :not(style, script, link, meta, template)) { margin-top: 0; }
body > :nth-last-child(1 of :not(style, script, link, meta, template)) { margin-bottom: 0; }
h1, h2, h3, h4 { line-height: 1.35; font-weight: 600; margin: 1.1em 0 .4em; text-wrap: balance; }
h1 { font-size: 1.35em; } h2 { font-size: 1.2em; } h3 { font-size: 1.07em; } h4 { font-size: 1em; }
p { margin: .8em 0; }
small, figcaption { font-size: .84em; color: var(--muted); }
figure { margin: 1em 0; }
a { color: inherit; text-underline-offset: .2em; }
hr { border: 0; border-top: 1px solid var(--line); margin: 1.6em 0; }
code, pre { font-family: var(--mono); font-size: .86em; }
pre { background: var(--soft); border-radius: .6rem; padding: .9em 1.1em; line-height: 1.6; overflow-x: auto; }
img, svg, canvas, video { max-width: 100%; }
img, video { height: auto; }
svg:not([fill]) { fill: currentColor; }
svg:not([font-family]) { font-family: var(--ui); }
table { width: 100%; border-collapse: collapse; font-size: .95em; line-height: 1.5; font-variant-numeric: tabular-nums; border-block: 1.5px solid var(--fg); }
th, td { padding: .5em .75em; text-align: left; }
th { font-weight: 600; } thead tr:last-child > * { border-bottom: 1px solid var(--muted); }
button, select, textarea, input:not([type=range], [type=checkbox], [type=radio], [type=color]) { font: 500 .84em/1.5 var(--ui); color: inherit; background: var(--card); border: 1px solid var(--line); border-radius: .5rem; padding: .35em .8em; }
button { cursor: pointer; transition: background-color 120ms; }
button:hover:not(:disabled) { background: var(--soft); }
button:is([aria-pressed=true], [aria-selected=true], [aria-current]:not([aria-current=false])) { background: var(--fg); color: var(--bg); border-color: var(--fg); }
button:disabled { opacity: .45; cursor: default; }
label, output, legend { font-family: var(--ui); font-size: .84em; }
label :is(label, output, button, select, input) { font-size: 1em; }
output { font-variant-numeric: tabular-nums; }
input[type=checkbox], input[type=radio] { margin: 0 .35em 0 0; vertical-align: -.1em; }
input[type=range] { appearance: none; width: 100%; height: 22px; margin: 0; background: none; cursor: pointer; }
input[type=range]::-webkit-slider-runnable-track { height: 4px; border-radius: 2px; background: color-mix(in oklch, var(--fg) 16%, transparent); }
input[type=range]::-webkit-slider-thumb { appearance: none; width: 16px; height: 16px; margin-top: -6px; border-radius: 50%; background: var(--accent); border: 2px solid var(--bg); box-shadow: 0 0 0 1px var(--accent); }
:focus-visible { outline: 2px solid color-mix(in oklch, var(--accent) 70%, transparent); outline-offset: 2px; border-radius: 4px; }
input[type=range]:focus-visible { outline: none; }
input[type=range]:focus-visible::-webkit-slider-thumb { box-shadow: 0 0 0 1px var(--accent), 0 0 0 5px color-mix(in oklch, var(--accent) 30%, transparent); }
summary { cursor: pointer; }
.katex-display { overflow-x: auto; overflow-y: hidden; }
@media (prefers-reduced-motion: reduce) { *, ::before, ::after { animation-duration: .01ms !important; animation-iteration-count: 1 !important; transition-duration: .01ms !important; } }
}`

const escape = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!)

/** 在 Yi 里显示时才加进去的一小段：报高度、跟着换颜色、记住填过的值、把右键交给外面。 */
const RUNTIME = `(() => {
  for (const k of ['RTCPeerConnection', 'webkitRTCPeerConnection', 'WebTransport']) delete window[k] // 策略管不到的联网办法
  const say = (m) => parent.postMessage(m, '*')
  const root = document.documentElement
  const theme = (t) => { if (!t) return; root.style.colorScheme = t.dark ? 'dark' : 'light'; for (const k in t.vars) root.style.setProperty(k, t.vars[k]); dispatchEvent(new Event('yi:theme')) }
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
    const s = getComputedStyle(b), o = getComputedStyle(root)
    const h = Math.ceil(Math.max(b.offsetHeight, b.scrollHeight) + parseFloat(s.marginTop) + parseFloat(s.marginBottom) + parseFloat(o.paddingTop) + parseFloat(o.paddingBottom))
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
const SCRIPT = `<script>${RUNTIME}</script>`

/** 网页里写 <script src="lib/d3.js"></script> 就能用的，都随 Yi 自带 */
export const LIBS = ['d3', 'katex'] as const
export type Lib = (typeof LIBS)[number]
const LIB_TAG = /<script\b[^>]*?\bsrc\s*=\s*["']?(?:\.\/)?lib\/([\w.-]+?)(?:\.min)?\.js["']?[^>]*>\s*<\/script\s*>/gi
export const libsIn = (source: string): Lib[] => LIBS.filter((l) => [...source.matchAll(LIB_TAG)].some((m) => m[1].toLowerCase() === l))

/**
 * 源码（一段或整页都行）→ 能显示的整页。libs 是用到的库的内容（HTML 片段）。
 * live：在 Yi 里显示，带上报高度的脚本；不然是单独打开、导出的那一份，策略写在文件里。
 */
export function composePage(title: string, source: string, { libs = {}, live = true }: { libs?: Partial<Record<Lib, string>>; live?: boolean } = {}): string {
  const body = source.trim().replace(LIB_TAG, (all, name: string) => libs[name.toLowerCase() as Lib] ?? all)
  const head = `<meta charset="utf-8">\n<meta name="viewport" content="width=device-width">\n${live ? '' : `<meta http-equiv="Content-Security-Policy" content="${htmlCsp()}">\n`}<title>${escape(title)}</title>\n${live ? SCRIPT + '\n' : ''}<style>\n${BASE}\n${live ? '' : '@layer yi { html { background: var(--bg); } body { max-width: 46em; margin-inline: auto !important; padding: 2rem 1rem; } }\n'}</style>`
  if (/<html[\s>]/i.test(body)) {
    const open = /<head\b[^>]*>/i.exec(body) ?? /<html\b[^>]*>/i.exec(body)!
    const at = open.index + open[0].length
    return body.slice(0, at) + '\n' + (/^<head/i.test(open[0]) ? head : `<head>\n${head}\n</head>`) + body.slice(at)
  }
  return `<!doctype html>\n<html lang="zh">\n<head>\n${head}\n</head>\n<body>\n${body}\n</body>\n</html>\n`
}

/** 以前的文件已经包好了，只加上报高度的脚本 */
export function servedLegacy(file: string): string {
  const at = /<head\b[^>]*>/i.exec(file)
  return at ? file.slice(0, at.index + at[0].length) + SCRIPT + file.slice(at.index + at[0].length) : SCRIPT + file
}
/** 以前的文件去掉当时包的那一层，剩下写的人自己的源码 */
export function legacySource(file: string): string {
  const bare = file.replace(/\n?<meta charset="utf-8">\n<meta http-equiv="Content-Security-Policy"[^>]*>\n<title>[^<]*<\/title>\n<style>[\s\S]*?<\/style>/, '')
  const m = /^<!doctype html>\n<html lang="zh">\n<head>\s*<\/head>\n<body>\n([\s\S]*)\n<\/body>\n<\/html>\s*$/.exec(bare)
  return (m ? m[1] : bare).trim()
}
export const MISSING = '<p style="margin:0"><small>找不到这个网页的文件</small></p>'
