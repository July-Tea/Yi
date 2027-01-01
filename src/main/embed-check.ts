/** 放进笔记之前先在隐藏窗口里真的排一遍：明暗、宽窄各看一次，把报错、溢出、看不清的字找出来。内容不进日志。 */
import { randomUUID } from 'node:crypto'
import { BrowserWindow } from 'electron'
import { embedUrl } from '@shared/embed'
import { holdTrial } from './embeds'
import { logger, ms } from './log'

const log = logger('html')
export interface HtmlShot { name: string; height: number; image: string }
export interface HtmlReport {
  /** 坏了：不能放进笔记 */
  broken: string[]
  /** 看着不对：该改，确实没问题也可以放 */
  flaws: string[]
  shots: HtmlShot[]
}
const VIEWS = [
  { name: '亮色宽栏', width: 680, dark: false }, { name: '暗色宽栏', width: 680, dark: true },
  { name: '亮色窄栏', width: 320, dark: false }, { name: '暗色窄栏', width: 320, dark: true }
]
const LIMIT = 8000
const TALLEST = 2400

/** 在页面里量：横向溢出、字太小、对比度不够、文字压在一起、算坏了的数。 */
const MEASURE = `(() => {
  const out = []
  const root = document.documentElement
  const brief = (s) => '「' + s.trim().replace(/\\s+/g, ' ').slice(0, 24) + '」'
  const words = document.body.innerText
  if (!words.trim() && !document.querySelector('svg, canvas, img, video')) return { blank: true, flaws: [] }
  if (root.scrollWidth > root.clientWidth + 1) {
    const clipped = (el) => { for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) if (getComputedStyle(p).overflowX !== 'visible') return true }
    const wide = [...document.body.querySelectorAll('*')].filter((el) => el.getBoundingClientRect().right > root.clientWidth + 1 && !clipped(el)).at(-1)
    out.push('内容比栏宽，横向溢出了 ' + (root.scrollWidth - root.clientWidth) + 'px' + (wide ? '：<' + wide.tagName.toLowerCase() + (wide.id ? ' id="' + wide.id + '"' : wide.getAttribute('class') ? ' class="' + wide.getAttribute('class') + '"' : '') + '>' : ''))
  }
  const bad = /\\bNaN\\b|\\bundefined\\b|\\[object \\w+\\]|(?:^|\\s)-?Infinity\\b/.exec(words)
  if (bad) out.push('页面上出现了 ' + bad[0].trim())
  const raw = /\\$[^$\\n]*\\\\[a-zA-Z]+[^$\\n]*\\$/.exec(words)
  if (raw) out.push('有公式没排出来：' + brief(raw[0]))

  const pen = Object.assign(document.createElement('canvas'), { width: 1, height: 1 }).getContext('2d', { willReadFrequently: true })
  const seen = new Map()
  const rgba = (c) => { if (!seen.has(c)) { pen.clearRect(0, 0, 1, 1); pen.fillStyle = '#000'; pen.fillStyle = c; pen.fillRect(0, 0, 1, 1); const d = pen.getImageData(0, 0, 1, 1).data; seen.set(c, [d[0], d[1], d[2], d[3] / 255]) } return seen.get(c) }
  const over = (a, b) => [0, 1, 2].map((i) => a[i] * a[3] + b[i] * (1 - a[3])).concat(1)
  const lum = (c) => { const [r, g, b] = c.map((v) => { v /= 255; return v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4 }); return .2126 * r + .7152 * g + .0722 * b }
  const swatch = document.body.appendChild(Object.assign(document.createElement('i'), { style: 'position:absolute;background:var(--bg)' }))
  const page = rgba(getComputedStyle(swatch).backgroundColor); swatch.remove()
  const SHAPE = /^(?:rect|circle|ellipse|path|polygon)$/
  const faint = (el) => { let o = 1; for (let p = el; p; p = p.parentElement) o *= +getComputedStyle(p).opacity; return o }
  /** 字底下是什么颜色；说不准（图片、画布、渐变）时返回 null */
  const ground = (el, x, y) => {
    const layers = []
    for (const e of document.elementsFromPoint(x, y)) {
      if (e === el || (e.ownerSVGElement && /^(?:text|tspan)$/.test(e.tagName))) { if (e.ownerSVGElement) continue }
      if (/^(?:IMG|CANVAS|VIDEO|image)$/.test(e.tagName)) return null
      const s = getComputedStyle(e)
      if (e.ownerSVGElement) {
        if (!SHAPE.test(e.tagName) || s.fill === 'none') continue
        if (s.fill.startsWith('url')) return null
        const c = rgba(s.fill); layers.push([c[0], c[1], c[2], c[3] * +s.fillOpacity * faint(e)])
      } else {
        if (s.backgroundImage !== 'none') return null
        const c = rgba(s.backgroundColor); if (c[3]) layers.push([c[0], c[1], c[2], c[3] * faint(e)])
      }
      if (layers.at(-1)?.[3] >= .99) break
    }
    return layers.reverse().reduce((below, c) => over(c, below), page)
  }
  const dim = new Map(), tiny = new Map(), labels = []
  const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT)
  for (let n, count = 0; (n = walk.nextNode()) && count < 600;) {
    const el = n.parentElement
    if (!n.data.trim() || el.closest('script, style, option, .katex-mathml, [aria-hidden=true]:not(svg, svg *, .katex *)') || !el.checkVisibility({ opacityProperty: true, visibilityProperty: true })) continue
    const range = document.createRange(); range.selectNodeContents(n)
    const r = range.getBoundingClientRect()
    if (r.width < 1 || r.height < 1) continue
    count++
    const s = getComputedStyle(el), svg = el.closest('svg')
    const scale = svg && el.getScreenCTM ? Math.abs(el.getScreenCTM().a) || Math.hypot(el.getScreenCTM().a, el.getScreenCTM().b) : 1
    const px = parseFloat(s.fontSize) * scale
    const math = el.closest('.katex')
    if (px < 10.5 && !math && !el.closest('sub, sup')) tiny.set(Math.round(px * 10) / 10, n.data)
    if (svg && el.closest('text')) labels.push({ r: el.closest('text').getBoundingClientRect(), el: el.closest('text'), text: el.closest('text').textContent })
    const x = r.left + r.width / 2, y = r.top + r.height / 2
    if (x < 0 || y < 0 || x > innerWidth || y > innerHeight || el.closest(':disabled')) continue
    const back = ground(el, x, y)
    if (!back) continue
    const c = rgba(svg && el.closest('text') ? s.fill : s.color)
    const a = lum(over([c[0], c[1], c[2], c[3] * faint(el)], back)), b = lum(back)
    const ratio = (Math.max(a, b) + .05) / (Math.min(a, b) + .05)
    if (ratio < 3) dim.set(n.data.trim().slice(0, 24), Math.round(ratio * 10) / 10)
  }
  for (const [t, ratio] of [...dim].slice(0, 5)) out.push('字和底色太接近（对比度 ' + ratio + '，至少要 3）：' + brief(t))
  for (const [size, t] of [...tiny].slice(0, 3)) out.push('字太小（显示出来只有 ' + size + 'px）：' + brief(t))
  const texts = labels.filter((l, i) => labels.findIndex((m) => m.el === l.el) === i).slice(0, 200)
  let hits = 0
  texts.forEach((a, i) => texts.slice(i + 1).forEach((b) => {
    const w = Math.min(a.r.right, b.r.right) - Math.max(a.r.left, b.r.left), h = Math.min(a.r.bottom, b.r.bottom) - Math.max(a.r.top, b.r.top)
    if (w > 2 && h > Math.min(a.r.height, b.r.height) * .3 && hits++ < 3) out.push('图里的文字压在一起：' + brief(a.text) + '和' + brief(b.text))
  }))
  return { blank: false, flaws: out }
})()`
/** 内容有多高：和显示时 iframe 量的是同一个数 */
const HEIGHT = `(() => { const b = document.body, s = getComputedStyle(b), o = getComputedStyle(document.documentElement); return Math.ceil(Math.max(b.offsetHeight, b.scrollHeight) + parseFloat(s.marginTop) + parseFloat(s.marginBottom) + parseFloat(o.paddingTop) + parseFloat(o.paddingBottom)) })()`
/** 每个能动的都动一动，看会不会出错 */
const POKE = `(async () => {
  const fire = (f) => { f.dispatchEvent(new Event('input', { bubbles: true })); f.dispatchEvent(new Event('change', { bubbles: true })) }
  for (const f of [...document.querySelectorAll('input[type=range]')].slice(0, 12)) { const old = f.value; for (const v of [f.min || 0, f.max || 100, old]) { f.value = v; fire(f) } }
  for (const f of [...document.querySelectorAll('select')].slice(0, 6)) for (const o of [...f.options].slice(0, 12)) { f.value = o.value; fire(f) }
  for (const f of [...document.querySelectorAll('input[type=checkbox], input[type=radio], button, summary')].slice(0, 24)) if (f.isConnected && !f.disabled) { f.click(); await new Promise((r) => setTimeout(r, 15)) }
})()`
const rest = (n: number) => new Promise((r) => setTimeout(r, n))
const WORLD = 991

