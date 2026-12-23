// 端到端：导出 Markdown——复制、存文件、带图片、批量。不需要任何模型服务。
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { launch } from './launch.mjs'

const data = mkdtempSync(join(tmpdir(), 'yi-export-')), lib = join(data, 'lib'), out = join(data, 'out')
mkdirSync(out)
const hash = (t) => createHash('sha256').update(t).digest('hex').slice(0, 16)
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64')
const blocks = ['# Growth Model', 'We model the growth of a population.', '![fig](assets/fig_one.png)', 'This paragraph has no translation yet.']
const source = blocks.join('\n\n') + '\n'
const make = (id, title, translated) => {
  const dir = join(lib, id)
  mkdirSync(join(dir, 'assets'), { recursive: true })
  writeFileSync(join(dir, 'in.md'), source)
  writeFileSync(join(dir, 'assets', 'fig_one.png'), png)
  writeFileSync(join(dir, 'assets', 'unused.png'), png)
  writeFileSync(join(dir, 'document.json'), JSON.stringify({ title, stage: 'ready', updated: '2026-01-01T00:00:00Z' }))
  if (!translated) return
  writeFileSync(join(dir, 'in_translated.md'), '# 增长模型\n')
  writeFileSync(join(dir, 'in.yi.json'), JSON.stringify({ language: '简体中文', model: 'm', total: 3, entries: [{ hash: hash(blocks[0]), text: '# 增长模型' }, { hash: hash(blocks[1]), text: '我们对种群的增长建模。' }, null, null] }))
}
make('d1', 'Growth: Model', true)
make('d2', 'Growth: Model', false)
writeFileSync(join(data, '.env'), `LIBRARY_DIR="${lib}"\n`)

const app = await launch(data)
const page = await app.firstWindow()
page.setDefaultTimeout(8000)
const errors = []
page.on('pageerror', (e) => errors.push(e.message))
page.on('console', (m) => m.type() === 'error' && errors.push(m.text()))
const wait = (ms) => page.waitForTimeout(ms)
// 剪贴板是全系统共用的：换成记下来，免得和并行的测试、和用户抢
await page.evaluate(() => { navigator.clipboard.writeText = async (t) => { window.copied = t } })
const copied = () => page.evaluate(() => window.copied)
const dialogs = (save, open) => app.evaluate(({ dialog }, [s, o]) => {
  dialog.showSaveDialog = async (opts) => { globalThis.asked = opts; return s ? { canceled: false, filePath: s } : { canceled: true, filePath: '' } }
  dialog.showOpenDialog = async () => ({ canceled: !o, filePaths: o ? [o] : [] })
}, [save, open])
const pick = async (name) => { await page.click('button[aria-label="导出"]'); await page.getByRole('menuitem', { name }).click(); await wait(300) }
const TRANSLATED = '# 增长模型\n\n我们对种群的增长建模。\n\n![fig](assets/fig_one.png)\n\nThis paragraph has no translation yet.\n'

/** 复制出去的图片是完整路径；存成文件的另有自己的图片文件夹 */
const full = (text) => text.replaceAll('](assets/', `](${lib}/d1/assets/`)

