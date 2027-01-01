// 端到端：预览里拖表格的列边改列宽。边拖边照新宽度排、线跟着指针，松手不跳、写进稿子；Esc 放弃，双击恢复，⌘Z 能撤；合并的表头、并排里的表、缩小过的宽表都对。
import { launch } from './launch.mjs'
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import assert from 'node:assert/strict'

const data = mkdtempSync(join(tmpdir(), 'yi-column-drag-'))
const shots = process.env.SHOTS ?? data
const folder = join(data, 'lib', 'doc1')
mkdirSync(folder, { recursive: true })
const plain = '| Name | Meaning of the variable in the sample | N |\n| --- | --- | --- |\n| age | Age in years at the time of the interview, rounded down | 10 |\n| wage | Monthly wage before tax, deflated to prices of the first year | 12 |'
const merged = '| Group | Men |  | Women |\n| --- | --- | --- | --- |\n|  | mean | sd | mean |\n| young | 1.0 | 0.2 | 3.0 |\n<!-- table: header=2 merge=B1:C1 -->'
const row = (f) => '| ' + Array.from({ length: 12 }, (_, i) => f(i)).join(' | ') + ' |'
const wide = [row((i) => `longheading${i}`), row(() => '---'), row((i) => `value-number-${i}`)].join('\n')
const small = '| left | right |\n| --- | --- |\n| one | two |\n<!-- table: width=fit -->'
const draft = ['# Table probe', plain, 'Between.', merged, 'Again.', '<!-- columns: 1 1 -->', small, '<!-- column -->', 'Text beside the table.', '<!-- /columns -->', wide, 'End.'].join('\n\n') + '\n'
const file = join(folder, 'in.md')
writeFileSync(file, draft)
writeFileSync(join(folder, 'document.json'), JSON.stringify({ title: 'Table probe', stage: 'ready', updated: new Date().toISOString() }))
const app = await launch(data, { LIBRARY_DIR: join(data, 'lib') })
const page = await app.firstWindow()
await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setIgnoreMouseEvents(true))
page.setDefaultTimeout(6000)
const errors = []
page.on('pageerror', (e) => errors.push(e.message))
page.on('console', (m) => m.type() === 'error' && errors.push(m.text()))
const wait = (n) => page.waitForTimeout(n)
const text = () => readFileSync(file, 'utf8')
const same = async (what, want) => { for (let i = 0; i < 80; i++) { if (text() === want) return; await wait(50) } assert.equal(text(), want, what) }
const until = async (what, test) => { for (let i = 0; i < 80; i++) { if (await test()) return; await wait(50) } throw new Error('等不到：' + what + '\n' + text()) }
const shot = (name) => page.screenshot({ path: join(shots, `column-drag-${name}.png`) })
const rule = page.locator('[data-arrange] [data-rule]')
const right = async (cell) => { const b = await cell.boundingBox(); return b.x + b.width }
/** 按住这一格右边的线挪 by，停在那里 */
const pull = async (cell, by) => {
  const b = await cell.boundingBox()
  const [x, y] = [b.x + b.width, b.y + b.height / 2]
  await page.mouse.move(x - 60, y); await page.mouse.move(x - 2, y); await rule.waitFor(); await page.mouse.move(x, y); await page.mouse.down()
  await page.mouse.move(x + by / 2, y, { steps: 3 }); await wait(40)
  assert(Math.abs((await right(cell)) - x - by / 2) < 2.5, `拖到一半，列边就在指针下面：${await right(cell)} / ${x + by / 2}`)
  await page.mouse.move(x + by, y, { steps: 3 }); await wait(60)
  assert(Math.abs((await right(cell)) - x - by) < 2.5, `列边跟着指针：${await right(cell)} / ${x + by}`)
  const line = await rule.boundingBox(); assert(Math.abs(line.x + line.width / 2 - x - by) < 2.5, '提示线也在那里')
}

