// 端到端：看着译文问 AI 就给译文、引的话跳回译文；评论能改；笔记大纲；复制带完整路径；列多的表不超出正文宽。模型是本机假服务。
import { launch as launchApp } from './launch.mjs'
import { createServer } from 'node:http'
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import assert from 'node:assert/strict'

const data = mkdtempSync(join(tmpdir(), 'yi-view-'))
const folder = join(data, 'lib', 'doc 1')
mkdirSync(join(folder, 'assets'), { recursive: true })
writeFileSync(join(folder, 'assets', 'a.svg'), '<svg xmlns="http://www.w3.org/2000/svg" width="300" height="120"><rect width="100%" height="100%" fill="#7aa5c9"/></svg>')
const wide = (n, word = 'Employment') => [Array.from({ length: n }, (_, i) => `${word} ${i}`), Array(n).fill('---'), ...[1, 2, 3].map((r) => Array.from({ length: n }, (_, i) => (i ? `0.${r}${i}21***` : 'Row ' + r)))].map((r) => `| ${r.join(' | ')} |`).join('\n')
const blocks = ['# View probe', 'The treated group grew faster than the control group.', 'Nothing else changed in the sample period.', '![Trend](assets/a.svg)', '> Table 1. Eight columns', wide(8), '> Table 2. Eleven columns', wide(11), '> Table 3. Twenty columns', wide(20), '> Table 4. Narrow', wide(3)]
writeFileSync(join(folder, 'in.md'), blocks.join('\n\n') + '\n')
writeFileSync(join(folder, 'document.json'), JSON.stringify({ title: 'View probe', stage: 'ready', updated: new Date().toISOString() }))
const at = '2026-01-01T00:00:00Z'
writeFileSync(join(folder, 'annotations.json'), JSON.stringify([
  { id: 'm1', side: 'translated', color: 'yellow', quote: '处理组增长更快', prefix: '', suffix: '', pos: 0.05, by: 'me', at, comments: [{ id: 'c1', by: 'me', text: '幅度多大', at }, { id: 'c2', by: 'ai', text: '大约**两成**。', at }] }
]))
writeFileSync(join(folder, 'yi-notes.md'), '随手记一句。\n')

let script = []
const seen = []
const call = (name, args) => ({ tool_calls: [{ index: 0, id: 'c' + Math.random().toString(36).slice(2), type: 'function', function: { name, arguments: JSON.stringify(args) } }] })
const server = createServer(async (req, res) => {
  let body = ''
  for await (const b of req) body += b
  seen.push(JSON.parse(body))
  const delta = script.shift() ?? { content: '好。' }
  const frame = (d, finish_reason = null) => 'data: ' + JSON.stringify({ id: 't', model: 'mock', choices: [{ index: 0, delta: d, finish_reason }] }) + '\n\n'
  res.writeHead(200, { 'content-type': 'text/event-stream' })
  res.end(frame(delta) + frame({}, delta.tool_calls ? 'tool_calls' : 'stop') + 'data: [DONE]\n\n')
})
await new Promise((r) => server.listen(0, '127.0.0.1', r))
const url = `http://127.0.0.1:${server.address().port}/v1`
const app = await launchApp(data, { LIBRARY_DIR: join(data, 'lib'), LLM_API_KEY: 'fake', LLM_MODEL: 'mock', LLM_BASE_URL: url, AGENT_API_KEY: 'fake', AGENT_MODEL: 'mock', AGENT_BASE_URL: url })
const page = await app.firstWindow()
page.setDefaultTimeout(8000)
const errors = []
page.on('pageerror', (e) => errors.push(e.message))
page.on('console', (m) => m.type() === 'error' && errors.push(m.text()))
const wait = (n = 300) => page.waitForTimeout(n)
const shot = (name) => page.screenshot({ path: join(data, name + '.png') })
const until = async (what, test) => { for (let i = 0; i < 160; i++) { if (await test()) return; await wait(50) } throw new Error('等不到：' + what) }
const marks = () => JSON.parse(readFileSync(join(folder, 'annotations.json'), 'utf8'))
const panel = page.locator('aside[aria-label="右侧面板"]')
const said = (r) => JSON.stringify(r.messages)
const ask = async (words) => { await panel.getByRole('textbox').fill(words); await page.keyboard.press('Enter') }

