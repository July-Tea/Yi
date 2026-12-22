// 端到端：左侧文档库的拖拽、分组、排序。不需要任何模型服务。
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { launch } from './launch.mjs'

const data = mkdtempSync(join(tmpdir(), 'yi-sidebar-')), lib = join(data, 'lib')
const titles = ['甲', '乙', '丙', '丁', '戊']
titles.forEach((title, i) => {
  const dir = join(lib, `d${i + 1}`)
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'in.md'), `# ${title}\n`)
  writeFileSync(join(dir, 'document.json'), JSON.stringify({ title, stage: 'ready', updated: `2026-01-0${9 - i}T00:00:00Z`, paper: { authors: ['A'], year: 2020 + ((i * 2) % 5) } }))
})
writeFileSync(join(lib, '.yi-library.json'), JSON.stringify({ folders: [{ id: 'fa', name: 'A 组' }, { id: 'fb', name: 'B 组' }, { id: 'fc', name: 'C 组' }] })) // 旧格式：没有 order
writeFileSync(join(data, '.env'), `LIBRARY_DIR="${lib}"\n`)

const app = await launch(data)
const page = await app.firstWindow()
page.setDefaultTimeout(5000)
const errors = []
page.on('pageerror', (e) => errors.push(e.message))
page.on('console', (m) => m.type() === 'error' && errors.push(m.text()))
const wait = (ms) => page.waitForTimeout(ms)
const shot = (name) => page.screenshot({ path: join(data, name + '.png'), clip: { x: 0, y: 0, width: 420, height: 640 } }) // 截图时系统会把真实光标的位置也送进窗口，应用应当不理
const doc = (id) => page.locator(`[data-doc="${id}"]`), folder = (id) => page.locator(`[data-folder="${id}"]`)
const seq = () => page.evaluate(() => [...document.querySelectorAll('[data-doc],[data-folder]')].map((e) => e.dataset.doc ?? e.dataset.folder).join(' '))
const index = () => JSON.parse(readFileSync(join(lib, '.yi-library.json'), 'utf8'))
const meta = (id) => JSON.parse(readFileSync(join(lib, id, 'document.json'), 'utf8'))
const mark = () => page.evaluate(() => ({ line: !document.querySelector('[data-drop-line]').hidden, over: document.querySelector('[data-over]')?.dataset.folder ?? (document.querySelector('[data-over]') ? 'root' : null) }))
/** 从 from 拖到 to 高度的 part 处（0 顶 1 底）；hold 为松手前做的检查 */
const drag = async (from, to, part, hold) => {
  await wait(250)
  const a = await from.boundingBox(), b = await to.boundingBox()
  await page.mouse.move(a.x + 40, a.y + a.height / 2); await page.mouse.down()
  await page.mouse.move(a.x + 48, a.y + a.height / 2 + 4, { steps: 3 })
  await page.mouse.move(b.x + 60, b.y + b.height * part, { steps: 8 })
  await hold?.()
  await page.mouse.up()
  await wait(100) // 拖拽库松手后的一瞬会吞掉点击
}
const becomes = async (expected, why) => {
  await page.waitForFunction((e) => [...document.querySelectorAll('[data-doc],[data-folder]')].map((x) => x.dataset.doc ?? x.dataset.folder).join(' ') === e, expected, { timeout: 3000 })
    .catch(async () => assert.equal(await seq(), expected, why))
}