try {
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1300, 860))
  await page.locator('[data-doc="doc1"] button').click()
  await page.getByRole('tab', { name: '预览' }).click()
  const tables = page.locator('.reading-column > .reading .yi-table table')
  await tables.first().waitFor(); await wait(400)
  const cell = (t, s) => tables.nth(t).locator('td', { hasText: s }).first()

  // ── 普通的表 ──
  const name = cell(0, 'wage')
  const before = await name.boundingBox()
  const tall = (await tables.nth(0).boundingBox()).height
  await pull(name, 220); assert.equal(text(), draft, '松手前不写'); await shot('live')
  const rule1 = await rule.boundingBox(); const box = await tables.nth(0).boundingBox(); assert(Math.abs(rule1.height - box.height) < 2, '线和表一样高'); assert(box.height >= tall)
  const live = await name.boundingBox()
  // 松手那一刻起逐帧看，宽度一直不动
  await page.evaluate(() => { const td = [...document.querySelectorAll('.yi-table td')].find((e) => e.textContent === 'wage'); window.__w = []; const go = () => { const now = td.isConnected ? td : [...document.querySelectorAll('.yi-table td')].find((e) => e.textContent === 'wage'); window.__w.push(now.getBoundingClientRect().width); if (window.__w.length < 40) requestAnimationFrame(go) }; go() })
  await page.mouse.up(); await until('写进稿子', () => /<!-- table: widths=[\d.]+,[\d.]+,[\d.]+ -->/.test(text())); await wait(500)
  const seen = await page.evaluate(() => window.__w); assert(seen.every((w) => Math.abs(w - live.width) < 1), '松手不跳：' + [live.width, ...new Set(seen)])
  assert.equal(await tables.nth(0).locator('colgroup').count(), 1); assert.equal(text().replace(/\n<!-- table: widths=.*?-->/, ''), draft, '别处一个字不动')
  // 再拖一次：接着上次的宽度
  const once = text(); await pull(cell(0, 'wage'), -80); await page.mouse.up(); await until('再改一次', () => text() !== once && /widths=/.test(text()))
  await page.keyboard.press('Meta+z'); await same('撤一步', once); await page.keyboard.press('Meta+z'); await same('撤回原样', draft)
  await until('照内容排', async () => Math.abs((await cell(0, 'wage').boundingBox()).width - before.width) < 1); assert.equal(await tables.nth(0).locator('colgroup').count(), 0)
  // Esc 放弃
  await pull(cell(0, 'wage'), 90); await page.keyboard.press('Escape'); await page.mouse.up(); await wait(150)
  assert(Math.abs((await cell(0, 'wage').boundingBox()).width - before.width) < 1); assert.equal(text(), draft)
  // 双击恢复
  await pull(cell(0, 'wage'), 90); await page.mouse.up(); await until('写进', () => /widths=/.test(text())); await wait(300)
  const x = await right(cell(0, 'wage')); const y = (await cell(0, 'wage').boundingBox()).y + 8
  await page.mouse.move(x - 40, y); await page.mouse.move(x - 2, y); await rule.waitFor(); await page.mouse.dblclick(x, y); await same('双击恢复', draft)

  // ── 表头合并过的 ──
  await wait(300); await pull(cell(1, 'young'), 60); await page.mouse.up(); await until('合并还在', () => /<!-- table: header=2 merge=B1:C1 widths=[\d.,]+ -->/.test(text()))
  await page.keyboard.press('Meta+z'); await same('撤回', draft); await wait(300)
  // ── 并排里的 ──
  await cell(2, 'one').scrollIntoViewIfNeeded(); await wait(200); const slim = (await tables.nth(2).boundingBox()).width
  await pull(cell(2, 'one'), 16); await page.mouse.up(); await until('只动这张表', () => /two \|\n<!-- table: width=fit widths=[\d.,]+ -->\n\n<!-- column -->/.test(text())); await wait(300)
  assert(Math.abs((await tables.nth(2).boundingBox()).width - slim) < 1.5, '照内容排的小表，拖完还是那么宽')
  await page.keyboard.press('Meta+z'); await same('撤回', draft); await wait(300)
  // ── 缩小过的宽表：占满一栏以后照样跟着指针，撤回又缩回去 ──
  const first = cell(3, 'value-number-0')
  await first.scrollIntoViewIfNeeded(); await wait(300)
  const zoom = () => tables.nth(3).evaluate((t) => t.style.zoom)
  const was = await zoom(); assert(was, '本来是缩小的')
  const b = await first.boundingBox(); await page.mouse.move(b.x + b.width - 2, b.y + 8); await rule.waitFor(); await page.mouse.down(); await page.mouse.move(b.x + b.width + 25, b.y + 8, { steps: 5 }); await wait(80); await shot('wide')
  assert(Math.abs((await right(first)) - b.x - b.width - 25) < 3, '宽表也跟着指针：' + [(await right(first)), b.x + b.width + 25])
  assert((await tables.nth(3).locator('th').nth(4).boundingBox()).height < 60, '字不挤碎')
  await page.keyboard.press('Escape'); await page.mouse.up(); await wait(200); assert.equal(await zoom(), was); assert.equal(text(), draft)
  assert.deepEqual(errors, [])
  console.log('✓ 拖列宽', shots)
} catch (e) {
  await page.screenshot({ path: join(data, 'failed.png') }).catch(() => {})
  console.error('现场', data, errors)
  throw e
} finally { await app.close() }
