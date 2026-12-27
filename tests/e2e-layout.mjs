// 端到端：四栏同时开着缩小窗口、⌘W 只关设置、关窗口再开回到原来那一页、退出后从头开始、划词条的次序。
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
const start = async () => { app = await launch(data, { LIBRARY_DIR: join(data, 'lib') }); page = watch(await app.firstWindow()); await page.locator('[data-doc="doc2"]').waitFor() }
const wait = (n) => page.waitForTimeout(n)
const size = (w, h = 760) => app.evaluate(({ BrowserWindow }, [w, h]) => BrowserWindow.getAllWindows()[0].setSize(w, h), [w, h])
const columns = () => page.evaluate(() => {
  const r = (s) => { const b = document.querySelector(s).getBoundingClientRect(); return { left: Math.round(b.left), right: Math.round(b.right), width: Math.round(b.width) } }
  return { total: innerWidth, side: r('[data-sidebar-box]'), doc: r('#page'), note: r('[data-note-box]'), chat: r('[data-agent-box]') }
})
/** 四栏都看得见，一栏挨一栏，谁也不盖谁 */
const beside = (c, what) => {
  const say = what + ' ' + JSON.stringify(c)
  assert(c.side.width >= 239 && c.doc.width >= 219 && c.note.width >= 216 && c.chat.width >= 216, say)
  assert(c.side.right <= c.doc.left + 2 && c.doc.right <= c.note.left + 2 && c.note.right <= c.chat.left + 2 && c.chat.right <= c.total + 1, say)
}
try {
  await start()
  await page.locator('[data-doc="doc2"] button').first().click()
  await page.click('role=tab[name="预览"]')
  await page.waitForSelector('.reading-column .reading h1')
  await size(1500); await wait(300)
  await page.getByRole('button', { name: '笔记', exact: true }).click(); await wait(500)
  await page.getByRole('button', { name: '右侧面板' }).click(); await wait(500)
  const wide = await columns(); beside(wide, '1500')
  for (const w of [1280, 1100, 900]) { await size(w); await wait(250); beside(await columns(), String(w)); await page.screenshot({ path: join(shots, `four-${w}.png`) }) }
  // 窄的时候开合，照样都在
  await page.keyboard.press('Meta+Shift+N'); await wait(500); await page.keyboard.press('Meta+Shift+N'); await wait(500); beside(await columns(), '900 重开笔记')
  await page.getByRole('button', { name: '右侧面板' }).click(); await wait(500); await page.getByRole('button', { name: '右侧面板' }).click(); await wait(500); beside(await columns(), '900 重开面板')
  await size(1500); await wait(300)
  const back = await columns(); for (const c of ['side', 'note', 'chat']) assert(Math.abs(back[c].width - wide[c].width) <= 2, '拉宽后恢复 ' + JSON.stringify([wide, back]))

  // 滚动条不和边缘打架：刚滚完、滑块还显示着，从边缘内侧 3px 照样是拖宽度
  for (const [id, column, side] of [['sidebar-resize', 'side', 1], ['note-resize', 'note', -1], ['agent-resize', 'chat', -1]]) {
    const before = await columns(), edge = await page.locator('#' + id).boundingBox()
    await page.mouse.move(before.doc.left + 200, 400); await page.mouse.wheel(0, 160); await wait(80)
    await page.mouse.move(edge.x - 3, 420); await wait(120)
    assert.equal(await page.evaluate((x) => { for (let y = 160; y < 700; y += 6) if (document.elementFromPoint(x, y)?.closest('.yi-scrollbars')) return y; return 0 }, edge.x - 3), 0, '边上没有滚动条挡着')
    if (id === 'note-resize') await page.screenshot({ path: join(shots, 'edge.png') })
    await page.mouse.down(); await page.mouse.move(edge.x - 3 - side * 30, 420, { steps: 5 }); await page.mouse.up(); await wait(150)
    const after = await columns()
    assert(Math.abs(after[column].width - before[column].width) > 15, `${id} 拖得动：` + JSON.stringify([before, after]))
  }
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

  // 关窗口再开：还是这一篇、这个视图、这么大
  const size0 = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].getSize())
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].close()); await new Promise((r) => setTimeout(r, 400))
  const next = app.waitForEvent('window'); await app.evaluate(({ app }) => void app.emit('activate')); page = watch(await next)
  await page.locator('.reading-column .reading h1', { hasText: 'Title doc2' }).waitFor()
  assert.deepEqual(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].getSize()), size0)
  await wait(600); beside(await columns(), '重开后')
  await app.close()

  // 退出应用再开：回到首页
  await start(); await page.getByText('把 PDF 拖到这里').waitFor()
  assert.deepEqual(errors, [])
  console.log('通过')
} catch (e) { await page?.screenshot({ path: join(shots, 'failed.png') }).catch(() => {}); console.error('截图在 ' + shots); throw e } finally { await app?.close().catch(() => {}) }
