// 端到端：暂停和插话的边角——还没开始就按、正等着重连时插话、侧边栏跟着变。模型是本地假的，看它实际收到了什么。
import { launch, turnTo } from './launch.mjs'
import { createServer } from 'node:http'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import assert from 'node:assert/strict'

const data = mkdtempSync(join(tmpdir(), 'yi-pause-early-'))
const folder = join(data, 'lib', 'doc1')
mkdirSync(folder, { recursive: true })
writeFileSync(join(folder, 'in.md'), '# Probe\n\nThe frist sentence.\n\nThe secnd sentence.\n')
writeFileSync(join(folder, 'document.json'), JSON.stringify({ title: 'Probe', stage: 'ready', updated: new Date().toISOString() }))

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
  if (next === 'down') { res.writeHead(503); return res.end('{}') }
  if (next.wait) { await next.wait; next = next.answer }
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

  const row = page.locator('[data-sidebar="menu-button"]:has-text("Probe")')
  const go = () => panel.locator('[data-ask-box]').getByRole('button', { name: '继续', exact: true }).click()
  // 修改：先要判断是不是任务，这时候模型还没拿到问题
  await turnTo(panel, '修改')
  script = [{ content: '先答一句。' }]
  await say('你好')
  await panel.getByText('先答一句。').waitFor()
  await button('发送').waitFor()
  routing = gate()
  let was = routed
  await say('把错字改对')
  await until(() => routed > was, '开始判断')
  await say('只改第一句')
  await panel.locator('[data-said]').getByText('只改第一句').waitFor()
  await button('暂停').click()
  await panel.getByText('已暂停').waitFor()
  await row.getByText('修改已暂停').waitFor()
  routing.open(); routing = undefined
  script = [{ content: '重新问到了。' }]
  let before = asked.length
  await go()
  await panel.getByText('重新问到了。').waitFor()
  assert(asked[before].includes('把错字改对') && asked[before].includes('只改第一句'), '没开始就暂停的，问题和插话都要在')
  await row.getByText('修改已暂停').waitFor({ state: 'detached' })
  step('修改：没开始就插话、暂停，再继续')

  // 没开始时插话，不暂停：开始了就交给它
  routing = gate()
  was = routed
  let held = gate({ content: '第一答。' })
  script = [held, { content: '早插的话看到了。' }]
  await say('再看一遍')
  await until(() => routed > was, '开始判断')
  await say('顺便看标题')
  await panel.locator('[data-said]').getByText('顺便看标题').waitFor()
  before = asked.length
  routing.open(); routing = undefined
  await until(() => asked.length > before, '问出去')
  held.open()
  await panel.getByText('早插的话看到了。').waitFor()
  assert(asked.slice(before).some((a) => a.includes('用户插话：顺便看标题')), '早插的话没丢')
  await button('发送').waitFor()
  step('修改：没开始就插话')

  // 接口连不上、正等着重连：插话马上带着再要
  await turnTo(panel, '提问')
  script = ['down', 'down', { content: '连上了。' }]
  before = asked.length
  await say('问题丁')
  await until(() => asked.length === before + 2, '第二次没连上')
  await new Promise((r) => setTimeout(r, 300))
  const at = Date.now()
  await say('说短一点')
  await panel.getByText('连上了。').waitFor()
  assert(asked[before + 2].includes('用户插话：说短一点') && asked[before + 2].includes('问题丁'))
  console.log('  插话到再次请求', Date.now() - at, 'ms')
  await button('发送').waitFor()
  step('提问：等重连时插话')

  // 停着的目标，开始新对话后侧边栏不能还写着
  await turnTo(panel, '修改')
  held = gate({ content: '不该出现。' })
  script = [held]
  await say('/goal 再检查')
  await until(() => !script.length, '目标开始')
  await button('暂停').click()
  await row.getByText('任务已暂停').waitFor()
  held.open()
  await page.evaluate(() => window.yi.chat.reset('doc1', 'edit'))
  await row.getByText('任务已暂停').waitFor({ state: 'detached' })
  step('侧边栏：新对话后不留旧状态')
} catch (e) {
  await page.screenshot({ path: join(process.env.SHOTS ?? data, 'pause-early-fail.png') })
  console.log('最后收到的请求：', asked.at(-1)?.slice(-600))
  throw e
} finally {
  await app.close()
  server.closeAllConnections(); server.close()
}
