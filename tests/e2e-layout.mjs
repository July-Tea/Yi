// 端到端：分屏时缩小窗口、⌘W 只关设置、关窗口再开回到原来那一页、退出后接着看、划词条的次序。
import { launch } from './launch.mjs'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import assert from 'node:assert/strict'

const data = mkdtempSync(join(tmpdir(), 'yi-layout-'))
const shots = process.env.SHOTS ?? data
for (const id of ['doc1', 'doc2']) {
  mkdirSync(join(data, 'lib', id), { recursive: true })
  writeFileSync(join(data, 'lib', id, 'in.md'), [`# Title ${id}`, ...Array.from({ length: 40 }, (_, i) => `Paragraph ${i} of ${id} is long enough to wrap when four columns share a narrow window.`)].join('\n\n'))
  writeFileSync(join(data, 'lib', id, 'document.json'), JSON.stringify({ title: `Title ${id}`, stage: 'ready', updated: new Date().toISOString() }))
}
const errors = []
let app, page
const watch = (p) => { p.setDefaultTimeout(8000); p.on('pageerror', (e) => errors.push(e.message)); return p }
const start = async () => { app = await launch(data, { LIBRARY_DIR: join(data, 'lib'), YI_E2E_STAY: '1' /* 要核对窗口的位置 */ }); page = watch(await app.firstWindow()); await page.locator('[data-doc="doc2"]').waitFor() }
const wait = (n) => page.waitForTimeout(n)
const size = (w, h = 760) => app.evaluate(({ BrowserWindow }, [w, h]) => BrowserWindow.getAllWindows()[0].setSize(w, h), [w, h])
const columns = () => page.evaluate(() => {
  const r = (s) => { const b = document.querySelector(s).getBoundingClientRect(); return { left: Math.round(b.left), right: Math.round(b.right), width: Math.round(b.width) } }
  return { total: innerWidth, side: r('[data-sidebar-box]'), doc: r('#page'), dock: r('[data-dock-box]') }
})
/** 三栏都看得见，一栏挨一栏，谁也不盖谁 */
const beside = (c, what, least = 216) => {
  const say = what + ' ' + JSON.stringify(c)
  assert(c.side.width >= 239 && c.doc.width >= 219 && c.dock.width >= least, say)
  assert(c.side.right <= c.doc.left + 2 && c.doc.right <= c.dock.left + 2 && c.dock.right <= c.total + 1, say)
}
const panel = () => page.locator('aside[aria-label="右侧面板"]')
const panes = () => page.evaluate(() => [...document.querySelectorAll('[data-tab-body]:not([inert])')].map((e) => { const r = e.getBoundingClientRect(); return { tab: e.dataset.tabBody, left: Math.round(r.left), top: Math.round(r.top), width: Math.round(r.width) } }).sort((a, b) => a.left - b.left || a.top - b.top))
try {
  await start()
  await page.locator('[data-doc="doc2"] button').first().click()
  await page.click('role=tab[name="预览"]')
  await page.waitForSelector('.reading-column .reading h1')
  await size(1500); await wait(300)
  await page.keyboard.press('Meta+Shift+KeyN'); await wait(500)
  // 页签拖到左半边：左右分屏
  await panel().getByRole('tab', { name: '笔记' }).dragTo(panel(), { targetPosition: { x: 30, y: 140 } })
  await wait(500)
  let two = await panes()
  assert(two.length === 2 && two[0].tab === 'note' && two[1].tab === 'ask' && two[0].left < two[1].left && two[0].width >= 216 && two[1].width >= 216, '左右分屏 ' + JSON.stringify(two))
  const wide = await columns(); beside(wide, '1500', 434)
  for (const w of [1280, 1100, 900]) { await size(w); await wait(250); beside(await columns(), String(w), 434); await page.screenshot({ path: join(shots, `split-${w}.png`) }) }
  // 窄的时候开合，照样都在
  await page.getByRole('button', { name: '右侧面板' }).click(); await wait(500); await page.getByRole('button', { name: '右侧面板' }).click(); await wait(500); beside(await columns(), '900 重开右侧栏', 434)
  await size(1500); await wait(300)
  const back = await columns(); for (const c of ['side', 'dock']) assert(Math.abs(back[c].width - wide[c].width) <= 2, '拉宽后恢复 ' + JSON.stringify([wide, back]))

  // ⌘[ 开合侧边栏，⌘] 开合右侧面板；在笔记里按也一样，不当缩进
  const sidebarShown = () => page.evaluate(() => !document.querySelector('[data-sidebar-box]').inert)
  const editor = page.locator('[data-note-page] .cm-content')
  await editor.click(); await page.keyboard.type('- a')
  const typed = await editor.innerText()
  await page.keyboard.press('Meta+BracketLeft'); await wait(500); assert.equal(await sidebarShown(), false, '⌘[ 收起侧边栏')
  await page.keyboard.press('Meta+BracketLeft'); await wait(500); assert.equal(await sidebarShown(), true, '再按展开')
  await page.keyboard.press('Meta+BracketRight'); await panel().waitFor({ state: 'detached' })
  await page.keyboard.press('Meta+BracketRight'); await panel().waitFor(); await wait(500)
  assert.equal(await editor.innerText(), typed, '笔记内容不因快捷键缩进')
  beside(await columns(), '快捷键开合之后', 434)

  // 分屏的那条线能拖
  const split = await panel().getByRole('separator', { name: '调整分屏' }).boundingBox()
  two = await panes()
  await page.mouse.move(split.x + split.width / 2, 300); await page.mouse.down(); await page.mouse.move(split.x + 60, 300, { steps: 5 }); await page.mouse.up(); await wait(150)
  assert((await panes())[0].width - two[0].width > 30, '分屏线拖得动')

  // 滚动条不和边缘打架：刚滚完、滑块还显示着，从边缘内侧 3px 照样是拖宽度
  for (const [id, column, side] of [['sidebar-resize', 'side', 1], ['dock-resize', 'dock', -1]]) {
    const before = await columns(), edge = await page.locator('#' + id).boundingBox()
    await page.mouse.move(before.doc.left + 200, 400); await page.mouse.wheel(0, 160); await wait(80)
    await page.mouse.move(edge.x - 3, 420); await wait(120)
    assert.equal(await page.evaluate((x) => { for (let y = 160; y < 700; y += 6) if (document.elementFromPoint(x, y)?.closest('.yi-scrollbars')) return y; return 0 }, edge.x - 3), 0, '边上没有滚动条挡着')
    if (id === 'dock-resize') await page.screenshot({ path: join(shots, 'edge.png') })
    await page.mouse.down(); await page.mouse.move(edge.x - 3 - side * 30, 420, { steps: 5 }); await page.mouse.up(); await wait(150)
    const after = await columns()
    assert(Math.abs(after[column].width - before[column].width) > 15, `${id} 拖得动：` + JSON.stringify([before, after]))
  }

  // 拖回另一栏合并；拖到下半边是上下分屏
  await panel().getByRole('tab', { name: '笔记' }).dragTo(panel(), { targetPosition: { x: (await panel().boundingBox()).width - 30, y: 140 } }); await wait(400)
  assert.equal((await panes()).length, 1, '并成一栏')
  const all = await panel().boundingBox()
  await panel().getByRole('tab', { name: '批注' }).dragTo(panel(), { targetPosition: { x: all.width / 2, y: all.height - 40 } }); await wait(400)
  const stacked = await panes()
  assert(stacked.length === 2 && stacked[0].left === stacked[1].left && stacked[0].top !== stacked[1].top && stacked[0].tab === 'note' && stacked[1].tab === 'marks', '上下分屏 ' + JSON.stringify(stacked))
  await page.screenshot({ path: join(shots, 'stacked.png') })
  await page.locator('[data-place="line"]').evaluate((el) => { el.scrollTop = 0 }); await wait(200)

  // 划词条：记笔记、问 AI、评论
  await page.evaluate(() => { const p = document.querySelectorAll('.reading-column .reading > p')[1]; const r = document.createRange(); r.selectNodeContents(p); getSelection().removeAllRanges(); getSelection().addRange(r) })
  await page.getByRole('toolbar', { name: '批注' }).waitFor()
  assert.deepEqual((await page.getByRole('toolbar', { name: '批注' }).getByRole('button').allInnerTexts()).map((t) => t.trim()).filter(Boolean), ['记笔记', '问 AI', '评论'])

  const spot = await page.evaluate(() => { const r = getSelection().getRangeAt(0).getClientRects()[0]; return { x: r.left + 30, y: r.top + r.height / 2 } })
  await page.mouse.click(spot.x, spot.y, { button: 'right' })
  assert.deepEqual((await page.getByRole('menuitem').allInnerTexts()).map((t) => t.split('\n')[0].trim()).slice(1, 4), ['高亮', '记笔记', '评论'])
  await page.keyboard.press('Escape')

  // ⌘W：设置开着时只关设置，并且拦住菜单里的「关闭窗口」
  await page.getByRole('button', { name: '设置' }).first().click()
  const dialog = page.getByRole('dialog', { name: '设置' }); await dialog.waitFor(); await wait(200)
  await page.evaluate(() => { window.__w = []; window.addEventListener('keydown', (e) => e.code === 'KeyW' && window.__w.push(e.defaultPrevented), true) })
  await page.keyboard.press('Meta+w'); await dialog.waitFor({ state: 'detached' }); await wait(200)
  await page.keyboard.press('Meta+w')
  assert.deepEqual(await page.evaluate(() => window.__w), [true, false], '设置关了以后，⌘W 照旧关窗口')

  // 关窗口再开：还是这一篇、这个视图、这个位置和大小
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setBounds({ x: 120, y: 90, width: 1100, height: 700 })); await wait(300)
  const size0 = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].getBounds())
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].close()); await new Promise((r) => setTimeout(r, 400))
  const next = app.waitForEvent('window'); await app.evaluate(({ app }) => void app.emit('activate')); page = watch(await next)
  await page.locator('.reading-column .reading h1', { hasText: 'Title doc2' }).waitFor()
  assert.deepEqual(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].getBounds()), size0)
  await wait(600); beside(await columns(), '重开后'); assert.equal((await panes()).length, 2, '重开后还是分着屏')
  const gone = app.waitForEvent('close'); await app.evaluate(({ app }) => void setTimeout(() => app.quit())); await gone

  // 退出应用再开：还是原来那一页，窗口还在原处、还是那么大
  await start(); await page.locator('.reading-column .reading h1', { hasText: 'Title doc2' }).waitFor()
  assert.deepEqual(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].getBounds()), size0)
  assert.deepEqual(errors, [])
  console.log('通过')
} catch (e) { await page?.screenshot({ path: join(shots, 'failed.png') }).catch(() => {}); console.error('截图在 ' + shots); throw e } finally { await app?.close().catch(() => {}) }
