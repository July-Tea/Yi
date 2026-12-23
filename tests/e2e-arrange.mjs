// 端到端：预览里排版面。真用鼠标拖：并排、三栏、调宽度、改图片大小、拖出来、撤销；编辑页和译文预览跟着对。
import { launch } from './launch.mjs'
import { createServer } from 'node:http'
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import assert from 'node:assert/strict'

const data = mkdtempSync(join(tmpdir(), 'yi-arrange-'))
const folder = join(data, 'lib', 'doc1')
mkdirSync(join(folder, 'assets'), { recursive: true })
const svg = (color, w, h) => `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}"><rect width="100%" height="100%" fill="${color}"/></svg>`
for (const [n, c] of [['a', '#7aa5c9'], ['b', '#c98f7a'], ['c', '#8fbf8a']]) writeFileSync(join(folder, 'assets', n + '.svg'), svg(c, 640, 400))
const img = (n) => `![](assets/${n}.svg)`
const table = '| Group | Mean |\n| --- | --- |\n| Young | 1.2 |\n| Old | 2.4 |'
const blocks = ['# Arrange probe', 'Opening paragraph that explains the setting in one line.', img('a'), img('b'), img('c'), '> Figure 1. Three panels.', 'A paragraph between the figures and the table, long enough to wrap when it only has half of the page to itself.', '> Table 1. Means by group', table, ...Array.from({ length: 25 }, (_, i) => `Filler sentence number ${i} keeps the page long enough to scroll.`)]
const file = join(folder, 'in.md')
// 两段互不依赖（run-e2e.mjs 并行跑）：1 从零排成三栏；2 从排好的三栏开始，拖出来、图表并排、译文、「修改」
const part = process.env.PART ?? '1'
const arranged = [...blocks.slice(0, 2), '<!-- columns: 1 1 1 -->', img('a'), '<!-- column -->', img('b'), '<!-- column -->', img('c'), '<!-- /columns -->', ...blocks.slice(5)]
writeFileSync(file, (part === '2' ? arranged : blocks).join('\n\n') + '\n')
writeFileSync(join(folder, 'document.json'), JSON.stringify({ title: 'Arrange probe', stage: 'ready', updated: new Date().toISOString() }))

// ── 假模型：有 arrange 工具时按排好的来，别的请求（判断任务类型）回一个词 ──
let script = []
const server = createServer(async (req, res) => {
  let body = ''
  for await (const b of req) body += b
  const able = JSON.parse(body).tools?.some((t) => t.function.name === 'arrange')
  const next = able ? script.shift() ?? { content: '好。' } : { content: 'plain' }
  const delta = next.name ? { tool_calls: [{ index: 0, id: 'c' + script.length, type: 'function', function: { name: next.name, arguments: JSON.stringify(next.args) } }] } : next
  const frame = (d, finish_reason = null) => 'data: ' + JSON.stringify({ id: 't', model: 'mock', choices: [{ index: 0, delta: d, finish_reason }] }) + '\n\n'
  res.writeHead(200, { 'content-type': 'text/event-stream' })
  res.end(frame(delta) + frame({}, next.name ? 'tool_calls' : 'stop') + 'data: [DONE]\n\n')
})
await new Promise((r) => server.listen(0, '127.0.0.1', r))
const url = `http://127.0.0.1:${server.address().port}/v1`
const app = await launch(data, { LIBRARY_DIR: join(data, 'lib'), LLM_API_KEY: 'x', LLM_MODEL: 'm', LLM_BASE_URL: url, AGENT_API_KEY: 'x', AGENT_MODEL: 'm', AGENT_BASE_URL: url })
const page = await app.firstWindow()
page.setDefaultTimeout(8000)
const errors = []
page.on('pageerror', (e) => errors.push(e.message))
page.on('console', (m) => m.type() === 'error' && errors.push(m.text()))
const wait = (n = 150) => page.waitForTimeout(n)
const shot = (name) => page.screenshot({ path: join(data, name + '.png') })
const text = () => readFileSync(file, 'utf8')
const until = async (what, test) => { for (let i = 0; i < 60; i++) { if (await test()) return; await wait(50) } throw new Error('等不到：' + what + '\n' + text().slice(0, 700)) }
const reading = '.reading-column > .reading'
const pic = (n) => page.locator(`${reading} img[src*="${n}.svg"]`)
const grip = page.locator('[data-grip]')
const line = page.locator('[data-arrange] [data-drop-line]')
const mid = (b) => [b.x + b.width / 2, b.y + b.height / 2]
/** 指到一段，按住它的把手拖到 onto 里的某处（滚动停了才量）；release 为假时停在那里 */
const pull = async (target, onto, spot, release = true) => {
  // 两段都滚到眼前：靠上的那一段放在视口顶下面一点
  for (let i = 0; i < 2; i++) {
    const top = Math.min((await target.boundingBox()).y, (await onto.boundingBox()).y)
    await target.evaluate((el, by) => { el.closest('.overflow-auto').scrollTop += by }, top - 180); await wait(120)
  }
  const [x, y] = spot(await onto.boundingBox())
  const own = await target.boundingBox() // 高的图可能只露出上半截：指它的上沿
  await page.mouse.move(own.x + own.width / 2, own.y + 12); await wait(80)
  const g = await grip.boundingBox()
  await page.mouse.move(...mid(g)); await wait(60)
  await page.mouse.down(); await page.mouse.move(g.x + 20, g.y + 20, { steps: 3 }); await page.mouse.move(x, y, { steps: 8 }); await wait(80)
  if (release) { await page.mouse.up(); await wait(120) }
}
const columns = () => page.locator('.yi-columns > .yi-column')

