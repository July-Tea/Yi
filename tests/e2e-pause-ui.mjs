// 端到端：暂停的过渡、没赶上的插话、侧边栏的蓝点和红点。模型是本地假的。
import { launch, turnTo } from './launch.mjs'
import { createServer } from 'node:http'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import assert from 'node:assert/strict'

const data = mkdtempSync(join(tmpdir(), 'yi-pause-ui-'))
const folder = join(data, 'lib', 'doc1')
mkdirSync(folder, { recursive: true })
writeFileSync(join(folder, 'in.md'), '# Probe\n\nThe frist sentence.\n\nThe secnd sentence.\n')
writeFileSync(join(folder, 'document.json'), JSON.stringify({ title: 'Probe', stage: 'ready', updated: new Date().toISOString() }))

mkdirSync(join(data, 'lib', 'doc2'), { recursive: true })
writeFileSync(join(data, 'lib', 'doc2', 'in.md'), '# Other\n\nText.\n')
writeFileSync(join(data, 'lib', 'doc2', 'document.json'), JSON.stringify({ title: 'Other', stage: 'ready', updated: new Date().toISOString() }))

const frame = (delta, finish_reason) => 'data: ' + JSON.stringify({ id: 'x', model: 'mock', choices: [{ index: 0, delta, finish_reason }] }) + '\n\n'
let calls = 0
const tool = (name, args) => ({ tool_calls: [{ index: 0, id: 'c' + ++calls, type: 'function', function: { name, arguments: JSON.stringify(args) } }] })
const fix = (oldText, newText) => tool('edit', { path: 'doc.md', edits: [{ oldText, newText }] })
/** 卡住不回，放开了才回 */
const gate = (answer) => { let open; const wait = new Promise((done) => (open = done)); return { wait, answer, open: () => open() } }
let script = []
let routing
let routed = 0
const asked = []
const server = createServer(async (req, res) => {
  let body = ''
  for await (const part of req) body += part
  const input = JSON.parse(body)
  const reply = (delta) => { res.writeHead(200, { 'content-type': 'text/event-stream' }); res.end(frame(delta, null) + frame({}, delta.tool_calls ? 'tool_calls' : 'stop') + 'data: [DONE]\n\n') }
  if (input.tools?.some((t) => t.function.name === 'submit_plan_semantic_assessment')) return reply({ content: '' })
  // 判断是不是目标、任务的那一问不带工具
  if (!input.tools?.length) { routed++; if (routing) await routing.wait; if (!res.destroyed) reply({ content: 'plain' }); return }
  asked.push(JSON.stringify(input.messages))
  let next = script.shift() ?? { content: '好的。' }
  if (next === 'refuse') { res.writeHead(401); return res.end('{}') }
  if (next.wait) { await next.wait; next = next.answer }
  if (next === 'refuse' && !res.destroyed) { res.writeHead(401); return res.end('{}') }
  if (!res.destroyed) reply(next)
})
await new Promise((done) => server.listen(0, '127.0.0.1', done))
const url = 'http://127.0.0.1:' + server.address().port + '/v1'
const app = await launch(data, { LIBRARY_DIR: join(data, 'lib'), LLM_API_KEY: 'fake', LLM_MODEL: 'mock', LLM_BASE_URL: url, AGENT_API_KEY: 'fake', AGENT_MODEL: 'mock', AGENT_BASE_URL: url })
const page = await app.firstWindow()
page.setDefaultTimeout(6000)
const panel = page.locator('aside[aria-label="右侧面板"]')
const button = (name) => panel.getByRole('button', { name, exact: true })
const box = panel.getByRole('textbox')
const until = async (test, what) => { for (let i = 0; i < 150; i++) { if (test()) return; await new Promise((r) => setTimeout(r, 40)) } throw new Error('等不到：' + what) }
const say = async (text) => { await box.fill(text); await page.keyboard.press('Enter') }
const step = (what) => console.log('✓', what)
try {
  await page.click('[data-sidebar="menu-button"]:has-text("Probe")')
  await page.waitForSelector('role=tab[name="编辑"]')
  if (!(await panel.waitFor({ timeout: 2500 }).then(() => true, () => false))) await page.locator('button[aria-label="右侧面板"]').click()
  await turnTo(panel, '提问')

  const row = page.locator('[data-doc="doc1"]')
  const open = (id) => page.locator(`[data-doc="${id}"] [data-sidebar="menu-button"]`).click()
  // 按了暂停马上有反应，停好了才变成继续
  let held = gate({ content: '不该出现。' })
  script = [held]
  await say('问题甲')
  await until(() => !script.length, '问出去')
  await page.evaluate(() => {
    window.seen = []
    new MutationObserver(() => { const b = document.querySelector('[data-ask-box] button[aria-label]:last-of-type'); const s = b && b.getAttribute('aria-label') + (b.disabled ? '（停用）' : ''); if (s && window.seen.at(-1) !== s) window.seen.push(s) }).observe(document.body, { subtree: true, childList: true, attributes: true })
  })
  await button('暂停').click()
  await panel.getByText('已暂停').waitFor()
  await panel.locator('[data-ask-box]').getByRole('button', { name: '继续', exact: true }).waitFor()
  held.open()
  const seen = await page.evaluate(() => window.seen)
  assert.deepEqual(seen, ['正在停下（停用）', '继续'], seen.join())
  step('暂停有过渡')

  // 插话没赶上：不动输入框里新打的字，答完自己当下一句发
  script = [{ content: '甲答完了。' }]
  await panel.locator('[data-ask-box]').getByRole('button', { name: '继续', exact: true }).click()
  await panel.getByText('甲答完了。').waitFor()
  await button('发送').waitFor()
  await app.evaluate(({ ipcMain }) => { ipcMain.removeHandler('chat:tell'); ipcMain.handle('chat:tell', () => false) })
  held = gate({ content: '乙答完了。' })
  script = [held, { content: '丙也答了。' }]
  await say('问题乙')
  await until(() => script.length === 1, '问出去')
  await say('没赶上的丙')
  await panel.getByText('答完就发').waitFor()
  await box.fill('正在打的新字')
  const before = asked.length
  held.open()
  await panel.getByText('丙也答了。').waitFor()
  assert(asked[before].includes('没赶上的丙'))
  assert.equal(await box.inputValue(), '正在打的新字')
  assert.equal(await panel.getByText('答完就发').count(), 0)
  // 等着发的时候按暂停：放回框里，不自己发
  await box.fill('')
  held = gate({ content: '不该出现。' })
  script = [held]
  await say('问题丁')
  await until(() => !script.length, '问出去')
  await say('等着的戊')
  await panel.getByText('答完就发').waitFor()
  const asks = asked.length
  await button('暂停').click()
  await panel.getByText('已暂停').last().waitFor()
  held.open()
  await page.waitForTimeout(400)
  assert.equal(await box.inputValue(), '等着的戊')
  assert.equal(asked.length, asks, '暂停后不自己发')
  await box.fill('')
  step('没赶上的插话')

  // 切走时答完：蓝点；没做成：红点；点开就没了
  held = gate({ content: '己答完了。' })
  script = [held]
  await panel.locator('[data-ask-box]').getByRole('button', { name: '继续', exact: true }).click()
  await until(() => !script.length, '问出去')
  await open('doc2')
  held.open()
  await row.locator('[data-fresh="new"]').waitFor()
  await row.getByText('回答好了').waitFor()
  await open('doc1')
  await row.locator('[data-fresh]').waitFor({ state: 'detached' })
  held = gate('refuse')
  script = [held]
  await button('发送').waitFor()
  await say('问题庚')
  await until(() => !script.length, '问出去')
  await open('doc2')
  held.open()
  await row.locator('[data-fresh="bad"]').waitFor()
  await row.getByText('没做完，出错了').waitFor()
  await page.screenshot({ path: join(process.env.SHOTS ?? data, 'dots.png') })
  step('侧边栏蓝点和红点')

  // 开着这一篇、人在别的应用里：答完也留蓝点，回到窗口才消
  await open('doc1')
  await button('发送').waitFor()
  await page.evaluate(() => { document.hasFocus = () => false })
  held = gate({ content: '先说一半，' })
  script = [held, { content: '辛答完了。' }]
  await say('问题辛')
  await until(() => script.length === 1, '问出去')
  await app.evaluate(({ ipcMain }) => { ipcMain.removeHandler('chat:tell') })
  await page.screenshot({ path: join(process.env.SHOTS ?? data, 'live.png') })
  script = [{ content: '辛答完了。' }]
  held.open()
  await row.locator('[data-fresh="new"]').waitFor()
  await page.evaluate(() => { document.hasFocus = () => true; window.dispatchEvent(new Event('focus')) })
  await row.locator('[data-fresh]').waitFor({ state: 'detached' })
  step('人不在 Yi 里也留蓝点')
} catch (e) {
  await page.screenshot({ path: join(process.env.SHOTS ?? data, 'pause-ui-fail.png') })
  console.log('最后收到的请求：', asked.at(-1)?.slice(-600))
  throw e
} finally {
  await app.close()
  server.closeAllConnections(); server.close()
}
