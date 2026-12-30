// 端到端：几篇一起转录。最多同时两篇，第三篇排队；联网各问各的；一篇停下，排队的自动开始；退出后都停在已暂停。沙箱是真的，模型是假的。
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { launch } from './launch.mjs'

const asked = { 甲: [], 乙: [], 丙: [] }
const server = createServer(async (req, res) => {
  let body = ''
  for await (const c of req) body += c
  const ask = JSON.parse(body)
  const all = JSON.stringify(ask.messages)
  const who = Object.keys(asked).find((k) => all.includes('标记' + k))
  asked[who].push(all)
  if (asked[who].length > 1) return // 第二步起不回，一直占着位置
  const args = JSON.stringify({ command: `curl -s -m 20 -o /dev/null -w 'code=%{http_code}' http://${{ 甲: 'aa', 乙: 'bb', 丙: 'cc' }[who]}.invalid/; true` })
  res.writeHead(200, { 'content-type': 'text/event-stream' })
  const chunk = (delta, reason) => `data: ${JSON.stringify({ id: 'x', model: 'mock', choices: [{ index: 0, delta, finish_reason: reason }] })}\n\n`
  res.end(chunk({ role: 'assistant', tool_calls: [{ index: 0, id: 'c1', type: 'function', function: { name: 'bash', arguments: args } }] }, null) + chunk({}, 'tool_calls') + 'data: [DONE]\n\n')
})
await new Promise((r) => server.listen(0, '127.0.0.1', r))
const data = mkdtempSync(join(tmpdir(), 'yi-many-')), lib = join(data, 'lib')
const url = `http://127.0.0.1:${server.address().port}/v1`
const env = { AGENT_API_KEY: 'fake', AGENT_MODEL: 'mock', AGENT_BASE_URL: url, LLM_BASE_URL: url, LLM_MODEL: 'mock' }
writeFileSync(join(data, '.env'), `LIBRARY_DIR="${lib}"\n`)
const names = { d1: '甲', d2: '乙', d3: '丙' }
let app = await launch(data, env), page
const errors = []
const ready = async () => { page = await app.firstWindow(); page.setDefaultTimeout(15000); page.on('pageerror', (e) => errors.push(e.message)); await page.setViewportSize({ width: 1380, height: 860 }) }
const row = (id) => page.locator(`[data-doc="${id}"]`)
const until = async (test, what) => { for (let i = 0; i < 150; i++) { if (await test()) return; await page.waitForTimeout(100) } throw new Error('没等到：' + what) }
const state = (id) => page.evaluate((i) => window.yi.scribe.get(i).then((s) => s.state), id)
try {
  await ready()
  const pdf = await app.evaluate(async ({ BrowserWindow }) => {
    const w = new BrowserWindow({ show: false }); await w.loadURL('data:text/html,<p>Probe</p>')
    const b = await w.webContents.printToPDF({}); w.destroy(); return b.toString('base64')
  })
  for (const id of Object.keys(names)) {
    mkdirSync(join(lib, id), { recursive: true })
    writeFileSync(join(lib, id, '00_original.pdf'), Buffer.from(pdf, 'base64'))
    writeFileSync(join(lib, id, 'document.json'), JSON.stringify({ title: '论文' + names[id], stem: id, stage: 'scribe', updated: '2026-01-01T00:00:00Z' }))
  }
  await page.reload(); await row('d3').waitFor()

  // ── 目标改到一半切走：各记各的，回来、退出再开都在；没改过的是自带的 ──
  const goal = page.getByLabel('目标', { exact: true }), rules = page.getByLabel('排版和表格规则')
  const open = async (id) => { await row(id).locator('button').first().click(); await page.locator(`[data-scribe="${id}"]`).getByRole('heading', { name: '给 Agent 定个目标' }).waitFor() }
  await open('d1'); const own = await goal.inputValue(); assert.match(own, /逐字转录/)
  await goal.fill('只抄到附录之前'); await rules.fill('表格从简')
  // 改了模型，开着的这一页马上跟着变，写到一半的目标和光标都不动
  const use = async (agentModel) => { await app.evaluate((_, m) => { process.env.AGENT_MODEL = m }, agentModel); return page.evaluate(async (m) => window.yi.settings.set({ ...(await window.yi.settings.get()), agentModel: m }), agentModel) } // 环境变量比设置优先，一起改
  await page.getByText('这篇从头到尾用 mock，').waitFor(); await goal.focus()
  await use('mock-b'); await page.getByText('这篇从头到尾用 mock-b，').waitFor()
  assert.equal(await goal.inputValue(), '只抄到附录之前'); assert(await goal.evaluate((e) => e === document.activeElement), '焦点还在')
  await use('mock'); await page.getByText('这篇从头到尾用 mock，').waitFor()
  await open('d2'); assert.equal(await goal.inputValue(), own)
  await open('d1'); assert.equal(await goal.inputValue(), '只抄到附录之前'); assert.equal(await rules.inputValue(), '表格从简')
  await page.waitForTimeout(2300); await app.close(); app = await launch(data, env); await ready(); await row('d3').waitFor()
  await row('d1').locator('button').first().click(); await page.getByText('只抄到附录之前').waitFor()

  // ── 一起开始：两篇在做，第三篇排队 ──
  await page.evaluate((all) => Promise.all(Object.entries(all).map(([id, n]) => window.yi.scribe.start(id, `转录。标记${n}`, ''))), names)
  const states = await Promise.all(Object.keys(names).map(state))
  assert.deepEqual([...states].sort(), ['queued', 'running', 'running'])
  const waiting = Object.keys(names)[states.indexOf('queued')], [one, two] = Object.keys(names).filter((id) => id !== waiting)
  await row(waiting).getByText('排队转录').waitFor(); await row(one).getByText('转录中', { exact: true }).waitFor()
  await row(waiting).locator('button').first().click()
  await page.getByRole('status').filter({ hasText: '排队中' }).waitFor()
  await page.getByText('前面有一篇做完就自动开始').waitFor()
  await page.locator('[data-blank]').getByText('轮到这篇后，抄好的稿子会显示在这里').waitFor() // 稿子还空着时说清楚

  // ── 联网各问各的：放行一篇，另一篇仍在等 ──
  const askOf = (id) => page.evaluate((i) => window.yi.scribe.get(i).then((s) => s.ask?.host), id)
  const host = { 甲: 'aa.invalid', 乙: 'bb.invalid', 丙: 'cc.invalid' }
  await until(async () => (await askOf(one)) && (await askOf(two)), '两篇都在问')
  assert.equal(await askOf(one), host[names[one]]); assert.equal(await askOf(two), host[names[two]])
  await page.waitForTimeout(300); await page.screenshot({ path: join(data, 'queue.png') })
  await page.evaluate((id) => window.yi.scribe.answer(id, true), one)
  await until(() => asked[names[one]].length === 2, '放行的接着做')
  assert.equal(await askOf(two), host[names[two]]); assert.equal(asked[names[two]].length, 1)
  assert.equal(asked[names[waiting]].length, 0, '排队的还没开始')
  await page.evaluate((id) => window.yi.scribe.answer(id, false), two)
  await until(() => asked[names[two]].length === 2, '不同意的换个办法')
  assert.match(asked[names[two]][1], /用户不同意访问/); assert(!/用户不同意访问/.test(asked[names[one]][1]))

  // ── 停下一篇，排队的自动开始 ──
  await page.evaluate((id) => window.yi.scribe.stop(id), one)
  await until(async () => (await state(waiting)) === 'running', '排队的自动开始')
  assert.equal(await state(one), 'paused')
  // 再继续那一篇：轮到它排队；排队时也能暂停
  await page.evaluate((id) => window.yi.scribe.resume(id, ''), one); assert.equal(await state(one), 'queued')
  await page.evaluate((id) => window.yi.scribe.stop(id), one); assert.equal(await state(one), 'paused')
  await page.evaluate((id) => window.yi.scribe.resume(id, ''), one); assert.equal(await state(one), 'queued')

  // ── 退出再开：都停在已暂停，不自动跑 ──
  await app.close(); app = await launch(data, env); await ready(); await row('d1').waitFor()
  for (const id of Object.keys(names)) assert.equal(await state(id), 'paused')
  const log = readFileSync(join(data, 'logs', 'main.log'), 'utf8')
  assert.equal(await page.evaluate(() => window.yi.scribe.get('d1').then((s) => s.goal)), '转录。标记甲')
  for (const word of ['标记甲', '只抄到附录', 'aa.invalid', 'bb.invalid']) assert(!log.includes(word), '不该进日志：' + word)
  assert.deepEqual(errors, [])
  console.log('同时转录：通过', data)
} catch (e) { await page?.screenshot({ path: join(data, 'failed.png') }).catch(() => {}); console.error('现场', data); throw e } finally { await app.close().catch(() => {}); server.closeAllConnections(); server.close() }
