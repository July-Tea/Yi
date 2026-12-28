// 端到端：预览页的高亮与评论、笔记、研究 / 修改两个 Agent、从 PDF 截图补进稿子。模型是本机假服务，不联网。
import { launch as launchApp } from './launch.mjs'
import { createServer } from 'node:http'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import assert from 'node:assert/strict'

const data = mkdtempSync(join(tmpdir(), 'yi-study-'))
const folder = join(data, 'lib', 'doc1')
mkdirSync(folder, { recursive: true })
const blocks = ['# Study probe', 'Opening paragraph about nothing in particular.', '## Method', 'The growth rate follows a **logistic** rule with parameter $r$ fitted to each cohort.', 'Survey weights correct for uneven sampling across regions.', '## Results',
  '| Group | Men | |\n| --- | --- | --- |\n| | Mean | SD |\n| Young | 1.2 | 0.3 |\n| Old | 2.4 | 0.5 |\n<!-- table: header=2 merge=A1:A2,B1:C1 -->',
  ...Array.from({ length: 30 }, (_, i) => `Filler sentence number ${i} keeps the page long enough to scroll, with some more words to wrap the line.`), 'Older cohorts recover more slowly than younger ones.', 'Figure 1. Growth by cohort.']
writeFileSync(join(folder, 'in.md'), blocks.join('\n\n') + '\n')
copyFileSync(new URL('./fixtures/sample.pdf', import.meta.url), join(folder, '00_original.pdf'))
writeFileSync(join(folder, 'document.json'), JSON.stringify({ title: 'Study probe', stage: 'ready', updated: new Date().toISOString() }))

// ── 假模型：按顺序吐出事先排好的回应 ──
let script = []
const seen = []
const call = (name, args) => ({ tool_calls: [{ index: 0, id: 'c' + Math.random().toString(36).slice(2), type: 'function', function: { name, arguments: JSON.stringify(args) } }] })
const server = createServer(async (req, res) => {
  let body = ''
  for await (const b of req) body += b
  const input = JSON.parse(body)
  seen.push(input)
  const delta = script.shift() ?? { content: '好。' }
  if (delta.slow) {
    // 工具参数一小截一小截地来，看笔记是不是跟着长
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    const args = JSON.stringify({ text: delta.slow })
    const chunk = (d, finish_reason = null) => res.write('data: ' + JSON.stringify({ id: 't', model: 'mock', choices: [{ index: 0, delta: d, finish_reason }] }) + '\n\n')
    chunk({ tool_calls: [{ index: 0, id: 'slow', type: 'function', function: { name: 'write_notes', arguments: '' } }] })
    for (let i = 0; i < args.length; i += 6) { chunk({ tool_calls: [{ index: 0, function: { arguments: args.slice(i, i + 6) } }] }); await new Promise((r) => setTimeout(r, 70)) }
    chunk({}, 'tool_calls'); res.end('data: [DONE]\n\n'); return
  }
  const frame = (d, finish_reason = null) => 'data: ' + JSON.stringify({ id: 't', model: 'mock', choices: [{ index: 0, delta: d, finish_reason }] }) + '\n\n'
  res.writeHead(200, { 'content-type': 'text/event-stream' })
  res.end(frame(delta) + frame({}, delta.tool_calls ? 'tool_calls' : 'stop') + 'data: [DONE]\n\n')
})
await new Promise((r) => server.listen(0, '127.0.0.1', r))
const url = `http://127.0.0.1:${server.address().port}/v1`
const tools = (r) => (r.tools ?? []).map((t) => t.function.name)

let app, page
const errors = []
const wait = (n = 300) => page.waitForTimeout(n)
const launch = async () => {
  app = await launchApp(data, { LIBRARY_DIR: join(data, 'lib'), LLM_API_KEY: 'fake', LLM_MODEL: 'mock', LLM_BASE_URL: url, AGENT_API_KEY: 'fake', AGENT_MODEL: 'mock', AGENT_BASE_URL: url })
  page = await app.firstWindow()
  page.setDefaultTimeout(8000)
  page.on('pageerror', (e) => errors.push(e.message))
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()))
  await page.locator('[data-doc="doc1"] button').click()
  await page.waitForSelector('role=tab[name="预览"]')
  await page.click('role=tab[name="预览"]')
  await page.waitForSelector('.reading-column .reading h1')
  await wait(1200)
}
const shot = (name) => page.screenshot({ path: join(data, name + '.png') })
const marks = () => (existsSync(join(folder, 'annotations.json')) ? JSON.parse(readFileSync(join(folder, 'annotations.json'), 'utf8')) : [])
const painted = (name) => page.evaluate((name) => [...(CSS.highlights.get(name) ?? [])].map((r) => r.toString()), name)
const until = async (what, test) => { for (let i = 0; i < 160; i++) { if (await test()) return; await wait(50) } throw new Error('等不到：' + what) }
/** 用鼠标真的划一段字 */
const select = async (words) => {
  // 屏幕外的段落要先滚过去排出来，再量位置
  await page.evaluate((words) => { for (const p of document.querySelectorAll('.reading-column .reading > *')) if (p.textContent.includes(words)) return p.scrollIntoView({ block: 'center' }) }, words)
  await wait(150)
  const box = await page.evaluate((words) => {
    const w = document.createTreeWalker(document.querySelector('.reading-column .reading'), NodeFilter.SHOW_TEXT)
    for (let n = w.nextNode(); n; n = w.nextNode()) {
      const i = n.data.indexOf(words)
      if (i < 0) continue
      const r = document.createRange(); r.setStart(n, i); r.setEnd(n, i + words.length)
      const b = r.getBoundingClientRect()
      return { l: b.left, r: b.right, y: b.top + b.height / 2 }
    }
  }, words)
  assert(box, '正文里没有：' + words)
  await page.mouse.move(box.l + 1, box.y); await page.mouse.down(); await page.mouse.move((box.l + box.r) / 2, box.y); await page.mouse.move(box.r - 0.5, box.y, { steps: 4 }); await page.mouse.up()
  return box
}
const bar = () => page.getByRole('toolbar', { name: '批注' })
const card = () => page.locator('[data-thread]')
const panel = () => page.locator('aside[aria-label="右侧面板"]')
const panelTab = (name) => panel().getByRole('tab', { name }).click()

