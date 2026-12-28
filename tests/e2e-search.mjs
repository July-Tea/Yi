// 端到端：⌘⇧F 全局查找，结果长在侧边栏的文档树里，点一条跳到那一处。不需要任何模型服务。
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { launch } from './launch.mjs'

const data = mkdtempSync(join(tmpdir(), 'yi-search-')), lib = join(data, 'lib')
const hash = (t) => createHash('sha256').update(t).digest('hex').slice(0, 16)
const filler = (i) => `Paragraph ${i} talks about ordinary things in a long enough sentence, so that it wraps over a few lines and fills the page while the reader scrolls past it.`
const make = (id, title, blocks, extra = {}, translate) => {
  const dir = join(lib, id)
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'in.md'), blocks.join('\n\n') + '\n')
  writeFileSync(join(dir, 'document.json'), JSON.stringify({ title, stage: 'ready', updated: '2026-01-01T00:00:00Z', ...extra }))
  if (!translate) return
  const entries = blocks.map((b, i) => ({ hash: hash(b), text: translate(b, i), manual: true }))
  writeFileSync(join(dir, 'in.yi.json'), JSON.stringify({ language: '简体中文', model: 'x', entries }))
  writeFileSync(join(dir, 'in_translated.md'), entries.map((e) => e.text).join('\n\n') + '\n')
}
const long = Array.from({ length: 120 }, (_, i) => filler(i))
long[80] = 'We find that **homophily** shapes ties, and Homophily persists <span class="homophily">over time</span>.'
long[95] = 'A later note on homophily.'
for (const i of [100, 104, 108]) long[i] = `Extra homophily mention ${i}.`
make('d1', 'Networks', long, { folder: 'fa', paper: { authors: ['Ada Lin'], year: 2020 } })
copyFileSync(new URL('./fixtures/sample.pdf', import.meta.url), join(lib, 'd1', '00_original.pdf'))
make('d2', 'Homophily in schools', ['# Homophily in schools', ...Array.from({ length: 60 }, (_, i) => filler(i)), 'Friends are alike.'], {}, (b, i) => (i === 61 ? '朋友之间往往相似，这叫同质性。' : `第 ${i} 段的译文，写得足够长，好让页面能滚动起来，读者一路翻过去。`))
make('d3', 'Unrelated', ['Nothing here.', 'A second paragraph about nothing in particular.'])
writeFileSync(join(lib, 'd3', 'yi-notes.md'), '# 笔记\n\n脚手架这一段是我自己写的。[p.1](#quote "出处里的原话不算")\n')
writeFileSync(join(lib, 'd3', 'annotations.json'), JSON.stringify([{ id: 'm1', side: 'source', quote: 'second paragraph', prefix: 'A ', suffix: ' about', pos: 0.4, color: 'yellow', comments: [{ id: 'c1', by: 'me', text: '评论里提到了鹰架理论', at: new Date().toISOString() }], created: new Date().toISOString() }]))
writeFileSync(join(lib, '.yi-library.json'), JSON.stringify({ folders: [{ id: 'fa', name: '社会网络' }, { id: 'fb', name: '空组' }], order: [] }))
writeFileSync(join(data, '.env'), `LIBRARY_DIR="${lib}"\n`)

const app = await launch(data)
const page = await app.firstWindow()
page.setDefaultTimeout(6000)
const errors = []
page.on('pageerror', (e) => errors.push(e.message))
page.on('console', (m) => m.type() === 'error' && errors.push(m.text()))
const wait = (ms) => page.waitForTimeout(ms)
const shot = (name) => page.screenshot({ path: join(data, name + '.png') })
const box = page.getByRole('textbox', { name: '搜索标题与全文' })
const results = page.locator('[data-result]')
const docs = () => page.evaluate(() => [...document.querySelectorAll('[data-doc]')].map((e) => e.dataset.doc).join(' '))
const until = (fn, arg) => page.waitForFunction(fn, arg)
/** 醒目标出的那一处：文字，以及离正文区顶上多高（0～1） */
const now = () => page.evaluate(() => {
  const body = document.querySelector('[data-doc-body]').getBoundingClientRect()
  return [...(CSS.highlights.get('yi-search-now') ?? [])].map((r) => ({ text: r.toString(), at: (r.getBoundingClientRect().top - body.top) / body.height }))
})
const lands = async (text, why) => {
  await wait(900)
  const all = await now()
  assert(all.length && all.every((n) => n.text.toLowerCase() === text && n.at > 0.05 && n.at < 0.9), `${why}：${JSON.stringify(all)}`)
}

