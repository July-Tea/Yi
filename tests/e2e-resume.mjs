// 端到端：任务做到一半应用被强行杀掉，再启动后从断的地方接着做，界面也接得上。模型是本地假的，内容都是自造的。
import { launch as launchApp } from './launch.mjs'
import { createServer } from 'node:http'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import assert from 'node:assert/strict'

const data = mkdtempSync(join(tmpdir(), 'yi-resume-'))
const folder = join(data, 'lib', 'doc1')
mkdirSync(folder, { recursive: true })
writeFileSync(join(folder, 'in.md'), '# Probe\n\nThe frist sentence.\n\nThe secnd sentence.\n')
writeFileSync(join(folder, 'document.json'), JSON.stringify({ title: 'Probe', stage: 'ready', updated: new Date().toISOString() }))

const frame = (delta, finish_reason) => 'data: ' + JSON.stringify({ id: 'x', model: 'mock', choices: [{ index: 0, delta, finish_reason }] }) + '\n\n'
let calls = 0
const tool = (name, args) => ({ tool_calls: [{ index: 0, id: 'c' + ++calls, type: 'function', function: { name, arguments: JSON.stringify(args) } }] })
const fix = (oldText, newText) => tool('edit', { path: 'doc.md', edits: [{ oldText, newText }] })
const script = []
const asked = []
const server = createServer(async (req, res) => {
  let body = ''
  for await (const part of req) body += part
  asked.push(JSON.parse(body).messages)
  const answer = await (script.shift() ?? { content: '好的。' })
  if (answer === 'hold') return
  res.writeHead(200, { 'content-type': 'text/event-stream' })
  res.end(frame(answer, null) + frame({}, answer.tool_calls ? 'tool_calls' : 'stop') + 'data: [DONE]\n\n')
})
await new Promise((done) => server.listen(0, '127.0.0.1', done))
const url = 'http://127.0.0.1:' + server.address().port + '/v1'
let app, page
const launch = async () => {
  app = await launchApp(data, { LIBRARY_DIR: join(data, 'lib'), LLM_API_KEY: 'fake', LLM_MODEL: 'mock', LLM_BASE_URL: url, AGENT_API_KEY: 'fake', AGENT_MODEL: 'mock', AGENT_BASE_URL: url })
  page = await app.firstWindow()
  await page.click('[data-sidebar="menu-button"]:has-text("Probe")')
  await page.waitForSelector('role=tab[name="编辑"]')
  if (!(await panel().waitFor({ timeout: 2500 }).then(() => true, () => false))) await page.locator('button[aria-label="右侧面板"]').click()
  await panel().getByRole('tab', { name: '修改' }).click()
}
const panel = () => page.locator('aside[aria-label="右侧面板"]')
const until = async (test, what) => { for (let i = 0; i < 300; i++) { if (test()) return; await new Promise((r) => setTimeout(r, 40)) } throw new Error('等不到：' + what) }
try {
  await launch()
  script.push(fix('frist', 'first'), 'hold')
  await panel().getByRole('textbox').fill('/goal 改掉错字')
  await page.keyboard.press('Enter')
  await until(() => asked.length === 2, '改完第一处')
  const gone = new Promise((done) => app.process().once('exit', done))
  app.process().kill('SIGKILL') // 不给它收尾的机会
  await gone

  // 最坏的情形：稿子已经改了，这一步的结果还没记下来，最后一行也只写了一半
  const session = join(folder, '.chat', 'workflow.jsonl')
  const lines = readFileSync(session, 'utf8').trimEnd().split('\n')
  const at = lines.findLastIndex((line) => JSON.parse(line).message?.role === 'assistant')
  assert.match(lines[at], /toolCall/)
  writeFileSync(session, lines.slice(0, at + 1).join('\n') + '\n' + lines[at + 1].slice(0, 30))

  let release
  script.push(new Promise((done) => { release = () => done(fix('secnd', 'second')) }), tool('update_goal', { status: 'complete' }), { content: '错字改好了。' })
  await launch()
  await until(() => asked.length === 3, '重启后自己接着做')
  await panel().locator('[data-work-bar]').getByText('进行中').waitFor()
  await panel().getByRole('button', { name: '停止' }).waitFor()
  const sent = asked[2]
  const wanted = sent.flatMap((m) => (m.tool_calls ?? []).map((c) => c.id))
  assert.ok(wanted.length > 0, '之前做过的还记得')
  for (const id of wanted) assert.ok(sent.some((m) => m.role === 'tool' && m.tool_call_id === id), '断在半路的那一步也有交代')
  assert.match(JSON.stringify(sent.at(-1)), /接续上次/)
  release()
  await panel().getByText('目标已达成').waitFor()
  await panel().getByRole('button', { name: '采纳' }).click()
  await until(() => { const t = readFileSync(join(folder, 'in.md'), 'utf8'); return t.includes('The first') && t.includes('The second') }, '断开前后的改动都在')
  console.log('强行退出后接着做通过')
} finally {
  await app?.close().catch(() => {})
  server.closeAllConnections()
  server.close()
  rmSync(data, { recursive: true, force: true })
}
