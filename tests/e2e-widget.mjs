// 端到端：笔记里的组件。AI 做、AI 改，沙箱断网、拿不到外面，记住填的值，换深浅色，右键菜单，撤销，死循环不拖垮界面。模型是本机假服务。
import { launch } from './launch.mjs'
import { createServer } from 'node:http'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import assert from 'node:assert/strict'

const data = mkdtempSync(join(tmpdir(), 'yi-widget-'))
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
const HTML = `<style>.row{display:grid;gap:8px}.bar{height:14px;border-radius:4px;background:var(--accent)}</style>
<div class="row"><label for="r">增长率 <output id="o">0.4</output></label><input id="r" type="range" min="0" max="1" step="0.1" value="0.4"><div class="bar" id="b" style="width:40%"></div></div><p id="t"></p>
<script>const r=document.getElementById('r');r.oninput=()=>{o.textContent=r.value;b.style.width=r.value*100+'%'}
const out=[];const say=(k,v)=>{out.push(k+'='+v);t.dataset.probe=out.join(';')}
try{parent.document.title;say('parent','open')}catch{say('parent','shut')}
try{localStorage.length;say('storage','open')}catch{say('storage','shut')}
say('yi',typeof window.yi);fetch('${origin}/leak').then(()=>say('net','open'),()=>say('net','shut'));new Image().src='${origin}/leak2'
</script>`
const app = await launch(data, { LIBRARY_DIR: join(data, 'lib'), LLM_API_KEY: 'fake', LLM_MODEL: 'mock', LLM_BASE_URL: origin + '/v1', AGENT_API_KEY: 'fake', AGENT_MODEL: 'mock', AGENT_BASE_URL: origin + '/v1' })
const child = app.process()
const page = await app.firstWindow()
await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setIgnoreMouseEvents(true))
page.setDefaultTimeout(6000)
const errors = []
page.on('pageerror', (e) => { if (!/yi-widget/.test(e.stack ?? '')) errors.push(e.message) })
const wait = (n) => page.waitForTimeout(n)
const read = () => readFileSync(file, 'utf8')
const until = async (what, test) => { for (let i = 0; i < 120; i++) { if (await test()) return; await wait(50) } throw new Error('等不到：' + what + '\n' + read()) }
const shot = (name) => page.screenshot({ path: join(shots, `widget-${name}.png`) })
const notes = page.locator('[data-note-page]')
const box = notes.locator('.yi-widget')
const inside = () => notes.frameLocator('.yi-widget iframe').first()
const ask = async (text) => { await notes.getByLabel('让 AI 改笔记').fill(text); await page.keyboard.press('Enter') }
try {
  await page.locator('[data-doc="doc1"] button').first().click()
  await page.getByRole('button', { name: '笔记', exact: true }).click()
  await notes.locator('.yi-table').waitFor(); await wait(400)
  // ── AI 做一个 ──
  script = [call('make_widget', { title: '增长率', html: HTML, after: '甲段' }), { content: '做好了。' }]
  await ask('做个能拖的')
  await box.waitFor()
  const LINK = '[增长率](widgets/增长率-1.html)'
  await until('笔记里只多一行链接', () => read() === START.replace('甲段', '甲段\n\n' + LINK))
  assert(existsSync(join(folder, 'widgets', '增长率-1.html')))
  await inside().locator('#t[data-probe*="net="]').waitFor({ state: 'attached' })
  assert.equal(await inside().locator('#t').getAttribute('data-probe'), 'parent=shut;storage=shut;yi=undefined;net=shut'); assert.equal(hits, 0, '没有连出去')
  await wait(400); const h = (await box.locator('iframe').boundingBox()).height; assert(h > 50 && h < 150, '高度跟着内容：' + h)
  await shot('light')
  const names = (seen[0].tools ?? []).map((t) => t.function.name)
  for (const t of ['make_widget', 'edit_widget', 'read_widget', 'move_blocks_notes', 'arrange_notes', 'style_blocks_notes', 'style_table_notes']) assert(names.includes(t), t)
  assert(!names.some((t) => ['bash', 'write', 'edit'].includes(t)))
  // ── 能操作，记得住 ──
  await inside().locator('#r').focus(); await page.keyboard.press('ArrowRight'); await page.keyboard.press('ArrowRight')
  assert.equal(await inside().locator('#o').textContent(), '0.6')
  await page.evaluate(() => document.documentElement.classList.add('dark')); await wait(300); await shot('dark')
  assert.equal(await inside().locator('html').evaluate((el) => el.style.colorScheme), 'dark')
  await page.evaluate(() => document.documentElement.classList.remove('dark'))
  await page.getByRole('button', { name: '笔记', exact: true }).click(); await box.waitFor({ state: 'detached' }).catch(() => {}); if (!(await box.count())) await page.getByRole('button', { name: '笔记', exact: true }).click()
  await box.waitFor(); await until('重开还是那个值', async () => (await inside().locator('#o').textContent()) === '0.6')
  await wait(600) // 等它滑到位
  // ── AI 改：另存一份，撤销回到原来那个 ──
  await inside().locator('body').click({ button: 'right', position: { x: 30, y: 10 } })
  await page.getByRole('menuitem', { name: '让 AI 改…' }).waitFor(); await wait(150); await shot('menu')
  await page.getByRole('menuitem', { name: '让 AI 改…' }).click(); await notes.getByText(LINK).waitFor()
  script = [call('read_widget', { path: 'widgets/增长率-1.html' }), call('edit_widget', { path: 'widgets/增长率-1.html', edits: [{ find: '增长率 <output', replace: '速率 <output' }] }), { content: '改好了。' }]
  await ask('改个字')
  await until('链接换到新文件', () => read().includes('(widgets/增长率-2.html)')); await inside().getByText('速率').waitFor()
  assert(readFileSync(join(folder, 'widgets', '增长率-1.html'), 'utf8').includes('增长率 <output'), '旧的还在')
  await notes.getByRole('button', { name: '撤销', exact: true }).click(); await until('撤销', () => read().includes('(widgets/增长率-1.html)')); await inside().getByText('增长率').waitFor()
  // ── AI 排版 ──
  const before = read()
  script = [call('move_blocks_notes', { blocks: ['乙段'], before: '甲段' }), call('style_table_notes', { table: '名称', align: ['', 'right'], lines: 'grid' }), call('style_blocks_notes', { blocks: ['甲段'], as: 'h2' }), { content: '排好了。' }]
  await ask('排一下')
  await until('AI 排版', () => read() === `# 笔记\n\n乙段\n\n## 甲段\n\n${LINK}\n\n| 名称 | 数值 |\n| --- | ---: |\n| 乙 | 10 |\n<!-- table: lines=grid -->\n`)
  await wait(300); await shot('arranged')
  await notes.getByRole('button', { name: '撤销', exact: true }).click(); await until('一次撤回整轮', () => read() === before)
  // ── 用户自己放一个死循环的、一个没有的 ──
  mkdirSync(join(folder, 'widgets'), { recursive: true })
  writeFileSync(join(folder, 'widgets', 'loop.html'), '<body>x<script>setTimeout(()=>{for(;;);},300)</script></body>')
  writeFileSync(join(folder, 'widgets', 'nav.html'), `<body>x<script>location.href='${origin}/leak3';open('${origin}/leak4');top.location='${origin}/leak5'</script></body>`)
  const paste = (text) => notes.locator('.cm-content').evaluate((el, text) => { const d = new DataTransfer(); d.setData('text/plain', text); el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: d, bubbles: true, cancelable: true })) }, text)
  await notes.locator('.cm-line', { hasText: '乙段' }).click(); await page.keyboard.press('End')
  await paste('\n\n[没有](widgets/none.html)\n\n[跳走](widgets/nav.html)\n\n尾巴'); await wait(800)
  await notes.frameLocator('[data-widget="widgets/none.html"] iframe').getByText('找不到').waitFor()
  assert.equal(await box.count(), 3); assert.equal(hits, 0, '跳不走'); assert.equal(app.windows().length, 1)
  await paste('\n\n[死循环](widgets/loop.html)\n\n再来'); await wait(1200)
  const t0 = Date.now(); await page.keyboard.insertText('还能写'); await until('界面没卡住', () => read().includes('再来还能写')); assert(Date.now() - t0 < 2500, '卡了 ' + (Date.now() - t0))
  // 死循环时 Playwright 的点击会等那个框，改用真的鼠标点
  await notes.evaluate((el) => el.querySelector('.yi-table').scrollIntoView({ block: 'center' })); await wait(300)
  const at = await notes.evaluate((el) => { const r = el.querySelector('.yi-table td').getBoundingClientRect(); return { x: r.x + 10, y: r.y + 10 } })
  await page.mouse.click(at.x, at.y); await until('表格照样能点开', () => notes.evaluate((el) => !!el.querySelector('.yi-cell')))
  assert.deepEqual(readdirSync(join(folder, 'widgets')).sort(), ['loop.html', 'nav.html', '增长率-1.html', '增长率-2.html'])
  // 日志里没有组件内容
  const log = readFileSync(join(data, 'logs', 'main.log'), 'utf8'); assert(!log.includes('增长率')); assert.deepEqual(errors, [])
  console.log('widget e2e passed', shots)
} catch (e) { await shot('failed').catch(() => {}); console.error(e, errors, shots); process.exitCode = 1 } finally { server.closeAllConnections(); server.close(); await Promise.race([app.close(), new Promise((r) => setTimeout(r, 4000))]); child.kill() }
