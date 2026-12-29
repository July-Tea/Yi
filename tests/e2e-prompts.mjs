// 端到端：提示词。设置里写、改、排、删；打「/」搜、发、填空；气泡展开时不挪；存下说过的话；↑ 找回；笔记页、划词问 AI 也能用。
import { launch } from './launch.mjs'
import { createServer } from 'node:http'
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import assert from 'node:assert/strict'

const data = mkdtempSync(join(tmpdir(), 'yi-prompts-'))
const shots = process.env.SHOTS ?? data
const folder = join(data, 'lib', 'doc1')
mkdirSync(folder, { recursive: true })
const filler = (n) => Array.from({ length: 9 }, (_, i) => `Filler paragraph ${n}-${i} talks about cohort ${n * 10 + i} in plain words so the page is long enough.`)
const ONE = ['Additive attention uses a feed-forward network.', 'Dot-product attention is much faster and more space-efficient in practice.', 'It relies on optimized matrix code.']
const TWO = ['We suspect that for large values of $d_k$ the dot products grow large in magnitude.', 'To counteract this effect we scale them.']
const plain = (s) => s.replace(/\$|_/g, '')
const pages = [[...filler(1)], [ONE.join(' '), ...filler(2)], [TWO.join(' '), ...filler(3)]]
writeFileSync(join(folder, 'in.md'), ['# Attention probe', '## 1 Introduction', ...pages[0], '### 3.2 Scaled attention', ...pages[1], '## 4 Why scale', ...pages[2]].join('\n\n') + '\n')
const pdf = () => {
  const objects = ['<< /Type /Catalog /Pages 2 0 R >>', '', '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>']
  const kids = []
  for (const p of pages) {
    const lines = p.flatMap((s) => plain(s).match(/.{1,80}(?:\s|$)/g))
    const body = 'BT /F1 11 Tf 50 740 Td 16 TL ' + lines.map((l) => `(${l.replace(/[\\()]/g, '\\$&')}) Tj T*`).join(' ') + ' ET'
    objects.push(`<< /Length ${body.length} >>\nstream\n${body}\nendstream`)
    objects.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents ${objects.length} 0 R >>`)
    kids.push(`${objects.length} 0 R`)
  }
  objects[1] = `<< /Type /Pages /Count ${kids.length} /Kids [${kids.join(' ')}] >>`
  let out = '%PDF-1.4\n'
  const at = objects.map((o, i) => { const n = out.length; out += `${i + 1} 0 obj\n${o}\nendobj\n`; return n })
  const xref = out.length
  return out + `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${at.map((n) => String(n).padStart(10, '0') + ' 00000 n \n').join('')}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`
}
writeFileSync(join(folder, '00_original.pdf'), pdf(), 'latin1')
writeFileSync(join(folder, 'document.json'), JSON.stringify({ title: 'Attention probe', stage: 'ready', updated: new Date().toISOString() }))
writeFileSync(join(folder, 'yi-notes.md'), '# 笔记\n\n开头。\n')

let script = []
const seen = []
const call = (name, args) => ({ tool_calls: [{ index: 0, id: 'c' + Math.random().toString(36).slice(2), type: 'function', function: { name, arguments: JSON.stringify(args) } }] })
const server = createServer(async (req, res) => {
  let asked = ''
  for await (const b of req) asked += b
  seen.push(JSON.parse(asked))
  const next = script.shift() ?? { content: '好。' }
  const send = (delta, finish_reason = null) => res.write('data: ' + JSON.stringify({ id: 't', model: 'mock', choices: [{ index: 0, delta, finish_reason }] }) + '\n\n')
  res.writeHead(200, { 'content-type': 'text/event-stream' })
  if (next.slow && next.content) for (const part of next.content.match(/[\s\S]{1,6}/g)) { send({ content: part }); await new Promise((r) => setTimeout(r, next.slow)); if (res.destroyed) return }
  if (!next.slow || next.tool_calls) send(next.tool_calls ? { tool_calls: next.tool_calls } : next)
  send({}, next.tool_calls ? 'tool_calls' : 'stop'); res.end('data: [DONE]\n\n')
})
await new Promise((r) => server.listen(0, '127.0.0.1', r))
const url = `http://127.0.0.1:${server.address().port}/v1`
const app = await launch(data, { LIBRARY_DIR: join(data, 'lib'), LLM_API_KEY: 'fake', LLM_MODEL: 'mock', LLM_BASE_URL: url, AGENT_API_KEY: 'fake', AGENT_MODEL: 'mock', AGENT_BASE_URL: url })
const page = await app.firstWindow()
page.setDefaultTimeout(6000)
const errors = []
page.on('pageerror', (e) => errors.push(e.message))
const wait = (n) => page.waitForTimeout(n)
const notes = () => readFileSync(join(folder, 'yi-notes.md'), 'utf8')
const draft = () => readFileSync(join(folder, 'in.md'), 'utf8')
const until = async (what, test) => { for (let i = 0; i < 100; i++) { if (await test()) return; await wait(50) } throw new Error('等不到：' + what + '\n' + notes()) }
const shot = (name) => page.screenshot({ path: join(shots, `prompts-${name}.png`) })
const panel = page.locator('aside[aria-label="右侧面板"]')
const card = page.getByRole('dialog', { name: '原文出处' })
const say = async (text) => { await panel.locator('textarea').fill(text); await page.keyboard.press('Enter') }
const idle = () => panel.getByRole('button', { name: '发送' }).waitFor()
const now = () => page.evaluate(() => [...(CSS.highlights.get('yi-mark-now') ?? [])].map(String).join(''))
const stored = () => JSON.parse(readFileSync(join(data, 'prompts.json'), 'utf8'))
const P = (id, name, text) => ({ id, name, text })
const START = [P('1', '这篇讲了什么', '用三句话说清楚。'), P('2', '比较两种方法', '把 {{方法一}} 和 {{方法二}} 放在一起比，说清做法、代价、各自适合什么情况。'), P('3', '挑毛病', '站在审稿人的角度，找出最弱的地方。'), P('4', '统一译名', '全文的 {{英文词}} 统一译成 {{中文词}}。')]
const box = panel.locator('[data-ask-box] textarea')
const menu = page.getByRole('listbox', { name: '命令' })
const names = () => menu.getByRole('option').locator('> span:first-child').allInnerTexts()
const heard = () => seen.at(-1).messages.at(-1).content
const held = (el) => el.evaluate((e) => e.value.slice(e.selectionStart, e.selectionEnd))
/** 垫在下面画字的一层和输入框排得一样 */
const aligned = (root) => root.locator('[data-fill]').evaluateAll((all) => all.length > 0 && all.every((b) => { const t = b.nextElementSibling, [x, y] = [getComputedStyle(b), getComputedStyle(t)]; return ['font', 'letterSpacing', 'padding', 'lineHeight', 'textIndent', 'wordSpacing', 'textAutospace'].every((k) => x[k] === y[k]) && b.clientWidth === t.clientWidth && Math.abs(b.scrollHeight - t.scrollHeight) < 2 }))
const openPanel = async () => {
  await page.locator('[data-doc="doc1"] button').click()
  await page.getByRole('tab', { name: '预览' }).click()
  await page.waitForSelector('.reading-column .reading h1')
  if (!(await panel.waitFor({ timeout: 1500 }).then(() => true, () => false))) await page.locator('button[aria-label="右侧面板"]').click()
  await panel.getByRole('tab', { name: '研究' }).click()
}
// 三份，都不长：PART=1 设置，2 对话栏，3 修改、笔记页、划词
const runs = (n) => !process.env.PART || process.env.PART === n

try {
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1500, 860))
  await openPanel()

  if (runs('1')) {
    // ── 一条都没有：打「/」能去新建、去管理；管理直接到研究那一页 ──
    await box.click(); await page.keyboard.type('/')
    await panel.getByRole('button', { name: '管理' }).waitFor(); assert.equal(await menu.getByRole('option').count(), 0); await shot('none')
    await panel.getByRole('button', { name: '管理' }).click()
    const room = page.locator('[data-prompts]'), pen = page.locator('[data-prompt-editor]'); await room.waitFor(); assert.equal(await box.inputValue(), '')
    const name = pen.getByLabel('名字'), body = pen.getByLabel('内容'), rows = room.locator('button[draggable]')
    const fresh = () => room.getByRole('button', { name: '新增提示词' }).click(), back = () => pen.getByRole('button', { name: '返回' }).click()
    assert.equal(await rows.count(), 0); await wait(250); await shot('empty')
    await fresh(); await until('光标在名字', () => name.evaluate((e) => e === document.activeElement))
    await name.fill('比较'); await body.fill('把 {{方法一}} 和 {{方法二}} 放在一起比，说清做法、代价，各自适合什么情况，写长一点看看折行之后两层字是不是还对得上。\n\n第二段也写一点。')
    assert.equal(await pen.locator('[data-fill] .yi-blank').count(), 2); assert(await aligned(pen), '两层字对得齐')
    await until('存下来', () => stored()[0]?.name === '比较' && stored()[0].text.startsWith('把')); await shot('one'); await back()
    // ── 新增、空的不留、排序、再存一份、删掉撤销、搜 ──
    await fresh(); await page.keyboard.type('挑毛病'); await page.keyboard.press('Tab')
    await body.fill('找出最弱的地方'); await page.keyboard.press('Escape'); await pen.waitFor({ state: 'detached' }); assert.equal(await rows.count(), 2, 'Esc 先回到列表')
    await fresh(); await back(); await until('什么都没写的不留', async () => (await rows.count()) === 2)
    await rows.nth(1).focus(); await page.keyboard.press('Alt+ArrowUp'); await until('键盘排序', () => stored().map((p) => p.name).join() === '挑毛病,比较')
    await rows.nth(1).dragTo(rows.first()); await until('拖动排序', () => stored().map((p) => p.name).join() === '比较,挑毛病')
    await rows.nth(1).click(); await pen.getByRole('button', { name: '再存一份' }).click(); await until('多一份', () => stored().map((p) => p.name).join() === '比较,挑毛病,挑毛病 2'); await shot('list')
    await rows.nth(1).click(); await pen.getByRole('button', { name: '删除' }).click(); await room.getByText('已删除“挑毛病”').waitFor(); await until('删了', () => stored().length === 2); await shot('gone')
    await room.getByRole('button', { name: '撤销' }).click(); await until('撤回原处', () => stored().map((p) => p.name).join() === '比较,挑毛病,挑毛病 2')
    assert.equal(await room.getByLabel('搜索提示词').count(), 0, '没几条不给搜索')
    for (let i = 0; i < 5; i++) { await fresh(); await name.fill('第' + i); await back() }
    await room.getByLabel('搜索提示词').fill('最弱'); assert.equal(await rows.count(), 2); await room.getByLabel('搜索提示词').fill('')
    assert.equal(await page.getByRole('button', { name: '保存', exact: true }).count(), 0, '改了就存，没有保存按钮')
    await page.emulateMedia({ colorScheme: 'dark' }); await wait(500); await shot('dark'); await page.emulateMedia({ colorScheme: 'light' })
    await page.getByRole('radio', { name: '转录' }).click(); await page.getByRole('textbox', { name: '新增偏好' }).waitFor(); assert.equal(await room.count(), 0)
    await page.keyboard.press('Escape'); await page.getByRole('dialog', { name: '设置' }).waitFor({ state: 'detached' })
    const log = readFileSync(join(data, 'logs', 'main.log'), 'utf8'); assert(log.includes('prompts:save') && !/挑毛病|方法一/.test(log), '内容不进日志')
  } else {
    writeFileSync(join(data, 'prompts.json'), JSON.stringify(START)); await page.reload(); await openPanel()
  }

  if (runs('2')) {
    // ── 搜、发：气泡里只有名字，点开时那一行不动 ──
    await box.click(); await page.keyboard.type('/'); await menu.waitFor(); await wait(200)
    assert.deepEqual(await names(), ['这篇讲了什么', '比较两种方法', '挑毛病', '统一译名']); await shot('menu')
    script = [{ content: Array.from({ length: 24 }, (_, i) => `第 ${i} 段。`).join('\n\n') }]
    await page.keyboard.press('Enter'); await panel.getByText('第 23 段').waitFor(); await idle()
    assert(JSON.stringify(heard()).includes('用三句话说清楚。')); assert.equal(await box.inputValue(), '')
    const said = panel.locator('[data-prompt-said]').first(), arrow = said.locator('svg')
    assert.equal(await said.innerText(), '这篇讲了什么'); await wait(300)
    const spot = async () => { const b = await arrow.boundingBox(); return [Math.round(b.x), Math.round(b.y)] }
    for (const top of [99999, 120, 0]) {
      await panel.locator('[data-chat-scroll]').evaluate((e, t) => { e.scrollTop = t }, top); await wait(150)
      const at = await spot()
      await said.click(); await wait(200); await panel.getByText('用三句话说清楚。').waitFor(); assert.deepEqual(await spot(), at, `展开时不挪，滚到 ${top}`)
      if (!top) await shot('open')
      await said.click(); await wait(200); assert.deepEqual(await spot(), at, '收起也不挪')
    }
    // ── 填空：先进框，没填完不发，Tab 到下一个 ──
    await box.fill('/比'); await page.keyboard.press('Enter'); await until('选中第一个空', async () => (await held(box)) === '{{方法一}}')
    assert.equal(await panel.locator('[data-origin]').innerText(), '比较两种方法'); assert(await aligned(panel)); await shot('fill')
    await page.keyboard.type('加性注意力'); const asked = seen.length
    await page.keyboard.press('Enter'); await until('跳到没填的', async () => (await held(box)) === '{{方法二}}'); assert.equal(seen.length, asked, '没填完不发')
    await page.keyboard.type('点积'); script = [{ content: '比好了。' }]; await page.keyboard.press('Enter'); await panel.getByText('比好了。').waitFor(); await idle()
    assert(JSON.stringify(heard()).includes('把 加性注意力 和 点积 放在一起比')); assert.equal(await panel.locator('[data-origin]').count(), 0)
    // Tab 放进框里改；不要了
    await box.fill('/挑'); await page.keyboard.press('Tab'); await until('进框', async () => (await box.inputValue()) === START[2].text)
    await panel.getByRole('button', { name: '不用这条' }).click(); await until('清掉', async () => (await box.inputValue()) === '')
    // ── ↑ 找回 ──
    await box.press('ArrowUp'); await until('上一句', async () => (await box.inputValue()).startsWith('把 加性注意力'))
    await box.press('ArrowUp'); await until('再上一句', async () => (await box.inputValue()) === '用三句话说清楚。')
    await box.press('ArrowUp'); assert.equal(await box.inputValue(), '用三句话说清楚。'); await box.press('ArrowDown'); await wait(60); await box.press('ArrowDown'); await until('回到空的', async () => (await box.inputValue()) === '')
    await box.fill('自己写到一半'); await box.press('ArrowUp'); assert.equal(await box.inputValue(), '自己写到一半', '写着字时不动'); await box.fill('')
    // ── 存下说过的话 ──
    script = [{ content: '好的。' }]; await say('这个公式每个符号是什么意思，用大白话讲'); await panel.getByText('好的。').waitFor(); await idle()
    await panel.locator('[data-asked]').last().hover(); await panel.getByRole('button', { name: '存成提示词' }).last().click()
    const form = panel.getByRole('group', { name: '新提示词' }); await form.waitFor(); assert.equal(await form.getByLabel('名字').inputValue(), '这个公式每个符号是什么意'); await shot('save')
    await page.keyboard.type('讲符号'); await form.getByRole('button', { name: '保存' }).click(); await until('存下', () => stored().at(-1).name === '讲符号' && stored().length === 5)
    await box.fill('/符号'); await menu.waitFor(); assert.deepEqual(await names(), ['讲符号']); await box.fill('')
    // 重开还在，名字也记着
    await wait(600); await page.reload(); await openPanel(); await panel.locator('[data-prompt-said]').first().waitFor(); assert.equal(await panel.locator('[data-prompt-said]').count(), 2)
  }

  if (runs('3')) {
    // ── 修改：只有命令，没有提示词 ──
    await panel.getByRole('tab', { name: '修改' }).click(); await box.click(); await page.keyboard.type('/'); await menu.waitFor()
    assert.deepEqual(await names(), ['/goal']); assert.equal(await panel.getByRole('button', { name: '管理' }).count(), 0); await wait(200); await shot('edit')
    await box.fill('/goal 全文'); assert.equal(await menu.count(), 0); await box.fill('')
    // ── 笔记页 ──
    await panel.getByRole('tab', { name: '研究' }).click(); await page.keyboard.press('Meta+Shift+KeyN')
    const note = page.locator('[data-note-page]'), wish = note.locator('[data-ask-box] textarea'); await note.locator('.cm-content').waitFor()
    await wish.fill('/挑'); await menu.waitFor(); await wait(200); await shot('note'); script = [{ content: '毛病在这。' }]; await page.keyboard.press('Enter')
    await note.getByRole('status').getByText('毛病在这').waitFor(); await panel.getByRole('tab', { name: '研究' }).click(); assert.equal(await panel.locator('[data-prompt-said]').innerText(), '挑毛病'); await panel.getByRole('tab', { name: '笔记' }).click()
    await wish.press('ArrowUp'); await until('笔记页也能找回', async () => (await wish.inputValue()) === START[2].text); await wish.fill('')
    await panel.getByRole('tab', { name: '研究' }).click(); await note.waitFor({ state: 'hidden' })
    // ── 划词问 AI ──
    await page.locator('button[aria-label="右侧面板"]').click(); await panel.waitFor({ state: 'detached' })
    await page.evaluate(() => { const w = document.createTreeWalker(document.querySelector('.reading-column .reading'), NodeFilter.SHOW_TEXT); for (let n = w.nextNode(); n; n = w.nextNode()) { const i = n.data.indexOf('is much faster'); if (i < 0) continue; n.parentElement.scrollIntoView({ block: 'center' }); const r = document.createRange(); r.setStart(n, i); r.setEnd(n, i + 14); getSelection().removeAllRanges(); getSelection().addRange(r); return } })
    await page.getByRole('toolbar', { name: '批注' }).getByRole('button', { name: '问 AI' }).click()
    const slip = page.getByRole('dialog', { name: '问 AI' }), q = slip.locator('textarea'); await q.waitFor(); await q.pressSequentially('/'); await menu.waitFor(); await wait(250); await shot('quick')
    const [a, b] = [await slip.boundingBox(), await q.boundingBox()]; assert(b.y + b.height <= a.y + a.height + 1, '菜单开着，输入框还在卡片里')
    await page.keyboard.press('Escape'); assert.equal(await menu.count(), 0); assert.equal(await slip.count(), 1, 'Esc 先收菜单')
    await q.fill('/这篇'); script = [{ content: '三句话。' }]; await page.keyboard.press('Enter'); await slip.getByText('三句话。').waitFor(); assert.equal(await slip.locator('[data-prompt-said]').innerText(), '这篇讲了什么'); await shot('quick-said')
    await q.fill('/比'); await page.keyboard.press('Enter'); await until('空', async () => (await held(q)) === '{{方法一}}'); assert(await aligned(slip)); await shot('quick-fill')
  }
  assert.deepEqual(errors, [])
  console.log('提示词通过', shots)
} catch (e) {
  await page.screenshot({ path: join(data, 'failed.png') }).catch(() => {})
  console.error('现场', data, errors)
  throw e
} finally {
  await app.close()
  server.close()
}