try {
  await page.locator('[data-doc="d1"] button').click()
  await page.getByRole('tab', { name: '翻译' }).waitFor()
  // 没有 PDF：不显示「原文」；快捷键按页签的先后
  const keysFollowTabs = async (expected) => {
    const tabs = page.getByRole('tab')
    assert.deepEqual((await tabs.allInnerTexts()).map((t) => t.trim()), expected)
    for (let i = expected.length; i >= 1; i--) {
      await page.keyboard.press(`Meta+${i}`); await wait(200)
      assert.equal(await tabs.nth(i - 1).getAttribute('aria-selected'), 'true', `⌘${i} → ${expected[i - 1]}`)
    }
  }
  await keysFollowTabs(['编辑', '翻译', '预览'])
  await page.click('button[aria-label="导出"]'); await wait(250)
  await page.screenshot({ path: join(data, 'menu.png') })
  assert.deepEqual((await page.getByRole('menuitem').allInnerTexts()).map((t) => t.trim()), ['复制原文', '复制译文', '导出原文…', '导出译文…'])
  await page.keyboard.press('Escape'); await wait(250)

  // ── 复制 ──
  await pick('复制原文'); assert.equal(await copied(), full(source))
  await pick('复制译文'); assert.equal(await copied(), full(TRANSLATED))
  await page.getByText('有 1 段还没翻译，保留了原文').first().waitFor()

  // ── 存文件：只带用到的图片，链接改过去 ──
  await dialogs(join(out, '我的 稿子.md'))
  await pick('导出译文…'); await page.getByText('已导出', { exact: true }).waitFor()
  assert.equal(await app.evaluate(() => globalThis.asked.defaultPath), 'Growth Model（译文）.md')
  assert.equal(readFileSync(join(out, '我的 稿子.md'), 'utf8'), TRANSLATED.replace('assets/', '我的%20稿子.assets/'))
  assert.deepEqual(readdirSync(join(out, '我的 稿子.assets')), ['fig_one.png'])
  assert.equal(readFileSync(join(lib, 'd1', 'in.md'), 'utf8'), source, '库里的稿子不动')
  await page.screenshot({ path: join(data, 'saved.png') })
  const before = readdirSync(out)
  await dialogs(null); await pick('导出原文…'); assert.deepEqual(readdirSync(out), before, '取消什么都不写')

  // ── 刚敲的字也在里面；没有译文时菜单只有两项 ──
  await page.locator('[data-doc="d2"] button').click(); await page.getByRole('tab', { name: '翻译' }).waitFor({ state: 'detached' })
  await keysFollowTabs(['编辑', '预览'])
  await page.getByText('This paragraph has no translation yet.').first().click()
  await page.keyboard.press('End'); await page.keyboard.type(' JUST TYPED')
  await pick('复制 Markdown'); assert.match(await copied(), /JUST TYPED/, '没落盘的修改先写完再导出')
  await page.click('button[aria-label="导出"]'); assert.equal(await page.getByRole('menuitem').count(), 2); await page.keyboard.press('Escape'); await wait(250)

  // ── 侧边栏：右键一篇；多选批量，重名加序号、不覆盖 ──
  await page.locator('[data-doc="d1"] button').click({ button: 'right' }); await page.getByRole('menuitem', { name: '导出' }).hover()
  await page.getByRole('menuitem', { name: '复制译文' }).click(); await wait(300); assert.equal(await copied(), full(TRANSLATED))
  const batch = join(data, 'batch'); mkdirSync(batch); writeFileSync(join(batch, 'Growth Model.md'), 'mine')
  await dialogs(null, batch)
  // 「导出」子菜单偶尔自己收起，原因还没找到：失败时打印这段时间的焦点与指针事件
  await page.evaluate(() => {
    window.__events = []
    const name = (e) => (e instanceof Element ? `${e.tagName}[${e.getAttribute('role') ?? ''}] ${(e.textContent ?? '').trim().slice(0, 12)}` : 'window')
    for (const type of ['focusin', 'blur', 'pointermove', 'pointerout', 'scroll', 'resize']) window.addEventListener(type, (e) => { window.__events.push(`${Math.round(performance.now())} ${type} ${name(e.target)} ${e.clientX ?? ''},${e.clientY ?? ''}`); if (window.__events.length > 60) window.__events.shift() }, true)
  })
  const select = async () => { await page.locator('[data-doc="d1"] button').click(); await page.locator('[data-doc="d2"] button').click({ modifiers: ['Meta'] }); await page.locator('[data-doc="d2"] button').click({ button: 'right' }); await page.getByRole('menuitem', { name: '导出' }).hover() }
  await select(); await page.getByRole('menuitem', { name: '导出原文 2 篇…' }).waitFor(); await wait(200)
  await page.screenshot({ path: join(data, 'batch.png') })
  await page.getByRole('menuitem', { name: '导出原文 2 篇…' }).click(); await page.getByText('已导出 2 篇').waitFor()
  assert.deepEqual(readdirSync(batch).sort(), ['Growth Model 2.assets', 'Growth Model 2.md', 'Growth Model 3.assets', 'Growth Model 3.md', 'Growth Model.md'])
  assert.equal(readFileSync(join(batch, 'Growth Model.md'), 'utf8'), 'mine', '不覆盖已有文件')
  await wait(300); await dialogs(join(batch, 'Growth Model（译文）.md')); await select(); await wait(200); await page.getByRole('menuitem', { name: '导出译文 1 篇…' }).click(); await wait(500) // 只有一篇有译文：弹的是存为框
  assert(existsSync(join(batch, 'Growth Model（译文）.md')))
  // ── 越界的图片路径不复制 ──
  writeFileSync(join(lib, 'd2', 'in.md'), '![x](assets/../document.json)\n')
  await dialogs(join(out, 'evil.md')); await page.evaluate(() => window.yi.export.save([{ id: 'd2', file: 'in.md' }], 'source')).then((r) => assert.equal(r[0].lost, 1))
  assert(!existsSync(join(out, 'document.json')))
  // 日志里没有正文
  assert(!/population|种群/.test(readFileSync(join(data, 'logs', 'main.log'), 'utf8')), '日志不含正文')
  assert.deepEqual(errors, [])
  console.log('导出端到端通过', data)
} catch (e) {
  await page.screenshot({ path: join(data, 'failed.png') }).catch(() => {})
  console.log('现场', data, errors)
  console.log((await page.evaluate(() => window.__events ?? []).catch(() => [])).join('\n'))
  throw e
} finally { await app.close() }
