// 端到端：一轮里改了很多处。写的时候只占一行，写完按章节列成一张单子，能一处处撤销、全部撤销；问了下一句就收起来；「修改」里去掉一处再采纳其余的。
import { launch } from './launch.mjs'
import { createServer } from 'node:http'
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import assert from 'node:assert/strict'

const data = mkdtempSync(join(tmpdir(), 'yi-turn-'))
const shots = process.env.SHOTS ?? data
const folder = join(data, 'lib', 'doc1')
mkdirSync(folder, { recursive: true })
const paper = ['# Attention probe', 'The dominant sequence transducton models are based on networks.', '## 1 Introduction', 'Recurrent networks have been firmly establish as state of the art.', 'Attention mechanism have become an integral part of modeling.', '## 2 Method', 'We employ three types of regularisaton during training.'].join('\n\n') + '\n'
writeFileSync(join(folder, 'in.md'), paper)
writeFileSync(join(folder, 'document.json'), JSON.stringify({ title: 'Attention probe', stage: 'ready', updated: new Date().toISOString() }))
const start = '# 笔记\n\n## 背景\n\n循环网络很慢，主要靠注意力。\n\n## 结果\n\n待补。\n'
writeFileSync(join(folder, 'yi-notes.md'), start)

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
  if (next.content) send({ content: next.content })
  if (next.wait) await new Promise((r) => setTimeout(r, next.wait))
  if (res.destroyed) return
  if (next.tool_calls) send({ tool_calls: next.tool_calls })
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
const shot = (name) => page.screenshot({ path: join(shots, `turn-${name}.png`) })
const panel = page.locator('aside[aria-label="右侧面板"]')
const say = async (text) => { await panel.locator('textarea').fill(text); await page.keyboard.press('Enter') }
const idle = () => panel.getByRole('button', { name: '发送' }).waitFor()

