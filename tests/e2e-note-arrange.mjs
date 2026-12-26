// 端到端：笔记里拖着排版面：把手、上下换位、并排、栏宽、撤销；没动到的源码一个字不变。
import { launch } from './launch.mjs'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import assert from 'node:assert/strict'

const data = mkdtempSync(join(tmpdir(), 'yi-note-arrange-'))
const shots = process.env.SHOTS ?? data
const folder = join(data, 'lib', 'doc1')
mkdirSync(join(folder, 'assets'), { recursive: true })
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='
const svg = (c) => `<svg xmlns="http://www.w3.org/2000/svg" width="400" height="200"><rect width="400" height="200" fill="${c}"/></svg>`
writeFileSync(join(folder, 'assets', 'a.svg'), svg('#8ab'))
writeFileSync(join(folder, 'assets', 'b.svg'), svg('#ba8'))
writeFileSync(join(folder, 'in.md'), '# Probe\n\nSome text.\n')
writeFileSync(join(folder, 'document.json'), JSON.stringify({ title: 'Probe', stage: 'ready', updated: new Date().toISOString() }))
const IMAGE = '![图一](assets/a.svg)\n<!-- image: width=60% -->'
const TABLE = '| a | b |\n|---|--:|\n| 1 | 2 |\n<!-- table: lines=grid -->'
const START = `## 总览\n甲段第一行\n甲段第二行\n\n\n乙段\n\n- 第一条\n  - 里面\n- 第二条\n\n${IMAGE}\n\n${TABLE}\n\n结尾\n`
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
const shot = (name) => page.screenshot({ path: join(shots, `arrange-note-${name}.png`) })
const notes = page.locator('[data-note-page]')
const block = notes.locator('.yi-note-block')
const cell = notes.locator('.yi-cell')
const td = (n) => notes.locator(`.yi-table [data-cell="${n}"]`)
const menu = async (target, name) => { await target.click({ button: 'right' }); if (name) await page.getByRole('menuitem', { name, exact: true }).click(); await wait(120) }
let now = START
const edit = async (what, from, to) => { assert(now.includes(from), what); now = now.replace(from, () => to); await same(what, now) }
try {
  await page.locator('[data-doc="doc1"] button').first().click()
  await page.getByRole('button', { name: '笔记', exact: true }).click()
  await block.first().waitFor(); await wait(600)
  const grip = notes.locator('[data-grip]')
  const line = (text) => notes.locator('.cm-line', { hasText: text }).first()
  /** 指到一处，按住把手拖到另一处的某个位置 */
  const drag = async (from, to, fx, fy, name) => {
    await from.hover(); await grip.waitFor()
    const g = await grip.boundingBox()
    await page.mouse.move(g.x + 8, g.y + 10); await page.mouse.down()
    const b = await to.boundingBox()
    await page.mouse.move(b.x + b.width * fx, b.y + b.height * fy, { steps: 6 }); await wait(120)
    assert(await notes.locator('[data-drop-line]').isVisible(), '有落点提示线')
    if (name) await shot(name)
    await page.mouse.up()
  }
  // ── 把手：指到哪段就在哪段左边 ──
  for (const [what, el] of [['标题', line('总览')], ['正文', line('甲段')], ['列表', line('第一条')], ['图片', notes.locator('.yi-note-block img').first()], ['表格', notes.locator('.yi-table').first()]]) {
    await el.hover(); await grip.waitFor()
    const [g, b] = [await grip.boundingBox(), await el.boundingBox()]
    assert(g.x + g.width <= b.x + 2 && g.y + g.height > b.y && g.y < b.y + b.height, what + JSON.stringify({ g, b }))
  }
  await line('甲段').hover(); await grip.waitFor(); await shot('grip')
  // ── 上下换位置：标题下没空行的也分得开，别处的空行不动 ──
  await drag(line('乙段'), line('甲段'), 0.4, 0.1, 'drag')
  await edit('乙挪到甲上面', '甲段第一行\n甲段第二行\n\n\n乙段\n\n', '乙段\n\n甲段第一行\n甲段第二行\n\n\n')
  assert.equal(await notes.locator('[data-lifted]').count(), 0)
  await page.keyboard.press('Meta+z'); now = START; await same('没点进笔记也能撤销', now)
  await page.keyboard.press('Meta+Shift+z'); await until('重做', () => read() !== START); await page.keyboard.press('Meta+z'); await same('再撤', now)
  assert.equal(readFileSync(join(folder, 'in.md'), 'utf8'), '# Probe\n\nSome text.\n')
  // 拖到一半按 Esc：什么都不改
  await line('乙段').hover(); const g = await grip.boundingBox(); await page.mouse.move(g.x + 8, g.y + 10); await page.mouse.down(); await page.mouse.move(g.x + 100, g.y - 60, { steps: 4 }); await page.keyboard.press('Escape'); await page.mouse.up(); await wait(200)
  assert.equal(read(), START)
  // ── 并排：图和表，题注跟着走 ──
  await drag(notes.locator('.yi-table').first(), notes.locator('.yi-note-block img').first(), 0.97, 0.5, 'beside')
  const pair = `<!-- columns: 1 1 -->\n\n${IMAGE}\n\n<!-- column -->\n\n${TABLE}\n\n<!-- /columns -->`
  await edit('图表并排', IMAGE + '\n\n' + TABLE, pair)
  await notes.locator('.yi-columns .yi-table').waitFor(); await wait(200)
  // 调栏宽
  await notes.locator('.yi-columns .yi-table').hover()
  const gap = await notes.locator('[data-gap="0"]').boundingBox()
  await page.mouse.move(gap.x + 6, gap.y + 20); await page.mouse.down(); await page.mouse.move(gap.x - 60, gap.y + 20, { steps: 5 }); await page.mouse.up()
  await until('栏宽写进去', () => /<!-- columns: (\d\d) (\d\d) -->/.test(read()))
  const [, w1, w2] = /<!-- columns: (\d\d) (\d\d) -->/.exec(read()); assert(+w1 < +w2)
  now = now.replace('columns: 1 1', `columns: ${w1} ${w2}`); await same('只改了栏宽', now); await wait(200); await shot('columns')
  // 点一下把手：菜单里能取消并排
  await notes.locator('.yi-columns img').hover(); await grip.click(); await page.getByRole('menuitem', { name: '取消并排' }).waitFor(); await shot('grip-menu'); await page.getByRole('menuitem', { name: '取消并排' }).click()
  now = START; await same('取消并排，回到原样', now)
  // ── 光标跟着段落走，接着写不会写错地方；左右并排文字 ──
  await line('乙段').click(); await page.keyboard.press('Meta+ArrowRight'); await wait(100)
  await drag(line('乙段'), line('总览'), 0.4, 0.05)
  await until('乙到最前', () => read().startsWith('乙段\n\n## 总览\n甲段')); await page.keyboard.type('！'); await until('光标还在乙段', () => read().startsWith('乙段！\n\n## 总览'))
  // 窄的时候把手也不出界
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(900, 700)); await wait(800)
  await line('第一条').hover(); await grip.waitFor(); const [n, a] = [await grip.boundingBox(), await notes.boundingBox()]; assert(n.x >= a.x, JSON.stringify({ n, a })); await shot('grip-narrow')
  assert.deepEqual(errors, [])
  console.log('通过')
} catch (e) { await shot('failed').catch(() => {}); console.error('现场 ' + shots, errors); throw e } finally { await app.close().catch(() => {}) }