try {
  // 有译文、译文上有批注的一篇：看重新翻译前的提醒
  const doc3 = join(data, 'lib', 'doc3')
  mkdirSync(doc3, { recursive: true })
  writeFileSync(join(doc3, 'in.md'), '# Pair probe\n\nThe treated group grew faster.\n\nNothing else changed.\n')
  writeFileSync(join(doc3, 'document.json'), JSON.stringify({ title: 'Pair probe', stage: 'ready', updated: '1970-01-01T00:00:00Z' }))
  writeFileSync(join(doc3, 'annotations.json'), JSON.stringify([{ id: 'm3', side: 'translated', color: 'yellow', quote: '处理组增长更快', prefix: '', suffix: '。', pos: 0.4, by: 'me', at: '2026-01-01T00:00:00Z', comments: [{ id: 'c3', by: 'me', text: '幅度多大', at: '2026-01-01T00:00:00Z' }] }]))
  await launch()

  // ── 划字出工具条，点颜色就高亮 ──
  await select('Survey weights correct for uneven sampling')
  await bar().waitFor()
  await shot('toolbar')
  await bar().getByRole('button', { name: '绿色高亮' }).click()
  await bar().waitFor({ state: 'detached' })
  assert.deepEqual(await painted('yi-mark-green'), ['Survey weights correct for uneven sampling'])
  await until('高亮落盘', () => marks().length === 1)
  assert.equal(marks()[0].color, 'green')

  // ── 点高亮出浮层，换颜色；删掉能撤销 ──
  const hit = await page.evaluate(() => { const r = [...CSS.highlights.get('yi-mark-green')][0].getBoundingClientRect(); return { x: r.left + 20, y: r.top + r.height / 2 } })
  await page.mouse.click(hit.x, hit.y)
  await card().waitFor()
  await card().getByRole('button', { name: '粉色高亮' }).click()
  assert.equal((await painted('yi-mark-pink')).length, 1)
  await shot('no-color')
  await card().getByRole('button', { name: '取消高亮' }).click()
  await card().waitFor({ state: 'detached' })
  assert.equal((await painted('yi-mark-pink')).length, 0)
  await page.getByRole('button', { name: '撤销' }).click()
  await until('撤销删除', async () => (await painted('yi-mark-pink')).length === 1)

  // ── ⌘⇧H 高亮：跨过加粗和公式的一段 ──
  const pText = await page.evaluate(() => { const p = [...document.querySelectorAll('.reading p')].find((e) => e.textContent.includes('growth rate')); getSelection().selectAllChildren(p); return true })
  assert(pText); await wait(200)
  await page.keyboard.press('Meta+Shift+H')
  await until('跨公式的高亮', async () => (await painted('yi-mark-pink')).length === 2)

  // ── 评论，并请 AI 回复 ──
  await select('Older cohorts recover')
  await bar().getByRole('button', { name: '评论' }).click()
  script = [call('read', { path: 'doc.md' }), { content: '因为样本里年长组基线更低，见 [Survey weights correct](#quote)。' }]
  await card().getByRole('textbox').fill('为什么更慢？')
  await card().getByRole('button', { name: '发出并问 AI' }).click()
  // 写完落定的那一刻，同一条回复不能出现两遍
  await page.evaluate(() => {
    window.__twice = 0
    const look = () => { window.__twice = Math.max(window.__twice, [...document.querySelectorAll('[data-thread] p')].filter((p) => p.textContent.includes('因为样本里年长组')).length); window.__look = requestAnimationFrame(look) }
    look()
  })
  await card().getByText('因为样本里年长组基线更低').first().waitFor()
  await until('AI 回复落盘', () => marks().find((m) => m.quote === 'Older cohorts recover')?.comments.length === 2)
  await wait(400)
  assert.equal(await page.evaluate(() => (cancelAnimationFrame(window.__look), window.__twice)), 1, '同一条回复出现了两遍')
  const req = seen.at(-1)
  assert(!tools(req).some((t) => ['edit', 'write', 'bash', 'crop_image', 'add_mark', 'write_notes', 'capture_figure'].includes(t)), '评论回复只能看：' + tools(req))
  assert(JSON.stringify(req.messages).includes('为什么更慢？') && JSON.stringify(req.messages).includes('Older cohorts recover'))
  // ── 评论摊在正文右侧：和原句对齐，收起、放不下时变回图标 ──
  const side = () => page.locator('[data-side-card]')
  const besideButton = page.getByRole('button', { name: '在右侧显示评论' })
  const look = (words = 'Older cohorts recover') => page.evaluate((words) => {
    const r = [...CSS.highlights.get('yi-comment')].find((r) => r.toString() === words).getClientRects()[0]
    const text = document.querySelector('.reading-column > .reading').getBoundingClientRect()
    const cards = [...document.querySelectorAll('[data-side-card]')].map((e) => { const b = e.getBoundingClientRect(); return { top: b.top, bottom: b.bottom, left: b.left, right: b.right } }).sort((a, b) => a.top - b.top)
    const box = document.querySelector('[data-place="line"]')
    return { line: (r.top + r.bottom) / 2, text: { left: text.left, right: text.right }, cards, view: box.getBoundingClientRect().right, sideways: box.scrollWidth > box.clientWidth }
  }, words)
  const usual = await page.evaluate(() => [innerWidth, innerHeight])
  const resize = (w, h = 800) => app.evaluate(({ BrowserWindow }, [w, h]) => BrowserWindow.getAllWindows()[0].setContentSize(w, h), [w, h])
  await resize(1300)
  await side().waitFor(); await wait(300)
  let now = await look()
  assert(Math.abs(now.cards[0].top + 19 - now.line) < 6, '卡片和原句对齐：' + JSON.stringify(now))
  assert(now.cards[0].left >= now.text.right && now.cards[0].right <= now.view && !now.sideways, '卡片不压正文、不出界：' + JSON.stringify(now))
  assert.equal(await page.locator('[data-bubble]').count(), 0)
  await shot('beside-open')
  await page.keyboard.press('Escape'); await card().waitFor({ state: 'detached' })
  await side().getByText('1 条回复').waitFor()
  // 相邻两句都有评论：展开的对齐自己那句，另一张让开
  await select('Filler sentence number 29')
  await page.keyboard.press('Meta+Shift+M')
  await card().getByRole('textbox').fill('这句也记一下，写长一点，看它换行以后和下面那张会不会叠在一起。')
  await wait(400)
  assert(await card().evaluate((e) => e.getBoundingClientRect().bottom <= innerHeight), '写评论的卡片要露全')
  await shot('beside-draft')
  await page.keyboard.press('Enter')
  await until('两张卡片', async () => (await side().count()) === 2)
  await side().nth(1).click(); await wait(400)
  now = await look()
  assert(now.cards[1].top >= now.cards[0].bottom, '卡片叠在一起了：' + JSON.stringify(now))
  assert(Math.abs(now.cards[1].top + 19 - now.line) < 6, '展开的那张对齐原句：' + JSON.stringify(now))
  await card().getByRole('textbox').fill('没写完的回复')
  await side().first().click(); await side().nth(1).click()
  assert.equal(await card().getByRole('textbox').inputValue(), '没写完的回复')
  await card().getByRole('textbox').fill('')
  await page.keyboard.press('Escape'); await wait(300)
  await shot('beside')
  // 收起、再摊开：读到的那一行不动
  const before0 = (await look()).line
  await besideButton.click()
  await page.locator('[data-bubble]').first().waitFor(); await wait(500)
  assert.equal(await side().count(), 0)
  assert(Math.abs((await look()).line - before0) < 40, '收起时正文跳了：' + before0 + ' → ' + (await look()).line)
  await besideButton.click(); await side().first().waitFor(); await wait(400)
  assert(Math.abs((await look()).line - before0) < 40, '摊开时正文跳了')
  // 评论里的字不算正文
  await page.keyboard.press('Meta+f'); await page.keyboard.type('看它换行以后'); await wait(400)
  assert.equal(await page.evaluate(() => CSS.highlights.get('yi-find')?.size ?? 0) + await page.evaluate(() => CSS.highlights.get('yi-find-now')?.size ?? 0), 0, '查找不该找到评论里的字')
  await page.keyboard.press('Escape')
  await resize(900); await page.locator('[data-bubble]').first().waitFor()
  assert.equal(await side().count(), 0)
  // 点图标：浮窗从图标那里出来，再点一下收起
  const icon = page.locator('[data-bubble]').first()
  await wait(800) // 正文滑完
  await icon.click(); await card().waitFor(); await wait(300)
  const [ib, cb] = [await icon.boundingBox(), await card().boundingBox()]
  const gap = Math.min(Math.abs(cb.y - ib.y - ib.height), Math.abs(ib.y - cb.y - cb.height))
  assert(gap <= 10 && cb.x + cb.width >= ib.x && Math.abs(cb.x + cb.width - ib.x - ib.width) <= 10, '浮窗要贴着图标：' + JSON.stringify({ ib, cb }))
  assert.equal(await card().getByRole('button', { name: '解决' }).count(), 0)
  await shot('bubble-open')
  await icon.click(); await card().waitFor({ state: 'detached' })
  // 后面的步骤只留一条评论
  await icon.click()
  await card().getByRole('button', { name: '删除批注' }).click()
  await until('只剩一条', async () => (await page.locator('[data-bubble]').count()) === 1)
  await shot('thread')
  await page.locator('[data-bubble]').click(); await card().waitFor()
  await card().getByRole('link', { name: 'Survey weights correct' }).click()
  await until('点出处跳过去', () => page.evaluate(() => { const p = [...document.querySelectorAll('.reading p')].find((e) => e.textContent.startsWith('Survey')); const r = p.getBoundingClientRect(); return r.top > 60 && r.bottom < innerHeight }))
  await resize(...usual); await wait(500)

  // ── 研究：只读的 Agent，回答里的出处能点 ──
  await page.locator('button[aria-label="右侧面板"]').click()
  await panel().waitFor()
  await shot('ask-empty')
  script = [call('add_mark', { quote: 'uneven sampling across regions', comment: '抽样偏差的处理' }), { content: '用了 [logistic rule with parameter](#quote)。' }]
  await panel().locator('textarea').fill('它的方法是什么？')
  await panel().getByRole('button', { name: '发送' }).click()
  await panel().getByRole('link', { name: 'logistic rule with parameter' }).waitFor()
  const ask = seen.at(-1)
  assert(!tools(ask).some((t) => ['edit', 'write', 'bash', 'crop_image', 'capture_figure', 'remember'].includes(t)), '研究不能改稿子：' + tools(ask))
  for (const t of ['read', 'read_marks', 'add_mark', 'read_notes', 'write_notes', 'view_page']) assert(tools(ask).includes(t), t)
  await until('AI 的批注画在正文上', async () => (await painted('yi-mark-yellow')).includes('uneven sampling across regions'))
  await panel().getByRole('link', { name: 'logistic rule with parameter' }).click()
  await until('出处标出来', async () => (await painted('yi-mark-now'))[0]?.startsWith('logistic'))
  await shot('ask')

  // ── 笔记：和论文并排的一页。自己写、AI 接着写、撤销、历史 ──
  const notePage = () => page.locator('[data-note-page]')
  const noteText = () => page.evaluate(() => document.querySelector('[data-note-page] .cm-content')?.innerText ?? '')
  const noteFile = () => (existsSync(join(folder, 'yi-notes.md')) ? readFileSync(join(folder, 'yi-notes.md'), 'utf8') : '')
  const boxes = () => page.evaluate(() => { const b = (s) => { const r = document.querySelector(s)?.getBoundingClientRect(); return r && { left: Math.round(r.left), right: Math.round(r.right), width: Math.round(r.width) } }; return { doc: b('[data-doc-body]'), note: b('[data-dock-box]'), full: document.querySelector('[data-dock-box]').hasAttribute('data-full') } })
  await resize(1500, 860); await wait(400)
  await panel().getByRole('button', { name: '复制回答' }).waitFor()
  assert.equal(await panel().getByRole('button', { name: '记进笔记' }).count(), 0)
  await page.keyboard.press('Meta+Shift+KeyN')
  await notePage().locator('.cm-content').waitFor(); await wait(500)
  // 把笔记页签拖到左半边：和研究并排
  await panel().getByRole('tab', { name: '研究' }).click(); await panel().getByRole('tab', { name: '笔记' }).dragTo(panel(), { targetPosition: { x: 30, y: 140 } })
  await panel().locator('[data-tab-body="ask"] textarea').waitFor(); await wait(500)
  assert.equal(await panel().getByRole('separator', { name: '调整分屏' }).count(), 1, '分成两栏')
  let at = await boxes()
  assert(!at.full && at.doc.right <= at.note.left + 1 && at.note.width >= 320 && at.doc.width >= 300, '论文和笔记并排：' + JSON.stringify(at))
  await notePage().locator('.cm-content').click()
  await page.keyboard.press('Meta+ArrowDown'); await page.keyboard.type('用了 [logistic rule with parameter](#quote)。\n\n## 想法\n\n我自己的**想法**')
  await until('笔记自动保存', () => noteFile().includes('我自己的**想法**'))
  assert(await page.locator('.yi-note-h2').count() === 1, '标题照样式显示')
  await shot('note-writing')
  // AI 边写边出现
  script = [{ slow: '## 方法\n\n论文用的是 logistic 模型，见 [Survey weights correct](#quote)。' + '说明文字。'.repeat(12) }, { content: '已补上方法。' }]
  await notePage().getByRole('textbox', { name: '让 AI 改笔记' }).fill('补上方法')
  await page.keyboard.press('Enter')
  await page.locator('[data-note-draft]').getByText('logistic 模型').waitFor()
  assert(!noteFile().includes('## 方法'), '没写完的不落盘')
  await shot('note-draft')
  await until('AI 写的落盘', () => /我自己的[\s\S]*## 方法/.test(noteFile()))
  await page.locator('[data-note-draft]').waitFor({ state: 'detached' })
  await panel().getByRole('button', { name: '写进笔记「方法」' }).waitFor()
  await until('新写的部分标出来', async () => (await page.locator('.cm-content .yi-note-fresh').count()) > 0)
  assert((seen.at(-2).messages.at(-1).content.text ?? JSON.stringify(seen.at(-2).messages.at(-1))).includes('补上方法'))
  await wait(300); await shot('notes')
  await notePage().getByRole('button', { name: '撤销' }).click()
  await until('撤销落盘', () => !noteFile().includes('## 方法') && noteFile().includes('我自己的'))
  // 选中一段让 AI 改：只换这一段
  await page.evaluate(() => { const p = [...document.querySelectorAll('[data-note-page] .cm-line')].find((e) => e.textContent.includes('我自己的')); getSelection().selectAllChildren(p); document.querySelector('[data-note-page] .cm-content').focus() })
  await page.getByRole('toolbar', { name: '改这一段' }).waitFor()
  await shot('note-pick')
  assert.equal(await panel().locator('[data-quoted]').count(), 0, '笔记里选中的字不算引用论文')
  script = [call('write_notes', { find: '我自己的**想法**', text: '改写后的想法' }), { content: '改好了。' }]
  await page.getByRole('toolbar', { name: '改这一段' }).getByRole('button', { name: '改写' }).click()
  await until('换掉了那一段', () => noteFile().includes('改写后的想法') && !noteFile().includes('我自己的**想法**') && noteFile().includes('用了'))
  assert(JSON.stringify(seen.at(-2).messages).includes('我自己的**想法**'), '选中的原文要交给 AI')
  await notePage().getByRole('button', { name: '留下' }).click()
  // 眼前的笔记和光标一起给 AI；它能插在中间，不只是末尾
  const line1 = await notePage().locator('.cm-line', { hasText: '用了' }).boundingBox()
  await page.mouse.click(line1.x + line1.width - 6, line1.y + line1.height / 2)
  await wait(200)
  script = [call('write_notes', { after: '用了', text: '插在中间的一段' }), { content: '写好了。' }]
  await notePage().getByRole('textbox', { name: '让 AI 改笔记' }).fill('在这里补一段'); await page.keyboard.press('Enter')
  await until('插进中间', () => /用了[\s\S]*插在中间的一段[\s\S]*## 想法/.test(noteFile()))
  const told = seen.at(-1).messages.map((m) => typeof m.content === 'string' ? m.content : m.content?.map((c) => c.text ?? '').join('')).join('\n')
  assert(/眼前的笔记[\s\S]*用了[^\n]*⟦光标⟧[\s\S]*改写后的想法/.test(told), '笔记全文和光标要交给 AI：' + told.slice(told.lastIndexOf('眼前的笔记')))
  await notePage().getByRole('button', { name: '撤销' }).click()
  await until('撤销中间那段', () => !noteFile().includes('插在中间的一段'))
  // 只是问一句：不动笔记，回答就在笔记页里
  script = [{ content: '你写了两部分。' }]
  await notePage().getByRole('textbox', { name: '让 AI 改笔记' }).fill('我写了什么'); await page.keyboard.press('Enter')
  await notePage().getByRole('status').getByText('你写了两部分').waitFor(); await shot('note-answer')
  await notePage().getByRole('button', { name: '收起回答' }).click()
  // 历史：在笔记页里就地看，标出改动，再恢复；恢复错了能撤销
  await page.getByRole('button', { name: '历史版本', exact: true }).click()
  const past = page.getByRole('region', { name: '历史版本' })
  const versions = past.locator('[data-version]')
  await versions.nth(1).waitFor()
  assert((await versions.count()) >= 3, '每次 AI 动笔前后都留了一版')
  assert.equal(await past.getByRole('button', { name: '恢复这一版' }).count(), 0, '现在这一版不用恢复')
  await page.keyboard.press('ArrowDown'); await wait(200)
  assert.equal(await versions.nth(1).getAttribute('aria-current'), 'true', '方向键换版本')
  assert((await past.locator('[data-diff]').count()) > 0, '标出这一版改了哪里')
  await shot('note-version')
  await past.getByRole('button', { name: '标出改动' }).click(); assert.equal(await past.locator('[data-diff]').count(), 0)
  await past.getByRole('button', { name: '标出改动' }).click()
  await versions.nth(2).click() // 现在（撤销后）、AI 写的、AI 动笔之前
  await past.getByRole('button', { name: '恢复这一版' }).click()
  await past.waitFor({ state: 'detached' })
  await until('恢复落盘', () => noteFile().includes('我自己的**想法**'))
  // ⌘Z 只撤笔记，不动稿子
  const manuscript = readFileSync(join(folder, 'in.md'), 'utf8')
  await notePage().locator('.cm-content').click(); await page.keyboard.type('X'); await page.keyboard.press('Meta+z'); await wait(700)
  assert.equal(readFileSync(join(folder, 'in.md'), 'utf8'), manuscript)
  assert(!(await page.evaluate(() => window.yi.library.list())).docs?.find?.((d) => d.id === 'doc1')?.files.includes('yi-notes.md'), '笔记不算稿子')
  // 铺满、并排、关掉
  await page.getByRole('button', { name: '铺满', exact: true }).click(); await wait(500)
  at = await boxes(); assert(at.full && at.note.width > 700, '铺满：' + JSON.stringify(at)); await shot('note-full')
  await page.getByRole('button', { name: '和论文并排', exact: true }).click(); await wait(500)
  at = await boxes(); assert(!at.full && at.doc.right <= at.note.left + 1, '回到并排：' + JSON.stringify(at))
  // 拖回另一栏就并起来
  await panel().getByRole('tab', { name: '笔记' }).dragTo(panel(), { targetPosition: { x: (await panel().boundingBox()).width - 30, y: 140 } })
  await panel().getByRole('separator', { name: '调整分屏' }).waitFor({ state: 'detached' }); await wait(300)
  await page.keyboard.press('Meta+Shift+N'); await wait(600)
  assert.equal(await notePage().count(), 0, '眼前是笔记时 ⌘⇧N 收起右侧栏')

  // ── 划字直接记笔记，笔记里的「原文」点回去 ──
  await select('Older cohorts recover more')
  await bar().getByRole('button', { name: '记笔记' }).click()
  await page.getByRole('dialog', { name: '记笔记' }).getByRole('textbox').press('Enter') // 空着就只存原文
  await until('引文放进笔记', () => noteFile().includes('> Older cohorts recover more'))
  await page.getByRole('button', { name: '打开', exact: true }).click()
  await notePage().locator('.yi-note-quote').waitFor(); await wait(500)
  await page.evaluate(() => { document.querySelector('[data-place]').scrollTop = 0 })
  await notePage().locator('.yi-cite, .yi-cite-from').click()
  await card().waitFor()
  await page.keyboard.press('Escape')
  // 窗口窄：笔记和论文照样并排，不盖住论文
  await resize(1000, 800); await wait(400)
  at = await boxes(); assert(!at.full && at.doc.right <= at.note.left + 1 && at.doc.width >= 219, '窄窗口也并排：' + JSON.stringify(at)); await shot('note-narrow')
  await resize(...usual); await wait(500)
  if (await notePage().count()) await page.locator('button[aria-label="右侧面板"]').click()
  await wait(600)
  if (!(await panel().count()) || !(await panel().isVisible())) await page.locator('button[aria-label="右侧面板"]').click()
  await wait(500)

  // ── 批注页 ──
  await panelTab('批注')
  await until('列出全部', async () => (await panel().getByRole('list', { name: '批注' }).locator('> li').count()) === marks().length)
  await shot('marks')
  // 在列表里点一条：正文跳到原句、标一下，不再另外展开评论
  await page.evaluate(() => { document.querySelector('[data-place="line"]').scrollTop = 0 }); await wait(200)
  await panel().getByRole('list', { name: '批注' }).locator('> li', { hasText: 'Older cohorts recover' }).getByRole('button').first().click()
  await until('标出原句', async () => (await painted('yi-mark-now')).includes('Older cohorts recover'))
  await wait(400)
  assert.deepEqual(await painted('yi-mark-now'), ['Older cohorts recover'])
  assert(await page.evaluate(() => { const r = [...CSS.highlights.get('yi-mark-now')][0].getBoundingClientRect(); return r.top > 60 && r.bottom < innerHeight }), '原句要在眼前')
  assert.equal(await card().count(), 0, '正文那边不展开')

  // ── 修改：从 PDF 截图补进稿子；没用上的截图不留 ──
  await wait(800); await app.close(); await launch() // 一个窗口别开太久
  await panelTab('修改')
  await panel().getByText('告诉我怎么改这篇稿子').waitFor()
  assert.equal(await panel().getByText('它的方法是什么？').count(), 0, '两份对话分开')
  script = [
    { content: '{"mode":"plain"}' }
  ]
  const rect = { page: 1, x: 0.05, y: 0.05, width: 0.9, height: 0.4 }
  let step = 0
  const shots = []
  // 路由会先问一次用不用工作流；真正干活的请求带着工具
  const serve = (input) => {
    if (!tools(input).includes('capture_figure')) return { content: '{"workflow":"plain"}' }
    step++
    if (step === 1) return call('capture_figure', { ...rect, width: 0.5 })
    if (step === 2) return call('capture_figure', rect)
    if (step === 3) return call('edit', { path: 'doc.md', edits: [{ oldText: 'Figure 1. Growth by cohort.', newText: '![](assets/pdf-p1-2.png)\n\nFigure 1. Growth by cohort.' }] })
    return { content: '图补上了。' }
  }
  script = { shift: () => serve(seen.at(-1)) }
  await panel().locator('textarea').fill('把图 1 补进来')
  await panel().getByRole('button', { name: '发送' }).click()
  await panel().getByRole('button', { name: '采纳' }).waitFor({ timeout: 20000 })
  shots.push(...readdirSync(join(folder, 'assets')))
  assert.deepEqual(shots, ['pdf-p1-2.png'], '试截的那张删掉，用上的留着')
  await panel().getByText('从论文截了 1 张图').waitFor()
  await shot('capture')
  await panel().getByRole('button', { name: '采纳' }).click()
  await until('图进了稿子', () => readFileSync(join(folder, 'in.md'), 'utf8').includes('![](assets/pdf-p1-2.png)'))
  await page.locator('.reading-column img').waitFor()
  assert(await page.locator('.reading-column img').evaluate((i) => i.decode().then(() => i.naturalWidth > 100)))
  // 放弃：截图一并清掉
  step = 0
  const first = serve
  script = { shift: () => { const d = first(seen.at(-1)); return step === 3 ? call('edit', { path: 'doc.md', edits: [{ oldText: '## Results', newText: '## Results\n\n![](assets/pdf-p1-3.png)' }] }) : d } }
  await panel().locator('textarea').fill('再补一张')
  await panel().getByRole('button', { name: '发送' }).click()
  await panel().getByRole('button', { name: '放弃' }).waitFor({ timeout: 20000 })
  await panel().getByRole('button', { name: '放弃' }).click()
  await until('放弃后不留截图', () => readdirSync(join(folder, 'assets')).join() === 'pdf-p1-2.png')

  // ── 表格右键：对照 PDF 重做，连同这张表一起交给「修改」 ──
  await wait(300)
  script = { shift: () => ({ content: '看过了，和原页一致。' }) }
  const redoCell = page.locator('.reading-column .yi-table td', { hasText: 'Young' })
  await redoCell.scrollIntoViewIfNeeded(); await wait(200)
  await redoCell.click({ button: 'right' })
  await page.getByRole('menuitem', { name: '对照 PDF 重做' }).click()
  await panel().getByText('看过了，和原页一致。').waitFor({ timeout: 20000 })
  assert(tools(seen.at(-1)).includes('edit') && JSON.stringify(seen.at(-1).messages).includes('header=2 merge=A1:A2,B1:C1'), '带上表格和它的版式')

  // ── 稿子改动后批注跟着走；整句删掉的留在列表里并说明 ──
  await wait(800) // 对话记录停下 0.4 秒后落盘
  script = []
  const before = marks().length
  await app.close()
  const text = readFileSync(join(folder, 'in.md'), 'utf8')
  writeFileSync(join(folder, 'in.md'), text.replace('Opening paragraph', 'A much longer and rewritten opening paragraph').replace('Survey weights correct for uneven sampling across regions.', 'Gone.'))
  await launch()
  await until('重启后还在', async () => (await painted('yi-comment')).includes('Older cohorts recover'))
  assert.equal(marks().length, before)
  await panelTab('批注')
  await panel().getByText('稿子改过，找不到原处').first().waitFor()
  assert.equal(await panel().getByRole('list', { name: '批注' }).locator('> li').count(), before)

  // ── 误认成表格的图：不经过模型，一次换回原页截图；放弃时截图不留 ──
  const doc2 = join(data, 'lib', 'doc2')
  mkdirSync(doc2, { recursive: true })
  const words = 'The sample covers every branch that reported monthly headcount during the whole study period without gaps.'
  const caption = 'Figure 1: Headcount by month for all reporting branches in the sample.'
  const bars = [60, 90, 120, 150].map((h, i) => `<rect x="${90 + i * 90}" y="${200 - h}" width="40" height="${h}" fill="#47a"/><text x="${92 + i * 90}" y="220">${2021 + i}</text>`).join('')
  const ticks = [0.8, 0.9, 1.0, 1.1].map((v, i) => `<text x="40" y="${200 - i * 50}">${v.toFixed(1)}</text>`).join('')
  const pdf = await app.evaluate(async ({ BrowserWindow }, html) => {
    const w = new BrowserWindow({ show: false }); await w.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html))
    const b = await w.webContents.printToPDF({}); w.destroy(); return b.toString('base64')
  }, `<body style="font:14px Georgia"><p>${words}</p><svg width="480" height="250" font-size="11">${bars}${ticks}<text x="220" y="240">Date</text></svg><p>${caption}</p>`)
  writeFileSync(join(doc2, '00_original.pdf'), Buffer.from(pdf, 'base64'))
  const fake = '| 1.1 | | | | |\n|---|---|---|---|---|\n| 1.0 | | | | |\n| 0.9 | | | | |\n| 0.8 | | | | |\n| | 2021 | 2022 | 2023 | 2024 |\n| | | Date | | |'
  // 列不多但放不下的表：整张缩小，不横滚
  const broad = ['|' + ' Heterogenous |'.repeat(6), '|' + '---|'.repeat(6), '|' + ' Administered |'.repeat(6)].join('\n')
  const draft = [`# Second`, words, fake, caption, 'Table 1: Wide labels', broad].join('\n\n') + '\n'
  writeFileSync(join(doc2, 'in.md'), draft)
  writeFileSync(join(doc2, 'document.json'), JSON.stringify({ title: 'Second probe', stage: 'ready', updated: new Date(0).toISOString() }))
  await page.evaluate(() => localStorage.setItem('yi.dock.width', '352')) // 下面要量宽表：正文得有这么宽
  await app.close(); await launch()
  await page.locator('[data-doc="doc2"] button').click()
  await page.getByRole('tab', { name: '预览' }).click()
  if (!(await panel().count())) await page.locator('button[aria-label="右侧面板"]').click()
  await panelTab('修改')
  await panel().getByText('有 1 处图被误认成了表格').waitFor()
  await page.locator('.reading-column .yi-table').last().scrollIntoViewIfNeeded()
  await until('放不下的表缩到放得下', () => page.locator('.reading-column .yi-table').last().evaluate((e) => Number(e.firstElementChild.style.zoom) < 1 && Number(e.firstElementChild.style.zoom) >= 0.7 && e.scrollWidth <= e.clientWidth + 1))
  const asked = seen.length
  const chartFiles = () => readdirSync(join(doc2, 'assets'))
  await panel().getByRole('button', { name: '换回原图' }).click()
  await panel().getByText('从原页截回 1 张图').waitFor({ timeout: 20000 })
  assert.equal(chartFiles().length, 1)
  assert.equal(readFileSync(join(doc2, 'in.md'), 'utf8'), draft, '采纳前不动稿子')
  await panel().getByRole('button', { name: '放弃' }).click()
  await until('放弃后不留截图', () => chartFiles().length === 0)
  await panel().getByRole('button', { name: '换回原图' }).click()
  await panel().getByRole('button', { name: '采纳' }).click({ timeout: 20000 })
  await until('假表格换成了图', () => { const t = readFileSync(join(doc2, 'in.md'), 'utf8'); return /!\[\]\(assets\/pdf-p1-1\.png\)/.test(t) && !t.includes('| 2021') && t.includes(caption) })
  assert.equal(await panel().getByRole('button', { name: '换回原图' }).count(), 0)
  assert.equal(seen.length, asked, '不调用模型')
  await page.locator('[data-doc="doc1"] button').click()
  await page.getByRole('tab', { name: '预览' }).click()

  // ── 划过的原话要被改掉、有批注的译文要被换掉：先问一声 ──
  const alert = page.getByRole('alertdialog')
  await page.locator('.reading-column .reading h1', { hasText: 'Study probe' }).waitFor(); await wait(500)
  await select('opening paragraph about nothing'); await bar().getByRole('button', { name: '黄色高亮' }).click()
  await panelTab('修改')
  let edited = false
  script = { shift: () => { // 先有一条判断意图的请求，不带工具
    if (!tools(seen.at(-1)).includes('edit') || edited) return { content: edited ? '改好了。' : 'plain' }
    edited = true
    return call('edit', { path: 'doc.md', edits: [{ oldText: 'opening paragraph about nothing', newText: 'first paragraph on nothing' }] })
  } }
  await panel().locator('textarea').fill('改开头'); await panel().getByRole('button', { name: '发送' }).click()
  await panel().getByRole('button', { name: '采纳' }).click({ timeout: 20000 })
  await alert.getByText('opening paragraph about nothing').waitFor(); await wait(250); await shot('cover-edit')
  await alert.getByRole('button', { name: '取消' }).click(); await alert.waitFor({ state: 'detached' })
  assert(readFileSync(join(folder, 'in.md'), 'utf8').includes('opening paragraph about nothing'), '取消就不改')
  await panel().getByRole('button', { name: '采纳' }).click(); await alert.getByRole('button', { name: '采纳' }).click()
  await until('确认后才写进稿子', () => readFileSync(join(folder, 'in.md'), 'utf8').includes('first paragraph on nothing'))
  await page.evaluate(async () => { await window.yi.translate.saveRow('doc3', 'in.md', 1, '处理组增长更快。'); await window.yi.translate.saveRow('doc3', 'in.md', 2, '其他没有变化。') })
  await page.locator('[data-doc="doc3"] button').click(); await page.getByRole('tab', { name: '翻译' }).click()
  const row = page.locator('[data-unit="1"]')
  await row.hover(); await row.getByRole('button', { name: '重新翻译此段' }).click()
  await alert.getByText('处理组增长更快').waitFor(); await alert.getByText('1 处高亮、1 处评论').waitFor(); await wait(250); await shot('cover-translate')
  await alert.getByRole('button', { name: '取消' }).click(); await alert.waitFor({ state: 'detached' })
  await page.locator('[data-doc="doc1"] button').click(); await page.getByRole('tab', { name: '预览' }).click()

  // ── 表格 ──
  await page.locator('.yi-table').scrollIntoViewIfNeeded()
  assert.equal(await page.locator('.yi-table th[colspan="2"]').count(), 1)
  assert.equal(await page.locator('.yi-table th[rowspan="2"]').count(), 1)
  await shot('table')
  await page.evaluate(() => document.documentElement.classList.add('dark')); await wait(200)
  await shot('dark')

  // ── 隐私：日志里没有批注、笔记、提问的内容 ──
  const log = readFileSync(join(data, 'logs', 'main.log'), 'utf8')
  for (const secret of ['Older cohorts', '为什么更慢', '我自己的想法', '它的方法是什么', '抽样偏差']) assert(!log.includes(secret), '日志泄露：' + secret)
  assert.deepEqual(errors, [])
  console.log('批注、笔记与两个 Agent 端到端通过', data)
} catch (e) {
  console.error(e)
  await shot('failed').catch(() => {})
  console.error('现场', data, errors)
  process.exitCode = 1
} finally {
  await app?.close().catch(() => {})
  server.close()
  process.exit(process.exitCode ?? 0)
}
