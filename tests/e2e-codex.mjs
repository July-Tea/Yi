// 端到端：装了 Codex 才有这个来源，Agent 和翻译都能选；选它自己的模型、看额度，正文真的由它翻译；换成 Claude Code 也翻得了；用的是自己配的接口时，额度一概不显示。两个都是假的，不花额度。
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { launch } from './launch.mjs'

const asked = { codex: [], claude: [] }
let used = 21, quota = false
const translated = (user) => { try { return '译文：' + JSON.parse(user).source_markdown.replace(/[a-z]/gi, '字') } catch { return '当 $\\Delta y = \\alpha k$ 时成立。' } }
const server = createServer(async (req, res) => {
  let body = ''
  for await (const c of req) body += c
  const m = JSON.parse(body)
  if (req.url === '/codex') {
   asked.codex.push(m)
    if (m.tools.length) { // Agent 的测试：先要工具，再念图里的数字（假的念不出）
      return res.end(JSON.stringify(m.messages.some((x) => x.role === 'tool') ? { text: '看不清' } : { calls: [{ name: 'open_card', args: { id: /card-\d+/.exec(m.input[0].text)[0] } }] }))
    }
    return res.end(JSON.stringify(quota ? { quota } : { text: translated(m.input[0].text), used })) }
  asked.claude.push(m)
  res.end(JSON.stringify({ text: translated(m.messages.at(-1).content[0].text) }))
})
await new Promise((r) => server.listen(0, '127.0.0.1', r))
const base = `http://127.0.0.1:${server.address().port}`

const data = mkdtempSync(join(tmpdir(), 'yi-e2e-codex-')), lib = join(data, 'lib')
for (const id of ['d1', 'd2', 'd3']) {
  mkdirSync(join(lib, id), { recursive: true })
  writeFileSync(join(lib, id, 'x_cleaned.md'), Array.from({ length: 12 }, (_, i) => `Household survey paragraph ${i} for ${id}.`).join('\n\n') + '\n')
  writeFileSync(join(lib, id, 'document.json'), JSON.stringify({ title: `Probe ${id}`, stage: 'ready' }))
}
writeFileSync(join(data, '.env'), Object.entries({ LIBRARY_DIR: lib, AGENT_API_KEY: 'fake', AGENT_MODEL: 'mock-pro', AGENT_BASE_URL: 'https://mock.invalid/v1' }).map(([k, v]) => `${k}="${v}"`).join('\n'))

const errors = []
const open = async (codex, more = {}) => {
  const app = await launch(data, { YI_CODEX_BIN: codex, FAKE_CODEX_URL: base + '/codex', YI_CLAUDE_BIN: join(import.meta.dirname, 'fixtures/fake-claude.mjs'), FAKE_CLAUDE_URL: base + '/claude', CLAUDE_CONFIG_DIR: data, ...more })
  const page = await app.firstWindow()
  page.setDefaultTimeout(15000)
  page.on('pageerror', (e) => errors.push(e.message))
  const settings = async () => { await page.click('text=设置'); await page.click('role=tab[name="服务"]') }
  const box = (name) => page.locator('section').filter({ has: page.getByRole('heading', { name }) })
  const options = async (from) => { await from.getByRole('combobox', { name: '来源' }).click(); const all = await page.getByRole('option').allInnerTexts(); await page.keyboard.press('Escape'); return all }
  const pick = async (from, label, name) => { await from.getByRole('combobox', { name: label }).click(); await page.getByRole('option', { name, exact: true }).click() }
  return { app, page, settings, agent: box('Agent 模型'), worker: box('翻译模型'), options, pick }
}
/** 翻一篇，等它结束 */
const run = (page, id) => page.evaluate((id) => new Promise((done, fail) => {
  const off = window.yi.translate.onEvent((e) => { if (e.id === id && e.type === 'end') { off(); done(e) } })
  window.yi.translate.start(id, 'x_cleaned.md').catch(fail)
}), id)

// ── 没装：没有这一项 ──
let ui = await open('/nonexistent/codex')
await ui.settings(); await ui.worker.getByRole('combobox', { name: '来源' }).waitFor(); await ui.page.waitForTimeout(500)
assert.deepEqual(await ui.options(ui.worker), ['自定义', 'Claude Code'])
await ui.app.close()

