// 端到端：设置改了没保存就要关：Esc、⌘W、右上角的叉、点外面、取消、关窗口、退出都先问一声；没改过就直接关。
import { launch } from './launch.mjs'
import { mkdirSync, mkdtempSync, existsSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import assert from 'node:assert/strict'

const data = mkdtempSync(join(tmpdir(), 'yi-settings-leave-'))
const shots = process.env.SHOTS ?? data
mkdirSync(join(data, 'lib'), { recursive: true })
const app = await launch(data, { LIBRARY_DIR: join(data, 'lib') })
const page = await app.firstWindow()
page.setDefaultTimeout(6000)
const errors = []
page.on('pageerror', (e) => errors.push(e.message))
page.on('console', (m) => m.type() === 'error' && errors.push(m.text()))
const box = page.getByRole('dialog', { name: '设置' })
const ask = page.getByRole('alertdialog').or(page.getByRole('dialog', { name: '更改还没保存' })).first()
const gone = async (l) => l.waitFor({ state: 'hidden' })
const open = async () => { await page.getByRole('button', { name: '设置', exact: true }).first().click(); await box.waitFor(); await page.waitForTimeout(250); await page.click('role=tab[name="服务"]') }
// 菜单里的 ⌘W、⌘Q 走的就是关窗口、退出
const close = () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].close())
const quit = () => app.evaluate(({ app }) => { setTimeout(() => app.quit(), 0) })
try {
  await page.getByRole('button', { name: '设置', exact: true }).first().waitFor()
  await open(); await page.keyboard.press('Escape'); await gone(box); assert.equal(await ask.count(), 0)
  await open()
  const field = box.locator('input:not([type=checkbox]):not([type=radio]):visible').first()
  const was = await field.inputValue()
  await field.fill(was + 'x')
  // 改回去就不算改过
  await field.fill(was); await page.keyboard.press('Escape'); await gone(box)
  await open(); await field.fill(was + 'x')
  const ways = {
    Esc: () => page.keyboard.press('Escape'),
    '点外面': () => page.mouse.click(5, 300),
    '右上角的叉': () => box.getByRole('button', { name: /关闭|Close/ }).first().click(),
    '取消': () => box.getByRole('button', { name: '取消', exact: true }).click(),
    '关窗口': close,
    '退出': quit
  }
  for (const [what, go] of Object.entries(ways)) {
    await go()
    await ask.waitFor().catch(() => { throw new Error('没有问：' + what) })
    if (what === 'Esc') { await page.waitForTimeout(250); await page.screenshot({ path: join(shots, 'settings-leave.png') }); assert((await ask.locator('[data-changes]').innerText()).trim()) }
    await ask.getByRole('button', { name: '继续编辑' }).click(); await gone(ask)
    assert(await box.isVisible(), what); assert.equal(await field.inputValue(), was + 'x', what)
  }
  await page.keyboard.press('Escape'); await ask.waitFor(); await ask.getByRole('button', { name: '不保存' }).click(); await gone(box)
  await open(); assert.equal(await field.inputValue(), was, '没有留下'); await field.fill(was + 'y')
  await page.keyboard.press('Escape'); await ask.waitFor(); await ask.getByRole('button', { name: '保存并关闭' }).click(); await gone(box)
  await open(); assert.equal(await field.inputValue(), was + 'y', '存下了')
  // 退出时选不保存：真的退出
  await field.fill(was + 'z'); await quit(); await ask.waitFor()
  const over = app.waitForEvent('close', { timeout: 8000 })
  await ask.getByRole('button', { name: /不保存/ }).click().catch(() => {}); await over
  assert.deepEqual(errors, [])
  console.log('settings-leave e2e passed', shots)
} catch (e) { await page.screenshot({ path: join(shots, 'settings-leave-failed.png') }).catch(() => {}); console.error(e, errors, shots); await app.evaluate(({ app }) => app.exit(1)).catch(() => {}); process.exit(1) }
