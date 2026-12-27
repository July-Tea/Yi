// 端到端：双指轻点两下，指针下是正在编辑的那一段时也能放大、再点两下复原，编辑状态不丢。
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { copyFileSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { launch } from './launch.mjs'

const data = mkdtempSync(join(tmpdir(), 'yi-smart-')), folder = join(data, 'lib', 'd1')
mkdirSync(folder, { recursive: true })
copyFileSync(new URL('./fixtures/sample.pdf', import.meta.url), join(folder, '00_original.pdf'))
writeFileSync(join(folder, 'document.json'), JSON.stringify({ title: 'Smart probe', stage: 'ready' }))
const long = 'words that make this paragraph wrap over several lines in a narrow column beside the page. '
const B = ['# Smart zoom title', 'Alpha ' + long.repeat(3), 'Beta ' + long.repeat(3), '- first item\n- second item', '$$\nE = mc^2\n$$', '| Name | Value |\n|---|---|\n| aa | bb |', '> Quoted ' + long]
writeFileSync(join(folder, 'in.md'), B.join('\n\n') + '\n')
writeFileSync(join(folder, 'in.yi.json'), JSON.stringify({ language: '简体中文', model: 'm', total: B.length, entries: B.map((b) => ({ hash: createHash('sha256').update(b).digest('hex').slice(0, 16), text: b.replace('Alpha', '甲'), manual: true })) }))
writeFileSync(join(data, '.env'), `LIBRARY_DIR="${join(data, 'lib')}"\n`)

const app = await launch(data)
const page = await app.firstWindow()
page.setDefaultTimeout(5000)
const errors = [], fails = []
page.on('pageerror', (e) => errors.push(e.message))
const wait = (ms) => page.waitForTimeout(ms)
const badge = page.locator('button[aria-label="恢复原大小"]')
const smart = async () => { await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.send('gesture:smartzoom')); await wait(650) }
/** 指着 target 点两下放大、再点两下复原；keep 是期间不能消失的编辑器 */
const probe = async (name, target, keep) => {
  const b = await target.boundingBox()
  const at = { x: b.x + Math.min(40, b.width / 2), y: b.y + Math.min(12, b.height / 2) }
  await page.mouse.move(at.x, at.y); await wait(60)
  await smart()
  const zoomed = await badge.count() === 1
  const s = zoomed && await target.boundingBox()
  const bad = []
  if (!zoomed) bad.push('没有放大')
  else {
    if (!(s.width > b.width * 1.04)) bad.push(`宽度没变大 ${b.width} → ${s.width}`)
    if (at.y < s.y - 3 || at.y > s.y + s.height + 3) bad.push('指针下的那段跑开了')
    if (name === '原文页 正文') await page.screenshot({ path: join(data, 'zoomed.png') })
    if (keep && !(await keep.count())) bad.push('放大后编辑状态丢了')
    await page.mouse.move(at.x, Math.min(Math.max(at.y, s.y + 4), s.y + s.height - 4))
    await smart()
    if (await badge.count()) { bad.push('没有复原'); await page.keyboard.press('Meta+0') }
    const e = await target.boundingBox()
    if (Math.abs(e.width - b.width) > 1) bad.push('复原后宽度不对')
    if (keep && !(await keep.evaluate((el) => el.contains(document.activeElement)))) bad.push('光标丢了')
  }
  console.log(bad.length ? '✗' : '✓', name, bad.join('；'))
  if (bad.length) fails.push(name)
}
// PART=1 原文页，2 其余几页；不设则全跑
const runs = (n) => !process.env.PART || process.env.PART === n
try {
  await page.locator('[data-doc="d1"] button').click()
  if (runs('1')) {
  await page.getByRole('tab', { name: '原文' }).click()
  await page.locator('[data-page="1"] .textLayer span').first().waitFor()
  const block = (i) => page.locator(`.yi-inline [data-block="${i}"]`)
  await probe('原文页 没在编辑的段', block(1).locator('p'))
  for (const [i, name] of [[1, '正文'], [0, '标题'], [3, '列表'], [4, '公式'], [6, '引用']]) {
    await block(i).click({ position: { x: 40, y: 18 } })
    const cm = block(i).locator('.cm-content'); await cm.waitFor(); await wait(150)
    await probe('原文页 ' + name, cm.locator('.cm-line').first(), cm)
    if (i === 1) await probe('原文页 编辑着别段时的另一段', block(2).locator('p'))
  }
  await block(5).locator('td').first().click(); await block(5).locator('.yi-cell').waitFor()
  await probe('原文页 表格单元格', block(5).locator('table'), block(5).locator('.yi-cell'))
  await page.keyboard.press('Escape'); await wait(200)
  // 段落边上的留白也算那一段
  await block(1).click({ position: { x: 40, y: 18 } }); await block(1).locator('.cm-content').waitFor(); await wait(150)
  const pad = await block(1).boundingBox()
  await page.mouse.move(pad.x + 3, pad.y + 20); await smart()
  if (!(await badge.count())) fails.push('原文页 段落左侧留白')
  await smart()
  if (await badge.count()) fails.push('原文页 留白处没有复原')

  }
  if (runs('2')) {
  await page.getByRole('tab', { name: '编辑' }).click(); await page.waitForSelector('[data-row="1"]'); await wait(400)
  const row = page.locator('[data-row="1"]')
  await probe('编辑页 没在编辑的段', page.locator('[data-row="2"] [data-col="a"] pre'))
  // 光标会从原文页跟过来，那时这段已经在编辑
  if (await row.locator('pre').count()) await row.locator('pre').click()
  const cm = row.locator('.cm-content'); await cm.waitFor(); await wait(150)
  await probe('编辑页 正在编辑的段', cm.locator('.cm-line').first(), cm)
  await probe('编辑页 右侧预览', row.locator('[data-col="b"] p'))
  await page.keyboard.type('Z'); await wait(100)
  assert.match(await cm.innerText(), /Z/, '复原后还能接着打字')

  await page.getByRole('tab', { name: '预览' }).click(); await wait(500)
  await probe('预览页', page.locator('.yi-paper .reading p').first())
  await page.getByRole('tab', { name: '翻译' }).click(); await page.locator('[data-col="b"] .reading p').first().waitFor(); await wait(400)
  const zh = page.locator('[data-col="b"]').filter({ hasText: '甲' }).first()
  await probe('翻译页 没在编辑的译文', zh.locator('.reading p').first())
  await probe('翻译页 原文栏', page.locator('[data-col="a"] .reading p').first())
  await zh.locator('.reading p').first().dblclick(); const area = page.locator('textarea.reading'); await area.waitFor(); await wait(150)
  await probe('翻译页 正在编辑的译文', area, area)
  }
  assert.deepEqual(errors, []); assert.deepEqual(fails, [])
  console.log('智能缩放：通过', data)
} catch (e) { await page.screenshot({ path: join(data, 'failed.png') }).catch(() => {}); console.error('现场：' + data, errors); throw e }
finally { await app.close() }