try {
  await page.locator('[data-doc="doc1"] button').click()
  await page.getByRole('tab', { name: '预览' }).click()
  await pic('c').waitFor(); await wait(500)

  if (part === '1') {
  // ── 拖到右边并排 ──
  const a = await pic('a').boundingBox()
  await page.mouse.move(...mid(a)); await wait(100)
  assert.equal(await page.locator('[data-image-edge]').count(), 2); await shot('hover')
  await pull(pic('b'), pic('a'), (r) => [r.x + r.width - 20, r.y + r.height * 0.7], false)
  assert(await line.isVisible(), '拖动时有提示线'); await shot('drag')
  await page.mouse.up()
  await until('两张图并排', () => text().includes(`<!-- columns: 1 1 -->\n\n${img('a')}\n\n<!-- column -->\n\n${img('b')}\n\n<!-- /columns -->`))
  const [x, y] = [await pic('a').boundingBox(), await pic('b').boundingBox()]
  assert(Math.abs(x.y - y.y) < 2 && y.x > x.x + x.width, '显示成左右两张')
  // 第三张：拖到第二张的右边
  await pull(pic('c'), pic('b'), (r) => [r.x + r.width - 8, r.y + r.height / 2])
  await until('三栏', () => text().includes('<!-- columns: 1 1 1 -->'))
  assert.equal(await columns().count(), 3); await wait(200); await shot('three')
  assert(text().includes('<!-- /columns -->\n\n> Figure 1. Three panels.'), '共用的图注留在整组下面')

  // ── 栏缝 ──
  await page.mouse.move(...mid(await pic('b').boundingBox())); await wait(100)
  const gap = await page.locator('[data-gap="0"]').boundingBox()
  await page.mouse.move(...mid(gap)); await wait(60); await page.mouse.down(); await page.mouse.move(gap.x + 60, gap.y + gap.height / 2, { steps: 6 }); await shot('stretch'); await page.mouse.up()
  await until('宽度写进注释', () => /<!-- columns: (4\d) (2\d) (3\d) -->/.test(text()))
  // ⌘Z 只撤一步，⇧⌘Z 重做
  await page.keyboard.press('Meta+z'); await until('撤销回等宽', () => text().includes('columns: 1 1 1'))
  await page.keyboard.press('Meta+Shift+z'); await until('重做', () => /columns: 4\d/.test(text()))
  await page.mouse.move(...mid(await pic('b').boundingBox())); await wait(100)
  await page.mouse.dblclick(...mid(await page.locator('[data-gap="0"]').boundingBox())); await until('双击等宽', () => text().includes('columns: 1 1 1'))

  // ── 编辑页：标记不当成一段 ──
  await page.getByRole('tab', { name: '编辑' }).click(); await page.locator('[data-row]').first().waitFor(); await wait(300)
  assert.equal(await page.locator('[data-row]').count(), blocks.length)
  assert.equal(await page.getByText('<!--').count(), 0, '看不到注释代码')
  assert.equal(await page.locator('[data-group="3"]').count(), 3); await shot('edit')
  // 删掉一张，剩两栏；再撤销
  const third = page.locator('[data-row]').nth(4)
  await third.click({ button: 'right' }); await page.getByRole('menuitem', { name: '删除此段' }).click()
  await until('空栏收掉', () => text().includes('<!-- columns: 1 1 -->') && !text().includes(img('c')))
  await page.keyboard.press('Meta+z'); await until('撤销删除', () => text().includes('columns: 1 1 1'))
  await page.getByRole('tab', { name: '预览' }).click(); await pic('c').waitFor(); await wait(300)

  } else {
  // ── 拖出来 ──
  const para = page.locator(`${reading} > p`, { hasText: 'A paragraph between' })
  await pull(pic('c'), para, (r) => [r.x + r.width / 2, r.y + r.height - 3])
  await until('第三张挪到那段下面', () => text().includes(`itself.\n\n${img('c')}`) && text().includes('columns: 1 1 -->'))
  // Esc 取消
  const before = text()
  await pull(pic('c'), para, (r) => [r.x + r.width / 2, r.y + 3], false); await page.keyboard.press('Escape'); await page.mouse.up(); await wait(300)
  assert.equal(text(), before); assert(!(await line.isVisible()))

  // ── 图片大小 ──
  await pic('c').scrollIntoViewIfNeeded()
  let c = await pic('c').boundingBox()
  await page.mouse.move(...mid(c)); await wait(120)
  const edge = await page.locator('[data-image-edge="1"]').boundingBox()
  await page.mouse.move(...mid(edge)); await page.mouse.down(); await page.mouse.move(edge.x - 100, edge.y + 10, { steps: 6 }); await page.mouse.up()
  await until('大小写在图片下面', () => /c\.svg\)\n<!-- image: width=\d+% -->/.test(text()))
  assert((await pic('c').boundingBox()).width < c.width - 150)
  await pic('c').click({ button: 'right' }); await shot('menu'); await page.getByRole('menuitem', { name: '恢复图片大小' }).click()
  await until('恢复大小', () => !text().includes('image: width'))

  // ── 图和表并排，题注跟着走；右键取消 ──
  const cell = page.locator(`${reading} td`, { hasText: 'Young' })
  await cell.scrollIntoViewIfNeeded(); await wait(100)
  await pull(pic('c'), page.locator(`${reading} > .yi-table`), (r) => [r.x + r.width - 30, r.y + r.height / 2])
  await until('表格带着题注进左栏', () => text().includes(`<!-- columns: 1 1 -->\n\n> Table 1. Means by group\n\n${table}\n\n<!-- column -->\n\n${img('c')}`))
  await cell.scrollIntoViewIfNeeded(); await wait(200); await shot('table')
  await cell.click({ button: 'right' }); await page.getByRole('menuitem', { name: '取消并排' }).click()
  await until('取消并排', () => (text().match(/columns:/g) ?? []).length === 1)
  // 点一下把手出菜单；并排靠拖，菜单里不再有「和下一段并排」
  await para.scrollIntoViewIfNeeded(); await page.mouse.move(...mid(await para.boundingBox())); await wait(100); await grip.click()
  await page.getByRole('menuitem', { name: '复制此段' }).waitFor(); assert.equal(await page.getByRole('menuitem', { name: '和下一段并排' }).count(), 0); await page.keyboard.press('Escape'); await wait(100)
  await pull(para, page.locator(`${reading} > .yi-table`), (r) => [r.x + 30, r.y + r.height / 2])
  await until('文字和表格并排', () => /itself\.\n\n<!-- column -->\n\n> Table 1/.test(text())); await para.or(page.locator('.yi-column p').first()).first().scrollIntoViewIfNeeded(); await wait(300); await shot('text')

  // 栏里的文字照样能划重点，标色落在原句上
  const word = page.locator('.yi-column p', { hasText: 'A paragraph between' })
  await word.dblclick({ position: { x: 30, y: 12 } }); await page.keyboard.press('Meta+Shift+h')
  await until('栏里的高亮', () => page.evaluate(() => [...CSS.highlights].some(([name, set]) => name.startsWith('yi-mark') && [...set].some((r) => r.toString().trim() === 'paragraph'))))
  await page.emulateMedia({ colorScheme: 'dark' }); await page.evaluate(() => document.documentElement.classList.add('dark')); await page.mouse.move(...mid(await word.boundingBox())); await wait(300); await shot('dark')
  await page.evaluate(() => document.documentElement.classList.remove('dark')); await page.emulateMedia({ colorScheme: 'light' })

  // ── 位置：从预览里的并排段落切到编辑页，还是那一段 ──
  await page.locator('.yi-column p', { hasText: 'A paragraph between' }).click(); await page.getByRole('tab', { name: '编辑' }).click()
  await until('光标在那一段', () => page.evaluate(() => document.activeElement?.textContent?.includes('A paragraph between') ?? false))
  await page.getByRole('tab', { name: '预览' }).click(); await wait(300)

  // ── 译文预览：版面跟着原文 ──
  await page.evaluate(async () => { const got = await window.yi.translate.load('doc1', 'in.md'); const rows = got.rows ?? got; const i = rows.findIndex((r) => r.source.startsWith('A paragraph between')); await window.yi.translate.saveRow('doc1', 'in.md', i, '图和表之间的一段。') })
  await page.reload(); await page.locator('[data-doc="doc1"] button').click(); await page.getByRole('tab', { name: '预览' }).click()
  await page.getByRole('button', { name: '显示译文' }).click()
  await page.locator('.yi-column', { hasText: '图和表之间的一段' }).scrollIntoViewIfNeeded(); await wait(200); await shot('translated')
  // ── 「修改」：模型调工具排版，改动卡片里看得到样子，采纳后才写进稿子 ──
  await page.getByRole('button', { name: '显示译文' }).click(); await wait(200)
  const saved = text()
  script = [{ name: 'arrange', args: { columns: ['assets/a.svg', 'assets/b.svg'], widths: [2, 1] } }, { name: 'set_image_width', args: { image: 'assets/c.svg', width: 50 } }, { content: '排好了。' }]
  await page.locator('button[aria-label="右侧面板"]').click()
  await page.getByRole('tab', { name: '修改' }).click()
  await page.locator('textarea').last().fill('左边那张图宽一倍'); await page.keyboard.press('Enter')
  const look = page.getByRole('button', { name: '查看改动' })
  await look.waitFor(); assert(await page.getByText('排版 1 处').isVisible()); assert.equal(text(), saved, '采纳前不动稿子')
  await look.click(); await page.locator('[data-layout-change] .yi-columns').waitFor(); await wait(300); await shot('agent')
  await page.getByRole('button', { name: '采纳' }).click()
  await until('采纳后写进稿子', () => text().includes('<!-- columns: 2 1 -->') && text().includes('width=50%'))
  await wait(300); await shot('applied')

  // 窄窗口也不叠成一栏
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(860, 700)); await wait(400)
  const [x, y] = [await pic('a').boundingBox(), await pic('b').boundingBox()]
  assert(!x || !y || Math.abs(x.y - y.y) < 2, '窄窗口仍然并排'); await shot('narrow')
  }
  assert.deepEqual(errors, [])
} catch (e) {
  await shot('failed').catch(() => {})
  console.error('现场', data, errors)
  await app.close()
  server.close()
  throw e
}
await app.close()
server.close()
console.log('✓ 排版面', part, data)
