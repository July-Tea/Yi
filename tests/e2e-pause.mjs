// 端到端：对话框旁边那个键——做着时空着是暂停、有字是插话，停下后能接着做。模型是本地假的，看它实际收到了什么。
import { launch, turnTo } from './launch.mjs'
import { createServer } from 'node:http'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import assert from 'node:assert/strict'

const data = mkdtempSync(join(tmpdir(), 'yi-pause-'))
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
const asked = []
const server = createServer(async (req, res) => {
  let body = ''
  for await (const part of req) body += part
  const input = JSON.parse(body)
  const reply = (delta) => { res.writeHead(200, { 'content-type': 'text/event-stream' }); res.end(frame(delta, null) + frame({}, delta.tool_calls ? 'tool_calls' : 'stop') + 'data: [DONE]\n\n') }
  if (input.tools?.some((t) => t.function.name === 'submit_plan_semantic_assessment')) return reply({ content: '' })
  // 判断是不是目标、任务的那一问不带工具
  if (!input.tools?.length) return reply({ content: 'plain' })
  asked.push(JSON.stringify(input.messages))
  let next = script.shift() ?? { content: '好的。' }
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

  // 提问：暂停，再接着答
  let held = gate({ content: '迟到的答案。' })
  script = [held]
  await say('问题甲：这篇讲什么')
  await until(() => !script.length, '问出去')
  await button('暂停').click()
  await panel.getByText('已暂停').waitFor()
  held.open()
  script = [{ content: '接着答完了甲。' }]
  let before = asked.length
  await panel.locator('[data-ask-box]').getByRole('button', { name: '继续', exact: true }).click()
  await panel.getByText('接着答完了甲。').waitFor()
  assert(asked[before].includes('问题甲'), '接着答时还记得问的是什么')
  assert.equal(await panel.getByText('迟到的答案').count(), 0)
  step('提问：暂停后继续')

  // 提问：答到最后一步时插话，也要被看到
  held = gate({ content: '先答乙。' })
  script = [held, { content: '看到补充了。' }]
  await say('问题乙')
  await until(() => script.length === 1, '问出去')
  await box.fill('顺便说说样本量')
  await button('发送').click()
  await panel.locator('[data-said]').getByText('顺便说说样本量').waitFor()
  await panel.getByText('等它看到').waitFor()
  if (process.env.SHOTS) await page.screenshot({ path: join(process.env.SHOTS, 'said-waiting.png') })
  before = asked.length
  held.open()
  await panel.getByText('看到补充了。').waitFor()
  assert(asked[before].includes('用户插话：顺便说说样本量'), '插话送到了模型')
  assert.equal(await panel.getByText('等它看到').count(), 0, '看到了就不再写')
  const order = await panel.locator('[data-turn]').last().innerText()
  assert(order.indexOf('先答乙。') < order.indexOf('顺便说说样本量') && order.indexOf('顺便说说样本量') < order.indexOf('看到补充了。'), '插话留在说的那一处：' + order)
  await button('发送').waitFor()
  if (process.env.SHOTS) await page.screenshot({ path: join(process.env.SHOTS, 'said-done.png') })
  step('提问：插话')

  // 提问：暂停后带着话继续
  held = gate({ content: '不该出现。' })
  script = [held]
  await say('问题丙')
  await until(() => !script.length, '问出去')
  await button('暂停').click()
  await panel.getByText('已暂停').nth(1).waitFor()
  held.open()
  script = [{ content: '按补充答了丙。' }]
  before = asked.length
  await say('只看第二节')
  await panel.getByText('按补充答了丙。').waitFor()
  assert(asked[before].includes('问题丙') && asked[before].includes('只看第二节'), '原问题和补充都在')
  await button('发送').waitFor()
  assert.equal(asked.length, before + 1, '一次就带着补充问，不先照旧答一遍')
  step('提问：暂停后带话继续')

  // 修改：改了一处、暂停、继续；两处都要在改动里
  await turnTo(panel, '修改')
  held = gate({ content: '不该出现。' })
  script = [fix('frist', 'first'), held]
  await say('改掉错字')
  await until(() => !script.length, '改完第一处')
  await box.fill('第二句也改')
  await button('发送').click()
  await panel.locator('[data-said]').getByText('第二句也改').waitFor()
  await box.fill('')
  await button('暂停').click()
  await panel.getByText('已暂停').last().waitFor()
  await panel.locator('[data-ask-box]').getByRole('button', { name: '继续', exact: true }).waitFor()
  held.open()
  script = [fix('secnd', 'second'), { content: '两处都改好了。' }]
  before = asked.length
  await panel.locator('[data-ask-box]').getByRole('button', { name: '继续', exact: true }).click()
  await panel.getByText('两处都改好了。').waitFor()
  // 被打断的那一步先做完，下一步就看到插话
  assert(asked[before].includes('改掉错字') && asked.slice(before).some((a) => a.includes('用户插话：第二句也改')), '接着改时原要求和插话都没丢')
  await panel.getByRole('button', { name: '采纳', exact: true }).click()
  await page.getByRole('tab', { name: '编辑' }).click()
  await page.getByText('The first sentence.').first().waitFor()
  await page.getByText('The second sentence.').first().waitFor()
  step('修改：插话、暂停、继续，改动没丢')

  // 目标：同一个键暂停和继续
  held = gate({ content: '不该出现。' })
  script = [held]
  await say('/goal 再检查一遍')
  await until(() => !script.length, '目标开始')
  await box.fill('注意标题')
  await button('发送').click()
  await panel.locator('[data-said]').getByText('注意标题').waitFor()
  await button('暂停').click()
  await panel.locator('[data-work-bar]').getByRole('button', { name: '继续目标' }).waitFor()
  held.open()
  script = [tool('update_goal', { status: 'complete' }), { content: '检查完了。' }]
  before = asked.length
  await panel.locator('[data-ask-box]').getByRole('button', { name: '继续', exact: true }).click()
  await button('发送').waitFor()
  assert(asked.slice(before).some((a) => a.includes('注意标题')), '接着做时记得插话')
  step('目标：插话、暂停、继续')
} catch (e) {
  await page.screenshot({ path: join(process.env.SHOTS ?? data, 'pause-fail.png') })
  console.log('最后收到的请求：', asked.at(-1)?.slice(-600))
  throw e
} finally {
  await app.close()
  server.closeAllConnections(); server.close()
}
