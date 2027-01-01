// 端到端：笔记里的网页。PART=1：AI 写、看效果、修好、放进笔记，明暗、宽窄、放大、改和撤销；PART=2：沙箱断网、旧文件、论文图片、单独打开、死循环不拖垮界面。模型是本机假服务。
import { launch } from './launch.mjs'
import { createServer } from 'node:http'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import assert from 'node:assert/strict'

const data = mkdtempSync(join(tmpdir(), 'yi-html-'))
const PART = process.env.PART ?? '1'
const shots = process.env.SHOTS ?? data
const folder = join(data, 'lib', 'doc1')
mkdirSync(folder, { recursive: true })
writeFileSync(join(folder, 'in.md'), '# Probe\n\nThe growth rate follows a logistic rule.\n')
writeFileSync(join(folder, 'document.json'), JSON.stringify({ title: 'Probe', stage: 'ready', updated: new Date().toISOString() }))
const START = '# 笔记\n\n甲段\n\n乙段\n\n| 名称 | 数值 |\n| --- | --- |\n| 乙 | 10 |\n'
const file = join(folder, 'yi-notes.md')
writeFileSync(file, START)

let script = []
let hits = 0
const seen = []
const server = createServer(async (req, res) => {
  if (req.url.includes('leak')) { hits++; return void res.end('x') }
  let body = ''
  for await (const b of req) body += b
  seen.push(JSON.parse(body))
  const next = script.shift() ?? { content: '好。' }
  const send = (delta, finish_reason = null) => res.write('data: ' + JSON.stringify({ id: 't', model: 'mock', choices: [{ index: 0, delta, finish_reason }] }) + '\n\n')
  res.writeHead(200, { 'content-type': 'text/event-stream' })
  send(next); send({}, next.tool_calls ? 'tool_calls' : 'stop'); res.end('data: [DONE]\n\n')
})
await new Promise((r) => server.listen(0, '127.0.0.1', r))
const origin = `http://127.0.0.1:${server.address().port}`
let n = 0
const call = (name, args) => ({ tool_calls: [{ index: 0, id: `c${++n}`, type: 'function', function: { name, arguments: JSON.stringify(args) } }] })
const RICH = `<style>
  .top { display: flex; flex-wrap: wrap; align-items: end; gap: 12px 28px; }
  .top > label { flex: 1 1 200px; display: grid; gap: 2px; }
  .top b { font-weight: 600; float: right; font-variant-numeric: tabular-nums; }
  .seg { display: flex; gap: 6px; }
  svg { display: block; width: 100%; margin-top: 14px; }
</style>
<p>逻辑斯谛增长 $\\frac{dx}{dt} = r\\,x\\left(1 - \\frac{x}{K}\\right)$：$r$ 只决定多快到顶，$K$ 决定顶在哪里。</p>
<div class="top"><label for="r"><span>增长率 <i>r</i> <b id="o"></b></span><input id="r" type="range" min="0.1" max="1" step="0.1" value="0.4"></label>
<div class="seg" role="group" aria-label="容量"><button aria-pressed="true" data-k="1">K = 1</button><button aria-pressed="false" data-k="0.6">K = 0.6</button></div></div>
<svg id="c" role="img" aria-label="增长曲线"></svg>
<p><small>曲线按公式推算，起点取 0.05，不是论文里的数据。</small></p>
<script src="lib/d3.js"></script><script src="lib/katex.js"></script>
<script>
let k = 1; const r = document.getElementById('r'), svg = d3.select('#c')
function draw() {
  document.getElementById('o').textContent = (+r.value).toFixed(1)
  const w = svg.node().clientWidth, h = 220, m = { t: 12, r: 12, b: 26, l: 34 }
  svg.attr('height', h).attr('viewBox', [0, 0, w, h]).selectAll('*').remove()
  const x = d3.scaleLinear([0, 20], [m.l, w - m.r]), y = d3.scaleLinear([0, 1.1], [h - m.b, m.t])
  svg.append('g').selectAll('line').data(y.ticks(4)).join('line').attr('x1', m.l).attr('x2', w - m.r).attr('y1', y).attr('y2', y).style('stroke', 'var(--line)')
  const t = (s) => s.style('font-size', '12px').style('fill', 'var(--muted)')
  t(svg.append('g').selectAll('text').data(y.ticks(4)).join('text').attr('x', m.l - 8).attr('y', y).attr('dy', '.32em').attr('text-anchor', 'end').text((d) => d))
  t(svg.append('g').selectAll('text').data(x.ticks(w < 400 ? 4 : 8)).join('text').attr('x', x).attr('y', h - 6).attr('text-anchor', 'middle').text((d) => d))
  const f = (s) => k / (1 + (k / .05 - 1) * Math.exp(-r.value * s))
  svg.append('path').attr('d', d3.line(x, (d) => y(f(d)))(d3.range(0, 20.2, .2)) ).style('fill', 'none').style('stroke', 'var(--c1)').style('stroke-width', 2)
}
r.oninput = draw
for (const b of document.querySelectorAll('[data-k]')) b.onclick = () => { k = +b.dataset.k; document.querySelectorAll('[data-k]').forEach((o) => o.setAttribute('aria-pressed', o === b)); draw() }
new ResizeObserver(draw).observe(document.body); draw()
</script>`
const BAD = '<p style="color:#222">深色里看不清</p><div style="width:900px">太宽</div><script>nothere()</script>'
const app = await launch(data, { LIBRARY_DIR: join(data, 'lib'), LLM_API_KEY: 'fake', LLM_MODEL: 'mock', LLM_BASE_URL: origin + '/v1', AGENT_API_KEY: 'fake', AGENT_MODEL: 'mock', AGENT_BASE_URL: origin + '/v1' })
const child = app.process()
const page = await app.firstWindow()
await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setIgnoreMouseEvents(true))
page.setDefaultTimeout(6000)
const errors = []
page.on('pageerror', (e) => { if (!/yi-embed/.test(e.stack ?? '')) errors.push(e.message) })
const wait = (n) => page.waitForTimeout(n)
const read = () => readFileSync(file, 'utf8')
const until = async (what, test) => { for (let i = 0; i < 120; i++) { if (await test()) return; await wait(50) } throw new Error('等不到：' + what + '\n' + read()) }
const shot = (name) => page.screenshot({ path: join(shots, `html-${name}.png`) })
const notes = page.locator('[data-note-page]')
const box = notes.locator('.yi-embed')
const inside = () => notes.frameLocator('.yi-embed iframe').first()
const ask = async (text) => { await notes.getByLabel('让 AI 改笔记').fill(text); await page.keyboard.press('Enter') }
try {
  await page.locator('[data-doc="doc1"] button').first().click()
  await page.keyboard.press('Meta+Shift+KeyN')
  await notes.locator('.yi-table').waitFor(); await wait(400)
  if (PART === '1') {
  // ── AI 写：坏的退回去，修好才放 ──
  script = [call('write_html', { name: '增长率', html: BAD }), call('preview_html', { name: '增长率' }), call('place_html', { name: '增长率', after: '甲段', ignore: '没事' }), call('write_html', { name: '增长率', html: RICH }), call('preview_html', { name: '增长率' }), call('place_html', { name: '增长率', after: '甲段' }), { content: '做好了。' }]
  await ask('帮我弄懂增长率')
  const t1 = Date.now()
  const LINK = '[增长率](html/增长率-1.html)'
  await box.waitFor({ timeout: 9000 }); console.log('写到放好', Date.now() - t1)
  await until('笔记里只多一行链接', () => read() === START.replace('甲段', '甲段\n\n' + LINK))
  const names = (seen[0].tools ?? []).map((t) => t.function.name)
  for (const t of ['write_html', 'edit_html', 'read_html', 'preview_html', 'place_html', 'move_blocks_notes']) assert(names.includes(t), t)
  assert(!names.some((t) => ['write', 'edit', 'make_widget'].includes(t)), '研究不能改稿子')
  await until('答完', () => seen.length >= 7)
  const said = seen.map((r) => JSON.stringify(r.messages.slice(-5)))
  for (const w of ['nothere is not defined', '横向溢出', '对比度']) assert(said[2].includes(w), w + said[2].replace(/base64,[^"]+/g, '').slice(0, 3000))
  assert(said[3].includes('还没放进笔记'), '坏的放不进去')
  const clean = seen[5].messages.slice(-5); const pics = JSON.stringify(clean).match(/data:image\/jpeg;base64,[^"\\]+/g) ?? []
  assert(JSON.stringify(clean).includes('没有查出问题'), JSON.stringify(clean).replace(/base64,[^"]+/g, '').slice(0, 2000)); assert.equal(pics.length, 4)
  pics.forEach((p, i) => writeFileSync(join(shots, `html-preview-${i}.jpg`), Buffer.from(p.split(',')[1], 'base64')))
  // ── 排版：左右和正文对齐，高度正好 ──
  await inside().locator('.katex').first().waitFor(); await wait(500); await shot('light')
  const fit = async () => { const el = notes.locator('.yi-embed iframe').first(); const a = await el.boundingBox(); const b = await inside().locator('body').evaluate((b) => { const r = b.getBoundingClientRect(); return { h: r.height, left: r.left, over: document.documentElement.scrollWidth - innerWidth, font: getComputedStyle(b).fontFamily, size: getComputedStyle(b).fontSize } }); return { ...b, a } }
  const line = await notes.locator('.yi-table').boundingBox()
  let f = await fit(); assert(Math.abs(f.a.height - f.h - 8) <= 1, '高度跟着内容 ' + JSON.stringify(f)); assert(Math.abs(f.a.x + f.left - line.x) <= 1, '左边和正文对齐 ' + JSON.stringify([f, line])); assert.equal(f.over, 0); assert.equal(await inside().locator('body > p').first().evaluate((p) => getComputedStyle(p).marginTop), '0px'); assert(f.font.includes('Yi Latin Serif')); 
  // ── 能操作；换明暗、换字号马上跟上，不重来 ──
  await inside().locator('#r').focus(); await page.keyboard.press('ArrowRight'); await page.keyboard.press('ArrowRight')
  assert.equal(await inside().locator('#o').textContent(), '0.6')
  await page.evaluate(() => document.documentElement.classList.add('dark')); await wait(400); await shot('dark')
  assert.equal(await inside().locator('html').evaluate((el) => el.style.colorScheme), 'dark')
  assert.equal(await inside().locator('body').evaluate((b) => getComputedStyle(b).color), await notes.locator('.yi-table').evaluate((b) => getComputedStyle(b).color))
  await page.evaluate(() => document.documentElement.style.setProperty('--reading-size', '1.25rem')); await wait(400)
  f = await fit(); assert.equal(f.size, '20px'); assert(Math.abs(f.a.height - f.h - 8) <= 1, '字大了高度跟上'); await page.evaluate(() => document.documentElement.style.setProperty('--reading-size', '1rem'))
  assert.equal(await inside().locator('#o').textContent(), '0.6')
  // ── 放大看，动过的关掉以后原处跟上 ──
  await box.hover({ position: { x: 5, y: 5 } }); await wait(200); await notes.getByRole('button', { name: '放大查看' }).click()
  const big = page.getByRole('dialog').frameLocator('iframe'); await until('放大里也是那个值', async () => (await big.locator('#o').textContent()) === '0.6'); await wait(500); await shot('large')
  await big.locator('#r').focus(); await page.keyboard.press('ArrowRight'); await page.getByRole('dialog').getByRole('button', { name: /close|关闭/i }).click()
  await until('原处跟上', async () => (await inside().locator('#o').textContent()) === '0.7')
  await page.evaluate(() => document.documentElement.classList.remove('dark')); await wait(300)
  // ── 改：另存一份原地换上，撤销回到原来那个 ──
  script = [call('read_html', { name: 'html/增长率-1.html' }), call('edit_html', { name: 'html/增长率-1.html', edits: [{ find: '<span>增长率', replace: '<span>速率' }] }), call('place_html', { name: 'html/增长率-1.html' }), { content: '改好了。' }]
  await ask('改个字')
  await until('链接换到新文件', () => read().includes('(html/增长率-2.html)')); await inside().getByText('速率').waitFor()
  await notes.getByRole('button', { name: '撤销', exact: true }).click(); await until('撤销', () => read().includes('(html/增长率-1.html)'))
  } else {
  // ── 沙箱：拿不到外面、连不出去；论文的图看得到 ──
  mkdirSync(join(folder, 'html')); mkdirSync(join(folder, 'widgets')); mkdirSync(join(folder, 'assets'))
  writeFileSync(join(folder, 'assets', 'dot.svg'), '<svg xmlns="http://www.w3.org/2000/svg" width="40" height="20"><rect width="40" height="20" fill="red"/></svg>')
  writeFileSync(join(folder, 'html', 'probe.html'), `<img id="i" src="assets/dot.svg"><p id="t">探</p><script>
const out=[];const say=(k,v)=>{out.push(k+'='+v);t.dataset.probe=out.join(';')}
try{parent.document.title;say('parent','open')}catch{say('parent','shut')}
try{localStorage.length;say('storage','open')}catch{say('storage','shut')}
say('yi',typeof window.yi);fetch('${origin}/leak').then(()=>say('net','open'),()=>say('net','shut'));new Image().src='${origin}/leak2'
fetch('assets/dot.svg').then(()=>say('read','open'),()=>say('read','shut'))
</script>`)
  writeFileSync(join(folder, 'html', 'nav.html'), `x<script>location.href='${origin}/leak3';open('${origin}/leak4');top.location='${origin}/leak5'</script>`)
  writeFileSync(join(folder, 'html', 'loop.html'), 'x<script>setTimeout(()=>{for(;;);},300)</script>')
  writeFileSync(join(folder, 'html', 'zero.html'), '<style>*{margin:0;padding:0}body{min-height:100vh}</style><p>贴边</p>')
  writeFileSync(join(folder, 'widgets', '旧-1.html'), '<!doctype html>\n<html lang="zh">\n<head>\n<meta charset="utf-8">\n<title>旧</title>\n<style>body{margin:0;padding:4px}</style>\n</head>\n<body>\n<p>旧的还在</p>\n</body>\n</html>\n')
  const paste = (text) => notes.locator('.cm-content').evaluate((el, text) => { const d = new DataTransfer(); d.setData('text/plain', text); el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: d, bubbles: true, cancelable: true })) }, text)
  const at = (path) => notes.frameLocator(`[data-embed="${path}"] iframe`)
  await notes.locator('.cm-line', { hasText: '乙段' }).click(); await page.keyboard.press('End')
  await paste('\n\n[探](html/probe.html)\n\n[没有](html/none.html)\n\n[跳走](html/nav.html)\n\n[旧](widgets/旧-1.html)\n\n[零](html/zero.html)\n\n尾巴'); await wait(900)
  await at('html/probe.html').locator('#t[data-probe*="net="][data-probe*="read="]').waitFor({ state: 'attached' })
  assert.deepEqual((await at('html/probe.html').locator('#t').getAttribute('data-probe')).split(';').sort(), ['net=shut', 'parent=shut', 'read=shut', 'storage=shut', 'yi=undefined'])
  assert.equal(await at('html/probe.html').locator('#i').evaluate((i) => i.naturalWidth), 40)
  await at('html/none.html').getByText('找不到').waitFor(); await at('widgets/旧-1.html').getByText('旧的还在').waitFor()
  assert.equal(hits, 0, '跳不走、连不出去'); assert.equal(app.windows().length, 1)
  const zero = await notes.locator('[data-embed="html/zero.html"] iframe').boundingBox(); assert(zero.height < 60, 'vh 不会越撑越高：' + zero.height); await shot('sandbox')
  // ── 单独打开的那一份：库和图都在里面 ──
  writeFileSync(join(folder, 'html', 'lib.html'), '<img src="assets/dot.svg"><p>$x^2$</p><script src="lib/katex.js"></script>')
  await app.evaluate(({ shell }) => { shell.openExternal = async (u) => { globalThis.opened = u } })
  await page.evaluate(() => window.yi.notes.openHtml('doc1', 'html/lib.html', 'browser'))
  const file = decodeURIComponent(new URL(await app.evaluate(() => globalThis.opened)).pathname); const whole = readFileSync(file, 'utf8')
  assert(whole.includes('data:image/svg+xml;base64,') && whole.includes('renderMathInElement') && whole.includes('data:font/woff2') && !/src="(?:lib|assets)\//.test(whole), '自成一份')
  // ── 死循环 ──
  await paste('\n\n[死循环](html/loop.html)\n\n再来'); await wait(1200)
  const t0 = Date.now(); await page.keyboard.insertText('还能写'); await until('界面没卡住', () => read().includes('再来还能写')); assert(Date.now() - t0 < 2500, '卡了 ' + (Date.now() - t0))
  }
  const log = readFileSync(join(data, 'logs', 'main.log'), 'utf8'); assert(!log.includes('增长率')); assert.deepEqual(errors, [])
  console.log('html e2e passed', PART, shots)
} catch (e) { await shot('failed').catch(() => {}); console.error(e, errors, shots, seen.slice(1).map((r) => JSON.stringify(r.messages.filter((m) => m.role === 'tool').at(-1))?.replace(/base64,[^"]+/g, '').slice(0, 900))); process.exitCode = 1 } finally { server.closeAllConnections(); server.close(); await Promise.race([app.close(), new Promise((r) => setTimeout(r, 4000))]); child.kill() }