async function look(url: string, view: (typeof VIEWS)[number], act: string, poke: boolean, broken: Set<string>): Promise<{ flaws: string[]; shot?: HtmlShot }> {
  const win = new BrowserWindow({
    show: false, frame: false, width: view.width, height: 800, useContentSize: true, enableLargerThanScreen: true, backgroundColor: view.dark ? '#101010' : '#fdfdfd',
    webPreferences: { offscreen: true, sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false, spellcheck: false }
  })
  const wc = win.webContents
  wc.setWebRTCIPHandlingPolicy('disable_non_proxied_udp')
  wc.setWindowOpenHandler(() => ({ action: 'deny' }))
  wc.on('will-navigate', (e) => { e.preventDefault(); broken.add('网页想跳到别处去，这里不行') })
  wc.on('will-frame-navigate', (e) => e.preventDefault())
  wc.on('console-message', (e) => { if (e.level === 'error') broken.add(e.message.replace(/^Uncaught (?:\(in promise\) )?/, '').replace(/yi-html:\/\/\S+/g, '').slice(0, 300)) })
  wc.on('render-process-gone', () => broken.add('网页崩溃了'))
  const read = <T>(code: string) => wc.executeJavaScriptInIsolatedWorld(WORLD, [{ code }]) as Promise<T>
  const fit = async () => { const h = Math.min(TALLEST, Math.max(24, await read<number>(HEIGHT))); win.setContentSize(view.width, h); return h }
  let timer: NodeJS.Timeout | undefined
  const late = new Promise<never>((_r, reject) => { timer = setTimeout(() => reject(new Error('late')), LIMIT) })
  const work = async () => {
    wc.setFrameRate(30)
    await win.loadURL(`${url}?${view.width}${view.dark ? 'd' : 'l'}#${encodeURIComponent(JSON.stringify({ dark: view.dark, vars: {} }))}`)
    await read('document.fonts.ready.then(() => true)')
    await rest(150)
    if (act) {
      await wc.executeJavaScript(`(async () => { ${act}\n})().then(() => true)`, true).catch((e) => broken.add('act 里的代码出错：' + String(e?.message ?? e).slice(0, 200)))
      await rest(450)
    }
    await fit()
    await rest(120)
    const height = await fit() // 换了高度又长高的，再跟一次
    await rest(120)
    const found = await read<{ blank: boolean; flaws: string[] }>(MEASURE)
    if (found.blank) broken.add('打开是空白的')
    const shot = { name: view.name, height, image: (await wc.capturePage()).toJPEG(82).toString('base64') }
    if (poke) { await wc.executeJavaScript(POKE, true).catch(() => {}); await rest(200); const after = await read<{ flaws: string[] }>(MEASURE); found.flaws.push(...after.flaws.filter((f) => !found.flaws.includes(f)).map((f) => '操作以后' + f)) }
    return { flaws: found.flaws.map(String), shot }
  }
  const job = work()
  job.catch(() => {})
  try { return await Promise.race([job, late]) } catch (e) {
    broken.add((e as Error).message === 'late' ? '网页卡住了，可能有停不下来的循环' : '网页没有打开')
    return { flaws: [] }
  } finally {
    clearTimeout(timer)
    if (!win.isDestroyed()) win.destroy()
  }
}

