// 端到端：检测到 Claude Code 才出现，看得到额度；正在做的不受改设置影响，之后开始的才用它。claude 是假的，不花额度。
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { launch } from './launch.mjs'

/** 接口模型：第一步改好一处，第二步一直不回，等着被换掉；放行后才答 */
let release, slow = 0, used = 0.1
const held = new Promise((r) => (release = r))
const local = []
const server = createServer(async (req, res) => {
  let body = ''
  for await (const c of req) body += c
  const { messages, tools = [] } = JSON.parse(body)
  if (!req.url.startsWith('/v1')) {
    local.push(messages); if (local.length === 1) await new Promise((r) => setTimeout(r, 1500)) // 停一下，看得清进度页
    const goal = tools.some((t) => t.name === 'update_goal') && messages.at(-1).role !== 'tool'
    return res.end(JSON.stringify(goal ? { calls: [{ name: 'update_goal', args: { status: 'complete' } }] } : { text: '好了', used }))
  }
  const edited = messages.some((m) => m.role === 'tool')
  if (edited) { slow++; await held }
  const file = /part-\d+\.md/.exec(JSON.stringify(messages[1] ?? ''))?.[0] ?? 'full.md'
  const call = (name, args) => ({ tool_calls: [{ index: 0, id: 'c1', type: 'function', function: { name, arguments: JSON.stringify(args) } }] })
  const delta = edited ? call('edit', { path: file, edits: [{ oldText: 'regionnal', newText: 'regional' }] }) : call('edit', { path: file, edits: [{ oldText: 'sampel', newText: 'sample' }] })
  res.writeHead(200, { 'content-type': 'text/event-stream' })
  const chunk = (d, r) => `data: ${JSON.stringify({ id: 'x', model: 'mock', choices: [{ index: 0, delta: d, finish_reason: r }] })}\n\n`
  res.end(chunk(delta, null) + chunk({}, 'tool_calls') + 'data: [DONE]\n\n')
})
await new Promise((r) => server.listen(0, '127.0.0.1', r))
const base = `http://127.0.0.1:${server.address().port}`

const text = 'BT /F1 12 Tf 72 740 Td (This sample paragraph describes the regional household survey in detail.) Tj ET'
const objs = ['<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Count 1 /Kids [4 0 R] >>', '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>', '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents 5 0 R >>', `<< /Length ${text.length} >>\nstream\n${text}\nendstream`]
let pdf = '%PDF-1.4\n'
const at = objs.map((o, i) => { const n = pdf.length; pdf += `${i + 1} 0 obj\n${o}\nendobj\n`; return n })
const xref = pdf.length
pdf += `xref\n0 6\n0000000000 65535 f \n${at.map((n) => String(n).padStart(10, '0') + ' 00000 n \n').join('')}trailer << /Size 6 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`

const data = mkdtempSync(join(tmpdir(), 'yi-e2e-claude-')), lib = join(data, 'lib'), folder = join(lib, 'd1')
mkdirSync(folder, { recursive: true })
writeFileSync(join(folder, '00_original.pdf'), pdf)
for (const name of ['x_source.md', 'x_cleaned.md']) writeFileSync(join(folder, name), '# Title\n\nThis sampel paragraph describes the regionnal household survey in detail.\n')
writeFileSync(join(folder, 'document.json'), JSON.stringify({ title: 'Claude probe', stage: 'ready' }))
writeFileSync(join(data, '.env'), Object.entries({ LIBRARY_DIR: lib, AGENT_API_KEY: 'fake', AGENT_MODEL: 'mock-pro', AGENT_BASE_URL: base + '/v1', LLM_BASE_URL: base + '/v1', LLM_MODEL: 'mock-worker', LLM_API_KEY: 'fake' }).map(([k, v]) => `${k}="${v}"`).join('\n'))

const errors = []
const open = async (bin) => {
  const app = await launch(data, { YI_CLAUDE_BIN: bin, FAKE_CLAUDE_URL: base + '/local' })
  const page = await app.firstWindow()
  page.setDefaultTimeout(15000)
  page.on('pageerror', (e) => errors.push(e.message))
  const settings = async () => { await page.click('text=设置'); await page.click('role=tab[name="服务"]') }
  return { app, page, settings }
}

// ── 没装：一点痕迹都没有 ──
let { app, page, settings } = await open('/nonexistent/claude')
await settings(); await page.locator('[data-model-test=worker]').waitFor(); await page.waitForTimeout(600)
assert.equal(await page.getByRole('heading', { name: 'Claude Code' }).count(), 0)
await app.close()