try {
  await page.locator('[data-doc="d1"]').waitFor()

  // ── 侧边栏收着时按 ⌘⇧F：展开并聚焦 ──
  await page.click('role=button[name=/收起侧边栏/]'); await wait(500)
  await page.keyboard.press('Meta+Shift+f')
  assert.equal(await box.evaluate((el) => el === document.activeElement), true, '光标在搜索框')
  await page.keyboard.type('homophily')
  await page.locator('[data-found]').first().waitFor(); await wait(500)
  assert.equal(await docs(), 'd1 d2', '只剩命中的文档，文件夹还在')
  assert.equal(await page.locator('[data-folder]').count(), 1)
  await page.getByText('2 篇，7 处').waitFor()
  assert.equal(await page.locator('[data-doc="d1"] [data-result]').count(), 3, '先列 3 段')
  assert.equal(await page.locator('[data-doc="d1"] mark').first().textContent(), 'homophily')
  await shot('01-results')
  await page.getByRole('button', { name: '再显示 2 段' }).click()
  assert.equal(await page.locator('[data-doc="d1"] [data-result]').count(), 5)

  // ── 键盘：回车开第一条，焦点仍在搜索框，↓ 回车接着看 ──
  const inPreview = async (why) => assert.equal(await page.getByRole('tab', { name: '预览' }).getAttribute('data-state'), 'active', why)
  await page.keyboard.press('Enter')
  await until(() => document.querySelector('.reading-column .reading'))
  await lands('homophily', '停在命中处')
  await inPreview('编辑页点结果，到预览里看')
  assert.equal(await box.evaluate((el) => el === document.activeElement), true)
  assert.equal(await page.locator('[data-result][aria-current]').count(), 1)
  await shot('02-landed')
  await page.keyboard.press('ArrowDown'); await page.keyboard.press('Enter')
  await lands('homophily', '同一篇里换到下一处')
  assert.match(await page.locator('[aria-current][data-result]').textContent(), /later note/)

  // ── 在原文页、编辑页点，也到预览 ──
  await page.click('role=tab[name="原文"]'); await page.waitForSelector('.yi-inline [data-block]'); await wait(500)
  await results.nth(1).click()
  await lands('homophily', '原文页点结果')
  await inPreview('原文页点结果，到预览里看')

  // ── 只在译文里命中：预览还是原文，标出对应的那一段 ──
  await box.fill('同质性')
  await until(() => document.querySelectorAll('[data-doc]').length === 1)
  assert.match(await results.first().textContent(), /^译文/)
  await results.first().click()
  await until(() => [...(CSS.highlights.get('yi-mark-now') ?? [])].some((r) => r.toString().includes('Friends are alike')))
  await inPreview('译文里的命中也在预览里看')
  assert.equal(await page.getByRole('button', { name: '显示译文' }).getAttribute('aria-pressed'), 'false', '语言不换')
  await shot('04-translated')

  // ── 笔记和批注评论也查得到；出处里带的原话不算 ──
  await box.fill('脚手架')
  await until(() => document.querySelector('[data-result]')?.textContent.startsWith('笔记'))
  assert.match(await results.first().textContent(), /^笔记/)
  await results.first().click()
  await page.locator('[data-note-page] .cm-content').getByText('脚手架这一段').waitFor()
  await box.fill('出处里的原话'); await page.getByText('标题、正文、笔记和评论里都没有找到').waitFor()
  await box.fill('鹰架')
  await until(() => document.querySelector('[data-result]')?.textContent.startsWith('评论'))
  assert.match(await results.first().textContent(), /^评论/)
  await results.first().click()
  await page.getByRole('list', { name: '批注' }).getByText('评论里提到了鹰架理论').first().waitFor()
  await until(() => [...(CSS.highlights.get('yi-mark-now') ?? [])].some((r) => r.toString() === 'second paragraph'))
  await shot('05-comment')
  await page.getByRole('button', { name: '右侧面板' }).click(); await wait(500)

  // ── 选中的文字直接拿来查；开关；没有结果 ──
  await box.fill('同质性')
  await until(() => document.querySelectorAll('[data-doc]').length === 1)
  await page.locator('[data-doc="d2"] button').first().click()
  await box.fill('')
  await until(() => document.querySelectorAll('[data-doc]').length === 3)
  assert.equal(await page.evaluate(() => CSS.highlights.has('yi-search')), false, '清空后正文里的标色消失')
  await page.evaluate(() => { const n = [...document.querySelectorAll('.reading-column .reading p')].find((p) => p.textContent.includes('Friends')).firstChild; getSelection().setBaseAndExtent(n, 0, n, 7) })
  await page.keyboard.press('Meta+Shift+f')
  assert.equal(await box.inputValue(), 'Friends')
  await box.fill('HOMOPHILY')
  await until(() => document.querySelectorAll('[data-doc]').length === 2)
  await page.getByRole('button', { name: '区分大小写' }).click()
  await page.getByText('标题、正文、笔记和评论里都没有找到').waitFor()
  await shot('06-empty')
  await page.getByRole('button', { name: '区分大小写' }).click()
  await page.locator('[data-found]').first().waitFor()

  // ── 稿子改过以后，点旧结果仍落到最近的一处 ──
  await results.first().waitFor()
  writeFileSync(join(lib, 'd1', 'in.md'), ['New first.', 'New second.', ...long].join('\n\n') + '\n')
  await page.locator('[data-doc="d1"] [data-result]').first().click()
  await page.locator('[data-doc-body]').getByText('homophily').first().waitFor()
  await lands('homophily', '段号错开也找得到')

  // ── Esc：先清空，再离开 ──
  await box.focus()
  await page.keyboard.press('Escape')
  assert.equal(await box.inputValue(), '')
  await until(() => document.querySelectorAll('[data-doc]').length === 3)
  await page.keyboard.press('Escape')
  assert.equal(await box.evaluate((el) => el === document.activeElement), false)

  assert(!/homophily|同质性/i.test(readFileSync(join(data, 'logs', 'main.log'), 'utf8')), '查找词不进日志')
  assert.deepEqual(errors, [])
  console.log('全局查找：通过', data)
} catch (e) {
  await shot('failed').catch(() => {})
  console.error('现场：' + data, errors)
  throw e
} finally {
  await app.close()
}
