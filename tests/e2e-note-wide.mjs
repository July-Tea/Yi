// 端到端：笔记里的长公式、宽表格都收在正文宽度里，编辑时也不把笔记撑宽；转义的星号照样子显示。
import { launch } from './launch.mjs'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import assert from 'node:assert/strict'

const data = mkdtempSync(join(tmpdir(), 'yi-note-wide-'))
const shots = process.env.SHOTS ?? data
const folder = join(data, 'lib', 'doc1')
mkdirSync(join(folder, 'assets'), { recursive: true })
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='
const svg = (c) => `<svg xmlns="http://www.w3.org/2000/svg" width="400" height="200"><rect width="400" height="200" fill="${c}"/></svg>`
writeFileSync(join(folder, 'assets', 'a.svg'), svg('#8ab'))
writeFileSync(join(folder, 'assets', 'b.svg'), svg('#ba8'))
writeFileSync(join(folder, 'in.md'), '# Probe\n\nSome text.\n')
writeFileSync(join(folder, 'document.json'), JSON.stringify({ title: 'Probe', stage: 'ready', updated: new Date().toISOString() }))
const LONG = '\\hat{\\beta}_{it} = ' + Array.from({ length: 14 }, (_, n) => `\\frac{\\alpha_{${n}} X_{i,t-${n}}}{\\sigma_{${n}}}`).join(' + ')
const FRAC = '\\frac{' + 'a+b+c+d+e+f+g+h+'.repeat(9) + 'z}{2}'
const head = Array.from({ length: 11 }, (_, n) => `LongVariable${n}`)
const WIDE = `| ${head.join(' | ')} |\n|${'---|'.repeat(11)}\n| ${head.map((_, n) => n + '.123***').join(' | ')} |\n| [第 25 页](https://example.org/a-rather-long-address/page) | ${head.slice(1).map((_, n) => n).join(' | ')} |`
const SMALL = '| 变量 | N |\n|---|---|\n| 年龄 | 12 |'
const START = ['## 图', `$$\n${LONG}\n$$`, WIDE, SMALL, `行内 $${FRAC}$ 后面。`, String.raw`\* p<0.1，\*\* p<0.01，\*\*\* p<0.001`, 'last'].join('\n\n') + '\n'
mkdirSync(join(data, 'lib', 'doc2'))
writeFileSync(join(data, 'lib', 'doc2', 'in.md'), '# Second\n\nWords here.\n')
writeFileSync(join(data, 'lib', 'doc2', 'document.json'), JSON.stringify({ title: 'Second', stage: 'ready', updated: '2026-01-01T00:00:00.000Z' }))
writeFileSync(join(data, 'lib', 'doc2', 'annotations.json'), JSON.stringify([{ id: 'm', side: 'source', color: 'green', quote: 'Words', prefix: '', suffix: ' here', pos: 0.5, by: 'me', at: new Date().toISOString(), comments: [] }]))
const file = join(folder, 'yi-notes.md')
writeFileSync(file, START)

const app = await launch(data, { LIBRARY_DIR: join(data, 'lib') })
const page = await app.firstWindow()
// 有人正在用这台电脑时，真的鼠标扫过窗口会打断拖动：只认测试自己发的
await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setIgnoreMouseEvents(true))
page.setDefaultTimeout(6000)
const errors = []
page.on('pageerror', (e) => errors.push(e.message))
page.on('console', (m) => m.type() === 'error' && errors.push(m.text()))
const wait = (n) => page.waitForTimeout(n)
const read = () => readFileSync(file, 'utf8')
const until = async (what, test) => { for (let i = 0; i < 100; i++) { if (await test()) return; await wait(50) } throw new Error('等不到：' + what + '\n' + read()) }
const same = (what, want) => until(what, () => read() === want).catch((e) => { console.error('应为：\n' + want); throw e })
const shot = (name) => page.screenshot({ path: join(shots, `wide-${name}.png`) })
const notes = page.locator('[data-note-page]')
const block = notes.locator('.yi-note-block')
const cell = notes.locator('.yi-cell')
const td = (n) => notes.locator(`.yi-table [data-cell="${n}"]`)
const menu = async (target, name) => { await target.click({ button: 'right' }); if (name) await page.getByRole('menuitem', { name, exact: true }).click(); await wait(120) }
const scroller = notes.locator('div:has(> [data-note-sheet])')
/** 笔记不能左右滑，每一行、每一块都不比正文宽 */
const fits = async (when) => {
  const r = await scroller.evaluate((el) => {
    const sheet = el.querySelector('.cm-content').getBoundingClientRect()
    return { over: el.scrollWidth - el.clientWidth, sheet: sheet.width, box: el.querySelector('.yi-note-editor').getBoundingClientRect().width, out: [...el.querySelectorAll('.cm-content > *, .yi-table, .katex-display')].filter((n) => n.getBoundingClientRect().right > sheet.right + 1).length }
  })
  assert(r.over <= 0 && r.sheet <= r.box + 1 && !r.out, when + '：' + JSON.stringify(r))
  return r.sheet
}
const tight = async (when, sel, least) => { const r = await notes.locator(sel).first().evaluate((el) => ({ zoom: Number(el.firstElementChild.style.zoom || 1), over: el.scrollWidth - el.clientWidth })); assert(r.zoom < 1 && r.zoom >= least - 0.01, when + '：先缩小 ' + JSON.stringify(r)); return r }

