// 端到端：设置里测试模型。用没保存的值、逐项结果、失败说明、停止、改了就清掉、密钥不进日志。
import { launch } from './launch.mjs'
import { modelServer } from './model-server.mjs'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import assert from 'node:assert/strict'

const api = await modelServer()
const data = mkdtempSync(join(tmpdir(), 'yi-model-test-'))
writeFileSync(join(data, '.env'), Object.entries({ APP_VERSION: '9.9.9', AGENT_BASE_URL: api.base, AGENT_MODEL: 'vision-pro', AGENT_API_KEY: '', LLM_BASE_URL: '', LLM_MODEL: '', LLM_API_KEY: '', /* 盖掉项目 .env 里的 */ LIBRARY_DIR: join(data, 'lib') }).map(([k, v]) => `${k}="${v}"`).join('\n'))
const app = await launch(data)
const page = await app.firstWindow()
const errors = []
page.on('pageerror', (e) => errors.push(e.message))
const shot = (name) => page.screenshot({ path: join(data, name + '.png') })
try {
  await page.click('text=设置'); await page.click('role=tab[name="服务"]')
  const agent = page.locator('[data-model-test=agent]'), worker = page.locator('[data-model-test=worker]')
  const button = (box, name) => box.getByRole('button', { name, exact: true })
  const status = (box, text) => box.getByRole('status').filter({ hasText: text }).waitFor()
  const passed = (box) => box.getByLabel('通过', { exact: true }).count()

  // ── 没填密钥不能测；填了不用保存就能测 ──
  assert.equal(await button(agent, '测试').isDisabled(), true)
  await page.fill('#agentKey', 'agent-key-unsaved-987654')
  api.able.delay = 700
  await button(agent, '测试').click()
  await status(agent, '正在测 vision-pro'); await agent.scrollIntoViewIfNeeded(); await page.waitForTimeout(900); await shot('running')
  await status(agent, '四项都通过'); await page.waitForTimeout(200); await shot('agent-pass')
  assert.equal(await passed(agent), 4)
  assert.equal(api.seen[0].key, 'Bearer agent-key-unsaved-987654')

  // ── 停止：回到没测过的样子 ──
  api.able.delay = 5000
  await button(agent, '重新测试').click(); await button(agent, '停止').click()
  await button(agent, '测试').waitFor()
  api.able.delay = 0

  // ── 不会看图：指出是哪两项；改了模型名，旧结果清掉 ──
  api.able.image = false
  await button(agent, '测试').click()
  await status(agent, '2 项没通过'); await agent.scrollIntoViewIfNeeded(); await page.waitForTimeout(200); await shot('agent-blind')
  assert.equal(await passed(agent), 2)
  await page.getByPlaceholder('例如 gpt-6.2-sol').fill('vision-max')
  await button(agent, '测试').waitFor()
  assert.equal(await agent.locator('li').count(), 0)

  // ── 连不上：后面几项不再试 ──
  api.able.deny = true
  const before = api.seen.length
  await button(agent, '测试').click()
  await status(agent, '检查上面填的内容'); await shot('agent-denied')
  assert.equal(await agent.getByText('没有测').count(), 3)
  assert.equal(api.seen.length, before + 1)
  api.able.deny = false

  // ── 清洗与翻译：留空时测的是 Agent 模型，给出译文 ──
  await button(worker, '测试').click()
  await status(worker, '可以用来清洗和翻译'); await worker.scrollIntoViewIfNeeded(); await page.waitForTimeout(300); await shot('worker')
  assert.equal(await worker.locator('.katex').count(), 2)
  assert.equal(api.seen.at(-1).ask.model, 'vision-max')
  await page.emulateMedia({ colorScheme: 'dark' }); await page.waitForTimeout(700); await shot('worker-dark')

  const log = readFileSync(join(data, 'logs', 'main.log'), 'utf8')
  assert.match(log, /<settings:test>/)
  assert.doesNotMatch(log, /unsaved-987654/)
  assert.deepEqual(errors, [])
  console.log('测试模型：通过', data)
} catch (e) {
  await shot('failed').catch(() => {})
  console.error('现场：' + data, errors)
  throw e
} finally {
  await app.close()
  api.close()
}
