// 端到端：模型接口出错时，侧边栏直接显示服务商返回的原因。模型是本地假服务，只返回错误。
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { launch } from './launch.mjs'

const KEY = 'sk-e2efakekey1234567890'
let reply = [402, { error: { message: 'Insufficient Balance', type: 'unknown_error', code: 'invalid_request_error' } }]
const server = createServer(async (req, res) => {
  for await (const _ of req);
  res.writeHead(reply[0], { 'content-type': typeof reply[1] === 'string' ? 'text/html' : 'application/json' })
  res.end(typeof reply[1] === 'string' ? reply[1] : JSON.stringify(reply[1]))
})
await new Promise((r) => server.listen(0, '127.0.0.1', r))
const url = `http://127.0.0.1:${server.address().port}/v1`

const data = mkdtempSync(join(tmpdir(), 'yi-errors-')), lib = join(data, 'lib')
const make = (id, meta) => { mkdirSync(join(lib, id), { recursive: true }); writeFileSync(join(lib, id, 'in.md'), '# Probe\n\nThis is a paragraph that should be translated into another language by the model.\n'); writeFileSync(join(lib, id, 'document.json'), JSON.stringify({ stage: 'ready', updated: '2026-01-01T00:00:00Z', ...meta })) }
make('d1', { title: 'Probe' })
make('d2', { title: 'Broken', stage: 'failed', error: '模型接口出错：401 Authentication Fails, Your api key is invalid' })
make('d3', { title: 'Half reviewed', reviewIncomplete: true, reviewCount: '3/5', reviewError: '模型接口出错：429 Rate limit reached for requests' })
writeFileSync(join(data, '.env'), `LIBRARY_DIR="${lib}"\n`)

const app = await launch(data, { LLM_API_KEY: KEY, LLM_MODEL: 'mock', LLM_BASE_URL: url, AGENT_API_KEY: KEY, AGENT_MODEL: 'mock', AGENT_BASE_URL: url })
const page = await app.firstWindow()
page.setDefaultTimeout(8000)
const errors = []
page.on('pageerror', (e) => errors.push(e.message))
const shot = (name) => page.screenshot({ path: join(data, name + '.png') })
const panel = page.locator('aside[aria-label="右侧面板"]')
const say = async (text) => { await panel.locator('textarea').fill(text); await panel.getByRole('button', { name: '发送' }).click() }
const last = async (n) => { await page.waitForFunction((n) => { const all = document.querySelectorAll('aside [role="alert"]'); return all.length === n && !!all[n - 1].innerText }, n); return panel.getByRole('alert').last().innerText() }

try {
  // ── 左侧：转换失败直接写原因；以前复核没跑完的不再提 ──
  await page.locator('[data-doc="d2"]').getByText('401 Authentication Fails').waitFor()
  assert(!/复核|429/.test(await page.locator('[data-doc="d3"]').innerText()))

  // ── 右侧 Agent：普通对话 ──
  await page.locator('[data-doc="d1"] button').click()
  await page.waitForSelector('role=tab[name="编辑"]')
  await page.waitForTimeout(800)
  if (!(await panel.isVisible())) await page.locator('button[aria-label="右侧面板"]').click()
  await panel.getByRole('tab', { name: '修改' }).click()
  await say('把标题改短')
  assert.match(await last(1), /^模型接口出错\n+402 Insufficient Balance\n+重试$/)
  assert.equal(await panel.getByText('执行失败').count(), 0, '没调用过工具时不再重复一行「执行失败」')
  assert.equal(await panel.getByText('Insufficient Balance').count(), 1, '原因只出现一次')

  // ── 目标任务：同样给出原因；密钥不露出来 ──
  reply = [401, { error: { message: `Incorrect API key provided: ${KEY}. You can find your API key in the dashboard.` } }]
  await say('/goal 核对稿子')
  const second = await last(2)
  assert.match(second, /401.*Incorrect API key provided: \*\*\*/)
  assert(!second.includes(KEY))

  // ── 网关的 HTML 错误页只留标题 ──
  reply = [403, '<html><head><title>403 Forbidden</title></head><body><center>nginx</center></body></html>']
  await say('再试一次')
  const third = await last(3)
  assert.match(third, /\n403 Forbidden\n+重试$/); assert(!/[<>]|nginx/.test(third), third)
  await page.waitForTimeout(600); await shot('01-errors')

  // ── 记录里也留着；日志里没有服务商的原话 ──
  assert.match(readFileSync(join(lib, 'd1', 'chat.json'), 'utf8'), /Insufficient Balance/)
  assert(!/Insufficient Balance|Incorrect API key/.test(readFileSync(join(data, 'logs', 'main.log'), 'utf8')), '对话的报错内容不进日志')

  // ── 翻译失败：提示里带原因 ──
  reply = [402, { error: { message: 'Insufficient Balance' } }]
  await page.evaluate(() => window.yi.translate.start('d1', 'in.md'))
  await page.locator('[data-sonner-toast]').getByText(/402 Insufficient Balance/).waitFor()
  assert.deepEqual(errors, [])
  console.log('报错原因：通过', data)
} catch (e) {
  await shot('failed').catch(() => {})
  console.error('现场：' + data, errors)
  throw e
} finally {
  await app.close()
  server.closeAllConnections(); server.close()
}
