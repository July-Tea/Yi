// 端到端：检测到 Claude Code 才出现，看得到额度，快用完时提醒。claude 是假的，不花额度。
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { launch } from './launch.mjs'

let used = 0.1
const server = createServer(async (req, res) => {
  let body = ''
  for await (const c of req) body += c
  res.end(JSON.stringify({ text: '好了', used }))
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
  // ── 装了：Agent 和翻译各能换来源；换到 Claude Code 就选模型、看额度 ──
  await settings()
  const box = page.locator('section').filter({ has: page.getByRole('heading', { name: 'Agent 模型' }) })
  const worker = page.locator('section').filter({ has: page.getByRole('heading', { name: '翻译模型' }) })
  const pick = async (from, label, name) => { await from.getByRole('combobox', { name: label }).click(); await page.getByRole('option', { name }).click() }
  await box.getByRole('combobox', { name: '来源' }).waitFor(); await box.scrollIntoViewIfNeeded(); await page.waitForTimeout(300); await shot('custom')
  await pick(box, '来源', 'Claude Code')
  assert.equal(await box.locator('#agentKey').count(), 0)
  assert.equal(await box.getByRole('combobox', { name: '哪个 Claude' }).innerText(), 'Opus')
  await box.getByText('21%', { exact: true }).waitFor(); await box.getByText('69%', { exact: true }).waitFor()
  assert.equal(await page.getByText('example.com').count(), 0)
  await box.scrollIntoViewIfNeeded(); await page.waitForTimeout(300); await shot('settings')
  await pick(worker, '来源', 'Claude Code'); await worker.getByText('每多用 1% 提醒一次').waitFor()
  await worker.scrollIntoViewIfNeeded(); await page.waitForTimeout(300); await shot('settings-worker')
  await pick(worker, '来源', '自定义'); await worker.locator('#apiKey').waitFor()
  await page.getByRole('button', { name: '保存' }).click()
  await page.getByRole('dialog').waitFor({ state: 'detached' })

  // ── 重开设置还是它；翻译用着、额度少了会提醒 ──
  await settings()
  assert.equal(await box.getByRole('combobox', { name: '哪个 Claude' }).innerText(), 'Opus')
  used = 0.93
  await pick(worker, '来源', 'Claude Code'); await worker.getByRole('combobox', { name: '哪个 Claude' }).filter({ hasText: 'Sonnet' }).waitFor() // 不切过去会用到真接口
  await worker.locator('[data-model-test=worker]').getByRole('button', { name: '测试' }).click()
  await page.getByText('Claude Code 的 5 小时额度已用 93%').waitFor(); await shot('low')
  const log = readFileSync(join(data, 'logs', 'main.log'), 'utf8')
  assert(!log.includes('example.com') && !log.includes('household'))
  assert.deepEqual(errors, [])
  console.log('Claude Code：通过', data)
} catch (e) { await shot('failed'); console.error('截图在', data); throw e } finally { await app.close(); server.close() }