ui = await open(join(import.meta.dirname, 'fixtures/fake-codex.mjs'))
const { app, page, settings, agent, worker, options, pick } = ui
const shot = (name) => ui.page.screenshot({ path: join(data, name + '.png') })
try {
  // ── 装了：两组都能选；先选上它自己设的模型，看得到额度 ──
  await settings(); await worker.getByRole('combobox', { name: '来源' }).waitFor(); await page.waitForTimeout(800)
  assert.deepEqual(await options(worker), ['自定义', 'Claude Code', 'Codex'])
  assert.deepEqual(await options(agent), ['自定义', 'Claude Code', 'Codex'])
  await pick(worker, '来源', 'Codex')
  const model = worker.getByRole('combobox', { name: '哪个 Codex 模型' })
  assert.equal(await model.innerText(), 'GPT Small')
  await worker.getByText('21%', { exact: true }).waitFor(); await worker.getByText('69%', { exact: true }).waitFor()
  assert.equal(await page.getByText('example.com').count(), 0)
  await pick(worker, 'Codex 模型', 'GPT Top')
  await worker.getByRole('button', { name: '测试' }).click(); await worker.getByText('可以用来翻译。').waitFor()
  await worker.scrollIntoViewIfNeeded(); await page.waitForTimeout(300); await shot('settings')
  await page.getByRole('button', { name: '保存' }).click(); await page.waitForTimeout(400)
  assert.match(readFileSync(join(data, '.env'), 'utf8'), /LLM_CODEX="gpt-top"/)

  // ── 正文由它翻译；额度少了提醒 ──
  asked.codex.length = 0; used = 93
  assert.equal((await run(page, 'd1')).failed, 0)
  assert.equal(asked.codex.length, 12); assert.equal(asked.codex[0].thread.model, 'gpt-top')
  await page.getByText('Codex 的 5 小时额度已用 93%').waitFor(); await shot('low')

  // ── 额度用完：停下，说清楚还剩多少 ──
  quota = true; asked.codex.length = 0
  const end = await run(page, 'd2')
  assert(asked.codex.length <= 3); assert.equal(end.failed + end.left, 12)
  await page.getByText('翻译停下了，还有 12 段没译').waitFor(); await page.getByText('Codex 的 5 小时额度用完了').first().waitFor(); await shot('quota')

  // ── 换成 Claude Code，正文也翻得了 ──
  await settings(); assert.equal(await model.innerText(), 'GPT Top')
  await pick(worker, '来源', 'Claude Code'); await page.getByRole('button', { name: '保存' }).click(); await page.waitForTimeout(400)
  assert.match(readFileSync(join(data, '.env'), 'utf8'), /LLM_CODEX=""/)
  const before = asked.codex.length
  assert.equal((await run(page, 'd3')).failed, 0)
  assert.equal(asked.claude.length, 12); assert.equal(asked.codex.length, before)

  // ── 两边都是自己配的接口：照样能用，额度和重新检测都不出现 ──
  await app.close(); quota = false
  ui = await open(join(import.meta.dirname, 'fixtures/fake-codex.mjs'), { FAKE_CODEX_ACCOUNT: 'own', FAKE_CLAUDE_OWN: '1' })
  await ui.settings(); await ui.worker.getByText('用它自己配的接口').waitFor(); await ui.page.waitForTimeout(500)
  await ui.pick(ui.agent, '来源', 'Codex'); await ui.agent.getByText('用它自己配的接口').waitFor()
  for (const box of [ui.agent, ui.worker]) assert.equal(await box.getByText('已用额度').count() + await box.getByRole('button', { name: '重新检测' }).count(), 0) // 页面别处另有一个「重新检测」
  await ui.agent.getByRole('button', { name: '测试' }).click(); await ui.agent.getByText('模型答的是「看不清」').waitFor() // 工具真的用上了
  await ui.agent.scrollIntoViewIfNeeded(); await ui.page.waitForTimeout(300); await ui.page.screenshot({ path: join(data, 'own.png') })
  await ui.pick(ui.agent, '来源', 'Claude Code')
  assert.equal(await ui.agent.getByRole('combobox', { name: '哪个 Claude' }).innerText(), '默认')

  const log = readFileSync(join(data, 'logs', 'main.log'), 'utf8')
  assert(!log.includes('example.com') && !log.includes('Household'))
  assert.deepEqual(errors, [])
  console.log('Codex：通过', data)
} catch (e) { await shot('failed'); console.error('截图在', data); throw e } finally { await ui.app.close().catch(() => {}); server.close() }
