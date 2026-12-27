// 端到端：笔记里排版的键盘、右键菜单、拖整节、拖目录、拖列宽，目录跳转的高亮，文字脚注。逐处核对源码。
import { launch } from './launch.mjs'
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import assert from 'node:assert/strict'

const data = mkdtempSync(join(tmpdir(), 'yi-note-layout-'))
const shots = process.env.SHOTS ?? data
const folder = join(data, 'lib', 'doc1')
mkdirSync(join(folder, 'assets'), { recursive: true })
const svg = (c) => `<svg xmlns="http://www.w3.org/2000/svg" width="400" height="160"><rect width="400" height="160" fill="${c}"/></svg>`
writeFileSync(join(folder, 'assets', 'a.svg'), svg('#8ab')); writeFileSync(join(folder, 'assets', 'b.svg'), svg('#ba8'))
writeFileSync(join(folder, 'in.md'), '# Probe\n\nA claim.[^test1] And more.[^2]\n\n[^test1]: A text label.\n[^2]: A number.\n')
writeFileSync(join(folder, 'document.json'), JSON.stringify({ title: 'Probe', stage: 'ready', updated: new Date().toISOString() }))
const TABLE = '| 名称 | 数值 |\n| --- | --- |\n| 乙 | 10 |\n| 甲 | 9 |'
const START = `# 总\n\n开头[^test1]和[^3]。\n\n## 一\n\n一的正文\n\n- 甲条\n- 乙条\n\n## 二\n\n二的正文\n\n${TABLE}\n\n<!-- columns: 1 1 -->\n\n![](assets/a.svg)\n\n<!-- column -->\n\n![](assets/b.svg)\n\n<!-- /columns -->\n\n[^test1]: 文字编号的注释\n[^3]: 数字编号的\n`
const file = join(folder, 'yi-notes.md')
writeFileSync(file, START)
const app = await launch(data, { LIBRARY_DIR: join(data, 'lib') })
const page = await app.firstWindow()
await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setIgnoreMouseEvents(true))
page.setDefaultTimeout(6000)
const errors = []
page.on('pageerror', (e) => errors.push(e.message))
page.on('console', (m) => m.type() === 'error' && errors.push(m.text()))
const wait = (n) => page.waitForTimeout(n)
const read = () => readFileSync(file, 'utf8')
const same = async (what, want) => { for (let i = 0; i < 80; i++) { if (read() === want) return; await wait(50) } assert.equal(read(), want, what) }
const shot = (name) => page.screenshot({ path: join(shots, `note-layout-${name}.png`) })
const notes = page.locator('[data-note-page]')
const line = (text) => notes.locator('.cm-line', { hasText: text }).first()
const undo = async () => { await page.keyboard.press('Meta+z'); await same('撤销', START) }
/** 右键点开，依次点进二级菜单 */
const menu = async (target, ...names) => {
  await target.click({ button: 'right' })
  for (const [i, name] of names.entries()) {
    const item = page.getByRole('menuitem', { name, exact: true }).last()
    await item.waitFor(); await item.hover(); if (i < names.length - 1) { await page.keyboard.press('ArrowRight'); await wait(120) } else { if (process.env.SHOTS && i) await shot('menu-' + name); await item.click() }
  }
  await wait(120)
}
const swapped = START.replace(/(## 一[\s\S]*?)(## 二\n[\s\S]*?)(?=\[\^test1\]:)/, '$2$1')
try {
  await page.locator('[data-doc="doc1"] button').first().click()
  // ── 预览里文字脚注 ──
  await page.locator('.reading', { hasText: 'A claim.' }).first().waitFor(); await wait(300)
  assert((await page.locator('.reading sup').allTextContents()).join().includes('test1'), '预览里显示文字编号'); await shot('preview-footnote')
  await page.getByRole('button', { name: '笔记', exact: true }).click()
  await notes.locator('.yi-table').waitFor(); await wait(500)
  // ── 笔记里脚注：正文是角标，点了互跳 ──
  const refs = notes.locator('.yi-note-fn')
  assert.deepEqual((await refs.allTextContents()).slice(0, 2), ['test1', '3']); await shot('start')
  await refs.first().click(); await wait(500)
  assert(await notes.locator('[data-flash]').count(), '跳到注释时亮一下'); assert.equal(read(), START)
  // ── 目录跳转 ──
  await notes.getByRole('button', { name: '笔记目录' }).click(); await wait(400)
  const toc = notes.locator('[data-toc] [data-toc-item]')
  await toc.nth(2).click(); await wait(250)
  assert((await notes.locator('.cm-line[data-flash]').allTextContents()).join().includes('二'), '跳到的标题亮一下'); await shot('jump')
  assert.equal(await toc.nth(2).getAttribute('aria-current'), 'location')
  // ── 拖目录：整节换位置 ──
  const [a, b] = [await toc.nth(1).boundingBox(), await toc.nth(2).boundingBox()]
  await page.mouse.move(b.x + 40, b.y + 8); await page.mouse.down(); await page.mouse.move(a.x + 40, a.y + 3, { steps: 6 }); await wait(80); await shot('toc-drag')
  await page.mouse.up(); await same('目录里把二拖到一前面', swapped.replace('甲条\n- 乙条\n\n[^', '甲条\n- 乙条\n\n[^')); await undo()
  // ── 键盘 ──
  await line('乙条').click(); await page.keyboard.press('Alt+ArrowUp'); await same('列表条目上移', START.replace('- 甲条\n- 乙条', '- 乙条\n- 甲条'))
  await page.keyboard.press('Alt+ArrowDown'); await same('再移回来', START)
  await page.keyboard.press('Tab'); await same('进一级', START.replace('- 乙条', '  - 乙条')); await page.keyboard.press('Shift+Tab'); await same('退一级', START)
  await page.keyboard.press('Meta+d'); await same('复制一条', START.replace('- 乙条', '- 乙条\n- 乙条')); await undo()
  await line('二的正文').click(); await page.keyboard.press('Alt+ArrowUp'); await same('段落越过标题', START.replace('## 二\n\n二的正文', '二的正文\n\n## 二')); await undo()
  // ── 拖标题的把手：整节一起走 ──
  await line('二').hover()
  await notes.locator('.cm-line', { hasText: /二$/ }).first().hover(); const grip = notes.locator('[data-grip]'); await grip.waitFor(); const g = await grip.boundingBox()
  const to = await notes.locator('.cm-line', { hasText: /一$/ }).first().boundingBox()
  await page.mouse.move(g.x + 8, g.y + 10); await page.mouse.down(); await page.mouse.move(to.x + 30, to.y + 2, { steps: 6 }); await wait(100); await shot('section-drag'); await page.mouse.up()
  await same('拖标题带着整节', swapped); await undo()
  // ── 菜单 ──
  await menu(line('二的正文'), '转成', '引用'); await same('转成引用', START.replace('二的正文', '> 二的正文')); await undo()
  await menu(line('二的正文'), '文字对齐', '文字居中'); await same('居中', START.replace('二的正文', '二的正文\n<!-- text: align=center -->'))
  assert.equal(await line('二的正文').evaluate((el) => getComputedStyle(el).textAlign), 'center'); await undo()
  const td = (n) => notes.locator(`.yi-table [data-cell="${n}"]`)
  await menu(td(3), '这一列', '右对齐'); await same('列对齐', START.replace('| --- | --- |', '| --- | ---: |')); assert.equal(await td(3).evaluate((el) => getComputedStyle(el).textAlign), 'right'); await undo()
  await menu(td(3), '这一列', '升序排列'); await same('排序', START.replace('| 乙 | 10 |\n| 甲 | 9 |', '| 甲 | 9 |\n| 乙 | 10 |')); await undo()
  await menu(td(2), '这一行', '下移一行'); await same('行下移', START.replace('| 乙 | 10 |\n| 甲 | 9 |', '| 甲 | 9 |\n| 乙 | 10 |')); await undo()
  // ── 拖列边改宽 ──
  const c = await td(0).boundingBox()
  await page.mouse.move(c.x + c.width - 1, c.y + 10); const rule = notes.locator('[data-rule]'); await rule.waitFor(); const r = await rule.boundingBox()
  await page.mouse.move(r.x + r.width / 2, r.y + 10); await page.mouse.down(); await page.mouse.move(r.x + 40, r.y + 10, { steps: 4 }); await wait(60)
  const live = await td(0).boundingBox(); assert(Math.abs(live.x + live.width - r.x - 40) < 2, '列边跟着指针：' + JSON.stringify([live, r])); assert.equal(read(), START, '松手前不写'); await shot('column-drag'); await page.mouse.up(); await wait(600)
  const put = await td(0).boundingBox(); assert(Math.abs(put.width - live.width) < 1, '松手不跳'); assert.equal(await notes.locator('.yi-table colgroup').count(), 1)
  const widths = /<!-- table: widths=([\d.]+),([\d.]+) -->/.exec(read()); assert(widths && Math.abs(+widths[1] + +widths[2] - 100) <= 1, read())
  const t = await notes.locator('.yi-table table').boundingBox(); const w = await td(0).boundingBox(); assert(Math.abs(w.width / t.width - widths[1] / 100) < 0.03, '照写的比例排'); await undo()
  await wait(100); assert.equal(await notes.locator('.yi-table colgroup').count(), 0)
  await page.mouse.move(c.x + c.width - 1, c.y + 10); await rule.waitFor(); await page.mouse.move(r.x + r.width / 2, r.y + 10); await page.mouse.down(); await page.mouse.move(r.x + 60, r.y + 10, { steps: 4 }); await wait(60)
  await page.keyboard.press('Escape'); await page.mouse.up(); await wait(100); assert(Math.abs((await td(0).boundingBox()).width - c.width) < 1, 'Esc 放弃'); await same('Esc 不写', START)
  // ── 并排里的一张图：只动它自己 ──
  const pic = notes.locator('.yi-columns img').first()
  await menu(pic, '删除图片'); await same('只删这一张，剩一张就不再并排', START.replace(/<!-- columns[\s\S]*?<!-- column -->\n\n/, '').replace('\n\n<!-- /columns -->', '')); await undo()
  await menu(pic, '这一栏', '往右换'); await same('左右对调', START.replace('a.svg', 'X').replace('b.svg', 'a.svg').replace('X', 'b.svg')); await undo()
  await menu(pic, '这一栏', '各栏上下居中'); await same('上下居中', START.replace('columns: 1 1', 'columns: 1 1 valign=middle')); assert.equal(await notes.locator('.yi-columns').evaluate((el) => getComputedStyle(el).alignItems), 'center'); await undo()
  assert.deepEqual(errors, [])
  console.log('note-layout e2e passed', shots)
} catch (e) { await shot('failed').catch(() => {}); console.error(e, errors, shots); process.exitCode = 1 } finally { await app.close() }