try {
  await doc('d1').waitFor()
  assert.equal(await seq(), 'fa fb fc d1 d2 d3 d4 d5', '旧文档库沿用原来的顺序')

  // ── 文档换先后 ──
  await drag(doc('d4'), doc('d1'), 0.2, async () => {
    assert.deepEqual(await mark(), { line: true, over: null }, '两项之间显示插入线')
    assert.equal(await page.locator('[data-slot="sidebar"]').getByText(/拖|空白处/).count(), 0, '不出现提示文字')
    await shot('01-line')
  })
  await becomes('fa fb fc d4 d1 d2 d3 d5', '拖到第一篇上方')
  await wait(300)
  assert.deepEqual(index().order, ['d4', 'd1', 'd2', 'd3', 'd5'], '顺序写进索引')
  assert.equal(index().folders.length, 3, '文件夹没丢')
  await drag(doc('d1'), doc('d3'), 0.8); await becomes('fa fb fc d4 d2 d3 d1 d5', '往下拖')
  await drag(doc('d2'), doc('d4'), 0.8, async () => assert.deepEqual(await mark(), { line: false, over: null }, '原地不显示落点'))
  await becomes('fa fb fc d4 d2 d3 d1 d5', '原地松手不变')

  // ── 文件夹换先后、放进文件夹、拖回根目录 ──
  await drag(folder('fc'), folder('fa'), 0.1); await becomes('fc fa fb d4 d2 d3 d1 d5', '文件夹排到最前')
  await drag(doc('d2'), folder('fa'), 0.5, async () => { assert.deepEqual(await mark(), { line: false, over: 'fa' }); await shot('02-into') })
  await becomes('fc fa d2 fb d4 d3 d1 d5', '放进文件夹')
  await drag(doc('d3'), doc('d2'), 0.8); await becomes('fc fa d2 d3 fb d4 d1 d5', '直接插到文件夹里某一篇之后')
  await wait(300); assert.equal(meta('d3').folder, 'fa'); assert.equal(meta('d3').updated, '2026-01-07T00:00:00Z', '移动不改更新时间')
  await drag(doc('d2'), page.locator('[data-root]'), 0.5, async () => assert.deepEqual(await mark(), { line: false, over: 'root' }))
  await becomes('fc fa d3 fb d2 d4 d1 d5', '拖到「文档库」标题回根目录')
  await drag(folder('fb'), folder('fa'), 0.5); await becomes('fc fa fb d3 d2 d4 d1 d5', '文件夹套文件夹')
  await drag(folder('fa'), folder('fb'), 0.5, async () => assert.deepEqual(await mark(), { line: false, over: null }, '不能放进自己的子文件夹'))
  await becomes('fc fa fb d3 d2 d4 d1 d5')

  // ── 多选一起拖，保持先后 ──
  await doc('d5').locator('button').click({ modifiers: ['Meta'] }); await doc('d4').locator('button').click({ modifiers: ['Meta'] })
  await drag(doc('d5'), doc('d2'), 0.2, () => shot('03-batch')); await becomes('fc fa fb d3 d4 d5 d2 d1', '多选按界面顺序插入')

  // ── 取消：Esc、拖出侧边栏 ──
  await drag(doc('d1'), doc('d4'), 0.2, async () => { await page.keyboard.press('Escape'); await wait(50) }); await becomes('fc fa fb d3 d4 d5 d2 d1', 'Esc 取消')
  await drag(doc('d1'), page.locator('header').first(), 0.5); await becomes('fc fa fb d3 d4 d5 d2 d1', '拖出侧边栏不动')

  // ── 收着的文件夹：停一会儿自动展开；没放进去就收回 ──
  await folder('fa').click(); await becomes('fc fa d4 d5 d2 d1', '折叠')
  await drag(doc('d1'), folder('fa'), 0.5, async () => {
    await doc('d3').waitFor({ timeout: 2000 })
    const out = await page.locator('header').first().boundingBox()
    await page.mouse.move(out.x + 200, out.y + 300, { steps: 4 })
  })
  await becomes('fc fa d4 d5 d2 d1', '没放进去，自动展开的收回')
  await drag(doc('d1'), folder('fa'), 0.5, async () => {
    await doc('d3').waitFor({ timeout: 2000 }); await wait(250)
    const b = await doc('d3').boundingBox(); await page.mouse.move(b.x + 60, b.y + 4, { steps: 4 })
  })
  await becomes('fc fa fb d1 d3 d4 d5 d2', '展开后插到指定位置，保持展开')

  // ── 排序方式：自动排序时只换文件夹；换回手动顺序还在 ──
  const sort = async (name) => { await page.click('button[aria-label="排序"]'); await wait(150); if (name === '标题') await shot('04-sort'); await page.getByRole('menuitemradio', { name }).click(); await wait(250) }
  await sort('最近更新'); await becomes('fa fb d1 d3 fc d2 d4 d5', '按更新时间，文件夹按名称')
  await drag(doc('d5'), doc('d2'), 0.2, async () => assert.deepEqual(await mark(), { line: false, over: null }, '自动排序时不能换先后')); await becomes('fa fb d1 d3 fc d2 d4 d5')
  await drag(doc('d5'), doc('d3'), 0.8, async () => assert.deepEqual(await mark(), { line: false, over: 'fa' })); await becomes('fa fb d1 d3 d5 fc d2 d4', '自动排序时仍可换文件夹')
  await sort('发表年份'); await becomes('fa fb d3 d5 d1 fc d2 d4', '年份新的在前')
  await sort('标题'); await sort('手动排序'); await becomes('fc fa fb d5 d1 d3 d4 d2', '手动顺序还在，新移入的在最前')
  await page.reload(); await doc('d1').waitFor(); await becomes('fc fa fb d5 d1 d3 d4 d2', '重启后保持')
  await page.click('button[aria-label="排序"]'); await page.getByRole('menuitem', { name: '全部折叠' }).click(); await becomes('fc fa d4 d2', '全部折叠'); await wait(300)
  await page.click('button[aria-label="排序"]'); await page.getByRole('menuitem', { name: '全部展开' }).click(); await becomes('fc fa fb d5 d1 d3 d4 d2', '全部展开')

  // ── 重名被拒：界面恢复原样 ──
  await page.evaluate(() => window.yi.library.createFolder('A 组', 'fc')); await page.reload(); await doc('d1').waitFor()
  const before = await seq()
  await drag(folder('fa'), folder('fc'), 0.5); await wait(600)
  assert.equal(await seq(), before, '同名文件夹被拒后恢复')

  // ── 连着拖两下：后一次不盖掉前一次 ──
  await page.evaluate(() => Promise.all([window.yi.library.moveDoc('d4', 'fc'), window.yi.library.moveDoc('d2', 'fc', ['d2', 'd4']), window.yi.library.createFolder('新')]))
  assert.equal(meta('d4').folder, 'fc'); assert(index().folders.some((f) => f.name === '新')); assert.equal(index().order.filter((x) => x === 'd2').length, 1)
  assert.deepEqual(errors, [])
  console.log('侧边栏端到端通过', data)
} catch (e) {
  await page.mouse.up().catch(() => {})
  await page.screenshot({ path: join(data, 'failed.png') }).catch(() => {})
  console.log('现场', data, errors)
  throw e
} finally { await app.close() }