/** act：拍之前先在网页里跑的一段脚本，看点开、拖动以后的样子 */
export async function checkHtml(id: string, source: string, act = ''): Promise<HtmlReport> {
  const t = performance.now()
  const key = randomUUID()
  const drop = holdTrial(key, source)
  const broken = new Set<string>()
  try {
    const url = embedUrl(id, 'html/~' + key)
    const seen = await Promise.all(VIEWS.map((v, i) => look(url, v, act, i === 0 && !act, broken)))
    const flaws = new Map<string, string[]>()
    seen.forEach((r, i) => r.flaws.forEach((f) => flaws.set(f, [...(flaws.get(f) ?? []), VIEWS[i].name])))
    if (/\d(?:d|s|l)?vh\b/.test(source)) flaws.set('高度用了 vh：笔记里高度由内容决定，改成固定高度或 aspect-ratio', [])
    const report = { broken: [...broken].slice(0, 8), flaws: [...flaws].slice(0, 14).map(([f, at]) => (at.length && at.length < VIEWS.length ? at.join('、') + '：' : '') + f), shots: seen.flatMap((r) => r.shot ?? []) }
    log.info(`试排网页 ${ms(performance.now() - t)}：坏 ${report.broken.length} 处，待改 ${report.flaws.length} 处`)
    return report
  } finally { drop() }
}