try {
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1500, 900))
  await page.locator('[data-doc="doc1"] button').click()
  await page.getByRole('tab', { name: '预览' }).click()
  await page.waitForSelector('.reading-column .reading h1')
  if (!(await panel.count())) await page.locator('button[aria-label="右侧面板"]').click()
  await panel.getByRole('tab', { name: '研究' }).click()

  // ── 写的时候：不管写了几处，只占一行 ──
  const after = (find, text) => call('write_notes', { after: find, text })
  script = [
    { ...call('read', { path: 'doc.md' }), content: '先把要点列出来，再逐节写。' },
    after('循环网络很慢', '### 卡在哪\n\n要按位置一步一步算，没法并行。'),
    call('write_notes', { find: '主要靠注意力', text: '只靠注意力' }),
    after('没法并行', '## 训练\n\n句对约 450 万，用了 [three types](#quote)。'),
    after('句对约 450 万', '### 正则化\n\n残差处取 0.1。'),
    { ...call('write_notes', { find: '待补。', text: '英德 28.4，英法 41.8。' }), wait: 1200 },
    { content: '都补齐了。' }
  ]
  await say('补笔记')
  const line = panel.locator('[data-writing]')
  await line.getByText('已写 4 处').waitFor()
  assert.equal(await panel.locator('[data-changes]:visible > *').count(), 1, '只占一行'); await shot('writing')
  await panel.getByText('都补齐了。').waitFor(); await idle()

  // ── 写完：一行过程、一段回答、一张单子 ──
  const did = panel.getByLabel('Agent 执行过程')
  assert.equal(await did.count(), 1, '整轮的过程只有一行')
  assert.equal(await panel.getByText('先把要点列出来').count(), 0, '途中说的收进过程里')
  await did.getByRole('button').click()
  await did.getByText('先把要点列出来，再逐节写。').waitFor(); await did.getByText('写了笔记，5 处').waitFor(); await did.getByRole('button').click()
  const sheet = panel.locator('[data-receipt]')
  await sheet.getByRole('button', { name: '笔记改了 5 处' }).waitFor()
  const rows = () => sheet.locator('[data-change-group] > button').allInnerTexts().then((l) => l.map((t) => t.replace(/\s+/g, ' ')))
  assert.deepEqual(await rows(), ['背景 2 处', '训练 2 处', '结果 1 处'])
  const written = notes()

  // ── 展开一节：新写的照样子排，改写的划掉旧的；撤一处、恢复 ──
  await sheet.getByRole('button', { name: /^背景/ }).click()
  assert.deepEqual([await sheet.locator('del').allInnerTexts(), await sheet.locator('ins').allInnerTexts()], [['主要'], ['只']])
  assert.equal(await sheet.locator('.reading h3').count(), 0, '标题不重复')
  await sheet.locator('[data-change-piece]').nth(1).hover(); await sheet.getByRole('button', { name: '撤销这处' }).nth(1).click()
  await sheet.getByRole('button', { name: '笔记改了 4 处' }).waitFor(); assert.equal((await rows())[0], '背景 1 处，去掉 1 处')
  await until('只撤了这一处', () => notes().includes('主要靠注意力') && notes().includes('没法并行') && notes().includes('28.4')); await shot('piece')
  await sheet.getByRole('button', { name: '恢复这处' }).click(); await until('恢复这处', () => notes() === written)
  // 点文字去笔记里看
  await sheet.locator('[data-change="words"]').click(); await page.locator('[data-note-page] .yi-note-flash').first().waitFor(); await wait(300); await shot('see')
  await page.emulateMedia({ colorScheme: 'dark' }); await wait(500); await shot('dark'); await page.emulateMedia({ colorScheme: 'light' })
  await page.getByRole('button', { name: '笔记', exact: true }).click(); await page.locator('[data-note-page]').waitFor({ state: 'detached' })

  // ── 全部撤销、恢复 ──
  await sheet.getByRole('button', { name: '全部撤销' }).click(); await panel.getByText('已从笔记撤销').waitFor()
  await until('全部撤销', () => notes().trim() === start.trim())
  await panel.getByRole('button', { name: '恢复' }).click(); await until('全部恢复', () => notes() === written)

  // ── 说得长的回答不会被后面的一句「好了」藏掉；问了下一句，上一轮的单子收成一行 ──
  const long = '注意力让每个位置都能直接看到别的位置，不用一步步传。'.repeat(8)
  script = [{ ...call('write_notes', { text: '补一句。' }), content: long }, { content: '记好了。' }]
  await say('讲讲注意力，再记一句'); await panel.getByText('记好了。').waitFor(); await idle()
  assert(await panel.getByText(long.slice(0, 40)).isVisible())
  await panel.getByRole('button', { name: '写进笔记「结果」' }).waitFor()
  assert.equal(await sheet.first().locator('[data-change-group]').count(), 0); await shot('next')
  await sheet.first().getByRole('button', { name: '笔记改了 5 处' }).click(); assert.equal(await sheet.first().locator('[data-change-group]').count(), 3)

  // ── 写到一半停下：留着写好的，能接着写 ──
  script = [call('write_notes', { text: '停之前写的。' }), { wait: 8000, content: '' }]
  await say('再补'); await line.getByText('已写 1 处').waitFor(); await panel.getByRole('button', { name: '停止' }).click(); await panel.getByText('已停止').waitFor()
  script = [{ content: '接上了。' }]
  await panel.getByRole('button', { name: '接着写' }).click(); await panel.getByText('接上了。').waitFor(); await idle()
  assert(JSON.stringify(seen.at(-1).messages).includes('停之前写的。'), '接着写时知道写到哪了')

  // ── 修改：去掉一处，采纳其余的；撤回以后还在 ──
  await panel.getByRole('tab', { name: '修改' }).click()
  const fix = (a, b) => ({ oldText: a, newText: b })
  script = [{ content: 'plain' }, call('edit', { path: 'doc.md', edits: [fix('transducton', 'transduction'), fix('firmly establish ', 'firmly established '), fix('Attention mechanism have', 'Attention mechanisms have'), fix('regularisaton', 'regularization')] }), { content: '改好了。' }]
  await say('改错字')
  const card = panel.getByRole('region', { name: '建议改动' })
  await card.getByRole('button', { name: '稿子改了 4 处' }).waitFor(); await idle()
  await card.getByRole('button', { name: /^1 Introduction/ }).click()
  assert.equal(await card.locator('[data-change-piece]').count(), 2)
  await card.locator('[data-change-piece]').first().hover(); await card.getByRole('button', { name: '不要这处' }).first().click()
  await card.getByText('1 处，去掉 1 处').waitFor(); await shot('fix'); assert.equal(draft(), paper, '采纳前不动稿子')
  await card.getByRole('button', { name: '采纳 3 处' }).click(); await card.getByText('已采纳，改了 3 处').waitFor()
  await until('写进其余三处', () => draft() === paper.replace('transducton', 'transduction').replace('Attention mechanism have', 'Attention mechanisms have').replace('regularisaton', 'regularization'))
  await card.getByRole('button', { name: '撤回' }).click(); await until('撤回', () => draft() === paper)
  await card.getByRole('button', { name: '采纳 3 处' }).waitFor()
  assert.deepEqual(errors, [])
  console.log('一轮多处改动通过', shots)
} catch (e) {
  await page.screenshot({ path: join(data, 'failed.png') }).catch(() => {})
  console.error('现场', data, errors)
  throw e
} finally { await app.close(); server.close() }