try {
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1300, 860))
  await page.locator('[data-doc="doc1"] button').first().click()
  await page.getByRole('button', { name: '笔记', exact: true }).click()
  await block.first().waitFor(); await wait(600); await shot('shown')
  const width = await fits('刚打开')
  await tight('长公式', '.yi-note-block .katex-display', 0.7); await tight('宽表格', '.yi-note-block .yi-table', 0.6)
  assert.equal(await notes.locator('.yi-table').nth(1).evaluate((el) => el.firstElementChild.style.zoom), '', '放得下的不缩')

  assert.equal(await notes.locator('.yi-table').first().evaluate((el) => { const r = document.createRange(); r.selectNodeContents(el.querySelectorAll('th')[1]); return new Set([...r.getClientRects()].map((x) => Math.round(x.top))).size }), 1, '单词不从中间断开')

  // ── 转义的星号 ──
  const stars = notes.locator('.cm-line', { hasText: 'p<0.001' })
  assert.equal(await stars.innerText(), '* p<0.1，** p<0.01，*** p<0.001')
  // ── 改格子：表和笔记都不变宽 ──
  const wide = () => notes.locator('.yi-table').first().evaluate((el) => [el.clientWidth, el.scrollWidth, el.firstElementChild.getBoundingClientRect().width])
  const before = await wide()
  for (const n of [11, 22]) {
    await td(n).first().click(); await cell.waitFor(); await wait(80)
    const [box, , table] = await wide()
    assert(box === before[0] && Math.abs(table - before[2]) < 3, `点开第 ${n} 格，表不变宽：${before} → ${await wide()}`); await fits('点开格子')
  }
  await page.keyboard.type(' and a much longer sentence than before', { delay: 4 }); await wait(150); await shot('cell')
  assert(Math.abs((await wide())[2] - before[2]) < 3, `打字也不变宽：${before} → ${await wide()}`)
  await page.keyboard.press('Escape'); await cell.waitFor({ state: 'detached' }); await wait(150); await fits('改完格子')
  // 滚到右边再点：不跳回最左边
  const left = () => notes.locator('.yi-table').first().evaluate((el) => el.scrollLeft)
  await notes.locator('.yi-table').first().evaluate((el) => { el.scrollLeft = 200 }); await wait(100)
  await td(16).first().click(); await cell.waitFor(); await wait(80); assert(Math.abs(await left() - 200) < 3, '点开后还在原处：' + await left())
  await page.keyboard.press('Escape'); await cell.waitFor({ state: 'detached' }); await wait(80); assert(Math.abs(await left() - 200) < 3, '改完还在原处：' + await left())
  // 列少的表也一样
  const small = notes.locator('.yi-table').nth(1)
  await small.locator('[data-cell="3"]').click(); await cell.waitFor(); const thin = await small.evaluate((el) => el.firstElementChild.getBoundingClientRect().width)
  await page.keyboard.type('a few more words'); await wait(100); assert(Math.abs((await small.evaluate((el) => el.firstElementChild.getBoundingClientRect().width)) - thin) < 2, '列少的表打字也不变宽'); await page.keyboard.press('Escape')
  // ── 改公式的源码 ──
  await notes.locator('.yi-note-block .katex-display').first().click(); await notes.locator('.yi-note-peek .katex-display').waitFor(); await wait(150); await shot('math')
  assert.equal(await fits('改公式'), width); await tight('底下的样子', '.yi-note-peek .katex-display', 0.7)
  // ── 光标到了，反斜杠露出来好改 ──
  await stars.click({ position: { x: 3, y: 8 } }); await page.keyboard.press('Meta+ArrowLeft'); await until('露出反斜杠', async () => (await stars.innerText()).startsWith('\\*'))
  assert(read().includes(String.raw`\* p<0.1，\*\* p<0.01，\*\*\* p<0.001`), '源码没动')
  // ── 窗口变窄变宽，跟着重新算 ──
  const zoom = () => notes.locator('.yi-note-block .yi-table').first().evaluate((el) => Number(el.firstElementChild.style.zoom || 1))
  await page.getByRole('button', { name: '铺满' }).click(); await wait(500); await fits('铺满'); await shot('full')
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(900, 860)); await wait(500); await fits('窗口变窄'); assert(await zoom() < 1)
  assert.deepEqual(errors, [])
  console.log('通过')
} catch (e) { await shot('failed').catch(() => {}); console.error('现场 ' + shots, errors); throw e } finally { await app.close().catch(() => {}) }