try {
  await page.locator('[data-doc="doc 1"] button').click()
  await page.getByRole('tab', { name: '预览' }).click()
  await page.evaluate(async () => {
    const { rows } = await window.yi.translate.load('doc 1', 'in.md')
    const put = (start, text) => window.yi.translate.saveRow('doc 1', 'in.md', rows.findIndex((r) => r.source.startsWith(start)), text)
    await put('The treated', '处理组增长更快，超过对照组。')
    await put('Nothing else', '样本期内没有别的变化。')
  })
  await page.reload()
  await page.locator('[data-doc="doc 1"] button').click()
  await page.getByRole('tab', { name: '预览' }).click()
  await page.waitForSelector('.reading-column .reading h1')

  // ── 表格：不管几列、窗口多宽，都不比正文宽；放不下的在框里横滚 ──
  for (const width of [1500, 1000]) {
    await app.evaluate(({ BrowserWindow }, w) => BrowserWindow.getAllWindows()[0].setContentSize(w, 900), width)
    for (let i = 0; i < 4; i++) {
      await page.evaluate((i) => document.querySelectorAll('.reading-column > .reading > .yi-table')[i].scrollIntoView({ block: 'center' }), i)
      await wait(250)
      const m = await page.evaluate((i) => {
        const el = document.querySelectorAll('.reading-column > .reading > .yi-table')[i], box = el.getBoundingClientRect(), text = el.parentElement.getBoundingClientRect()
        return { over: Math.max(text.left - box.left, box.right - text.right), inner: el.scrollWidth - el.clientWidth, scrolls: el.hasAttribute('data-scrolls'), fade: getComputedStyle(el).getPropertyValue('--yi-fade-end'), size: parseFloat(getComputedStyle(el.querySelector('td')).fontSize) * Number(el.firstElementChild.style.zoom || 1), body: parseFloat(getComputedStyle(el.parentElement).fontSize) }
      }, i)
      assert(m.over <= 0.5, `第 ${i + 1} 张表超出正文 ${m.over}px（窗口 ${width}）`)
      assert.equal(m.scrolls, m.inner > 1, `第 ${i + 1} 张表 ${JSON.stringify(m)}`)
      assert.equal(m.fade !== '0px', m.scrolls, '横滚的表右边淡出：' + JSON.stringify(m))
      assert(m.size >= m.body * 0.6, '缩得太小：' + JSON.stringify(m))
      await shot(`table-${width}-${i + 1}`)
    }
  }
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1500, 900))
  await page.evaluate(() => { document.querySelector('.reading-column').closest('[data-place]').scrollTop = 0 })

  // ── 看着译文问：给的是译文；引的译文点一下留在译文里 ──
  if (!(await panel.isVisible())) await page.locator('button[aria-label="右侧面板"]').click()
  await panel.getByRole('tab', { name: '研究' }).click()
  await page.getByRole('button', { name: '显示译文' }).click()
  await page.getByText('处理组增长更快，超过对照组。').waitFor()
  script = [call('read', { path: 'doc.md' }), call('read', { path: 'original.md' }), call('add_mark', { quote: '样本期内没有别的变化' }), { content: '见 [样本期内没有别的变化](#quote)。' }]
  await ask('结论是什么')
  await panel.getByRole('link', { name: '样本期内没有别的变化' }).waitFor()
  const results = seen.at(-1).messages.filter((m) => m.role === 'tool').map((m) => JSON.stringify(m.content))
  assert(results[0].includes('处理组增长更快') && !results[0].includes('The treated group'), '读到的是译文')
  assert(results[1].includes('The treated group'), '原文也能对照')
  assert(said(seen.at(-1)).includes('用户正在看译文'))
  await until('批注划在译文上', () => marks().some((m) => m.by === 'ai' && m.side === 'translated' && m.quote.includes('样本期内')))
  await panel.getByRole('link', { name: '样本期内没有别的变化' }).click()
  await wait(400)
  await page.getByRole('button', { name: '显示译文', pressed: true }).waitFor() // 还在看译文
  await shot('translated-quote')

  // ── 换回原文再问：给的是原文；点之前那条中文出处，预览不换语言，标出对应的英文 ──
  await page.getByRole('button', { name: '显示译文' }).click()
  script = [call('read', { path: 'doc.md' }), { content: '见 [The treated group grew faster](#quote)。' }]
  await ask('英文怎么说')
  await panel.getByRole('link', { name: 'The treated group grew faster' }).waitFor()
  assert(JSON.stringify(seen.at(-1).messages.filter((m) => m.role === 'tool').at(-1).content).includes('The treated group'))
  assert(said(seen.at(-1)).includes('用户现在看的是原文'))
  await panel.getByRole('link', { name: '样本期内没有别的变化' }).click()
  await until('标出对应的原文', () => page.evaluate(() => [...(CSS.highlights.get('yi-mark-now') ?? [])].some((r) => /[a-z]{4}/i.test(r.toString()))))
  await page.getByRole('button', { name: '显示译文', pressed: false }).waitFor()
  await page.getByRole('button', { name: '显示译文' }).click()

  // ── 评论：自己的、AI 的都能改；请 AI 回复时看的也是译文 ──
  await panel.getByRole('tab', { name: '批注' }).click()
  await panel.getByText('处理组增长更快').first().click()
  const edit = async (nth, name, text, key = 'Enter') => {
    const item = panel.locator('.group\\/comment').nth(nth)
    await item.hover(); await item.getByRole('button', { name: '修改这条评论' }).click()
    const box = panel.getByRole('textbox', { name: '修改评论' })
    assert.equal(await box.inputValue(), name)
    await box.fill(text); if (nth === 1) await shot('edit-comment'); await box.press(key)
    await box.waitFor({ state: 'detached' })
  }
  await edit(0, '幅度多大', '幅度到底多大')
  await edit(1, '大约**两成**。', '大约**三成**，见表 1。')
  await until('改动落盘', () => marks()[0].comments.map((c) => c.by + c.text).join('|') === 'me幅度到底多大|ai大约**三成**，见表 1。')
  await edit(0, '幅度到底多大', '不改了', 'Escape')
  await panel.getByText('幅度到底多大').waitFor()
  script = [call('read', { path: 'doc.md' }), { content: '三成。' }]
  await panel.getByRole('textbox', { name: '回复' }).fill('确定吗'); await page.keyboard.press('Meta+Enter')
  await panel.getByText('三成。', { exact: true }).waitFor()
  assert(JSON.stringify(seen.at(-1).messages.at(-1).content).includes('处理组增长更快'), '回复时读到的是译文')

  // ── 正文旁收起的评论：没有悬停才出来的「取消高亮」，点开卡片里才有 ──
  const side = page.locator('[data-side-cards] .yi-side-card').first()
  if (await side.count()) { await side.hover(); assert.equal(await side.getByRole('button', { name: '取消高亮' }).count(), 0); await side.click(); await side.getByRole('button', { name: '取消高亮' }).waitFor(); await shot('side-card') }

  // ── 笔记：没有标题就没有大纲；空的时候不再有「让 AI 写一份」 ──
  await page.keyboard.press('Meta+Shift+KeyN')
  const notes = page.locator('aside[aria-label="笔记"]')
  const editor = notes.locator('.cm-content')
  await editor.waitFor()
  assert.equal(await page.getByRole('button', { name: '笔记目录', exact: true }).count(), 0)
  await editor.click(); await page.keyboard.press('Meta+a'); await page.keyboard.press('Backspace')
  await wait(200); assert.equal(await notes.getByText('让 AI 写一份').count(), 0); await shot('notes-empty')
  const body = ['# 总览', ...Array(12).fill('一段话。'), '## 方法', ...Array(12).fill('一段话。'), '## 局限', '样本小。', '![图](assets/a.svg)']
  await page.keyboard.insertText(body.join('\n\n'))
  // 和正文的目录一个样：左缘短横线，指上去展开，移开收起；按钮固定成一栏
  const toc = notes.locator('nav[aria-label="笔记目录"]')
  const entries = toc.getByRole('button', { name: /^(?!打开目录$).+/ })
  const rail = toc.locator('[aria-hidden]')
  await rail.waitFor()
  const [edge, words] = [await rail.boundingBox(), await editor.boundingBox()]
  assert(edge.x - (await notes.boundingBox()).x < 12 && edge.x + 16 < words.x, '短横线在左缘，不压字')
  assert.equal(await entries.count(), 0)
  await rail.hover(); await entries.first().waitFor(); await wait(300)
  assert.deepEqual(await entries.allInnerTexts(), ['总览', '方法', '局限']); await shot('notes-outline')
  const headingAt = (name) => notes.locator('.cm-line', { hasText: name }).first().boundingBox().then((b) => b.y)
  await entries.nth(1).click()
  await until('跳到那一节', async () => Math.abs(await headingAt('方法') - (await notes.locator('.cm-editor').evaluate((el) => el.closest('.overflow-auto').getBoundingClientRect().top))) < 60)
  await until('标出这一节', async () => await toc.locator('button[aria-current]').innerText() === '方法')
  await page.mouse.move((await notes.boundingBox()).x + 300, 700); await entries.first().waitFor({ state: 'detached' })
  await page.getByRole('button', { name: '笔记目录', exact: true }).click(); await wait(600)
  assert.deepEqual(await entries.allInnerTexts(), ['总览', '方法', '局限'])
  const pinned = await toc.boundingBox()
  assert((await editor.boundingBox()).x >= pinned.x + pinned.width, '固定后笔记让位'); await shot('notes-outline-pinned')
  assert.equal(await page.locator('nav[data-toc][aria-label="目录"]').count(), 0, '不连带论文的目录')
  await page.getByRole('button', { name: '笔记目录', exact: true }).click(); await wait(600)
  assert.equal(await toc.count(), 0, '再点就不显示'); assert.notEqual(await page.evaluate(() => localStorage.getItem('yi.outline')), 'off', '论文的不跟着变'); await shot('notes-outline-off')
  await page.getByRole('button', { name: '笔记目录', exact: true }).click(); await rail.waitFor()

  // ── 复制：图片写成完整路径 ──
  await page.evaluate(() => { navigator.clipboard.writeText = async (t) => { window.copied = t } })
  await page.getByRole('button', { name: '导出笔记', exact: true }).click(); await page.getByRole('menuitem', { name: '复制 Markdown' }).click()
  await until('复制了', () => page.evaluate(() => !!window.copied))
  assert((await page.evaluate(() => window.copied)).includes(`![图](<${folder}/assets/a.svg>)`), await page.evaluate(() => window.copied.slice(-200)))
  assert.deepEqual(errors, [])
  console.log('看哪份给哪份、评论修改、笔记大纲、表格宽度：通过', data)
} catch (e) {
  await shot('failed').catch(() => {})
  console.error('现场：' + data, errors)
  throw e
} finally {
  await app.close().catch(() => {})
  server.closeAllConnections(); server.close()
}