;({ app, page, settings } = await open(join(import.meta.dirname, 'fixtures/fake-claude.mjs')))
const shot = (name) => page.screenshot({ path: join(data, name + '.png') })
try {
  // ── 复核做到一半 ──
  await page.locator('[data-doc="d1"]').click()
  await page.evaluate(() => window.yi.convert.review('d1'))
  await page.locator('[data-using]').filter({ hasText: 'mock-pro' }).waitFor()
  while (!slow) await page.waitForTimeout(100)

  // ── 装了：Agent 和清洗与翻译各能换来源；换到 Claude Code 就选模型、看额度 ──
  await settings()
  const box = page.locator('section').filter({ has: page.getByRole('heading', { name: 'Agent 模型' }) })
  const worker = page.locator('section').filter({ has: page.getByRole('heading', { name: '翻译模型' }) })
  const pick = async (from, label, name) => { await from.getByRole('combobox', { name: label }).click(); await page.getByRole('option', { name }).click() }
  await box.getByRole('combobox', { name: '来源' }).waitFor(); await box.scrollIntoViewIfNeeded(); await page.waitForTimeout(300); await shot('custom')
  await pick(box, '来源', 'Claude Code')
  assert.equal(await box.locator('#agentKey').count(), 0)
  assert.equal(await box.getByRole('combobox', { name: '哪个 Claude' }).innerText(), 'Opus')
  await box.getByText('剩 79%').waitFor(); await box.getByText('剩 31%').waitFor()
  assert.equal(await page.getByText('example.com').count(), 0)
  await box.scrollIntoViewIfNeeded(); await page.waitForTimeout(300); await shot('settings')
  await pick(worker, '来源', 'Claude Code'); await worker.getByText('每少 1% 提醒一次').waitFor()
  await worker.scrollIntoViewIfNeeded(); await page.waitForTimeout(300); await shot('settings-worker')
  await pick(worker, '来源', '自定义'); await worker.locator('#apiKey').waitFor()
  await page.getByRole('button', { name: '保存' }).click()

  // ── 有在做的不问也不换：用原来的做完；之后开始的才用新的 ──
  await page.getByText('正在处理的 1 篇仍用原来的模型做完').waitFor(); await shot('saved')
  assert.equal(await page.getByRole('alertdialog').count(), 0)
  const meta = () => JSON.parse(readFileSync(join(folder, 'document.json'), 'utf8'))
  await page.waitForTimeout(500); assert.equal(local.length, 0, '中途没有换过去')
  await page.evaluate(() => window.yi.convert.cancel('d1')); release()
  for (let i = 0; i < 100 && meta().reviewing; i++) await page.waitForTimeout(100)
  assert.equal(local.length, 0)
  await page.evaluate(() => window.yi.convert.review('d1', true))
  await page.locator('[data-using]').filter({ hasText: 'Claude Code（Opus）' }).waitFor()
  await page.locator('[data-left]').waitFor()
  const left = await page.locator('[data-left]').innerText(); await shot('using')
  assert.match(left, /5 小时剩 \d+%[\s\S]*每周剩 \d+%/, '看得到剩余额度')
  for (let i = 0; i < 100 && meta().reviewing; i++) await page.waitForTimeout(100)
  assert(local.length >= 1, '之后开始的由 Claude Code 做')

  // ── 重开设置还是它；清洗和翻译用着、额度少了会提醒 ──
  await settings()
  assert.equal(await box.getByRole('combobox', { name: '哪个 Claude' }).innerText(), 'Opus')
  used = 0.93
  await pick(worker, '来源', 'Claude Code'); await worker.getByRole('combobox', { name: '哪个 Claude' }).filter({ hasText: 'Sonnet' }).waitFor() // 不切过去会用到真接口
  await worker.locator('[data-model-test=worker]').getByRole('button', { name: '测试' }).click()
  await page.getByText('Claude Code 的 5 小时额度只剩 7%').waitFor(); await shot('low')
  const log = readFileSync(join(data, 'logs', 'main.log'), 'utf8')
  assert(!log.includes('example.com') && !log.includes('household'))
  assert.deepEqual(errors, [])
  console.log('Claude Code：通过', data)
} catch (e) { await shot('failed'); console.error('截图在', data); throw e } finally { release(); await app.close(); server.close() }
