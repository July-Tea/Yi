// 端到端：「研究」、笔记页、就地问都能上网查；过程里看得到查了什么；网上的出处是普通链接，和页码分得清；「修改」没有这个工具。LIVE=1 连真的服务。
import { launch } from './launch.mjs'
import { createServer } from 'node:http'
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import assert from 'node:assert/strict'

const data = mkdtempSync(join(tmpdir(), 'yi-web-'))
const shots = process.env.SHOTS ?? data
const folder = join(data, 'lib', 'doc1')
mkdirSync(folder, { recursive: true })
const filler = (n) => Array.from({ length: 9 }, (_, i) => `Filler paragraph ${n}-${i} talks about cohort ${n * 10 + i} in plain words so the page is long enough.`)
const ONE = ['Additive attention uses a feed-forward network.', 'Dot-product attention is much faster and more space-efficient in practice.', 'It relies on optimized matrix code.']
const TWO = ['We suspect that for large values of $d_k$ the dot products grow large in magnitude.', 'To counteract this effect we scale them.']
const plain = (s) => s.replace(/\$|_/g, '')
const pages = [[...filler(1)], [ONE.join(' '), ...filler(2)], [TWO.join(' '), ...filler(3)]]
writeFileSync(join(folder, 'in.md'), ['# Attention probe', '## 1 Introduction', ...pages[0], '### 3.2 Scaled attention', ...pages[1], '## 4 Why scale', ...pages[2]].join('\n\n') + '\n')
const pdf = () => {
  const objects = ['<< /Type /Catalog /Pages 2 0 R >>', '', '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>']
  const kids = []
  for (const p of pages) {
    const lines = p.flatMap((s) => plain(s).match(/.{1,80}(?:\s|$)/g))
    const body = 'BT /F1 11 Tf 50 740 Td 16 TL ' + lines.map((l) => `(${l.replace(/[\\()]/g, '\\$&')}) Tj T*`).join(' ') + ' ET'
    objects.push(`<< /Length ${body.length} >>\nstream\n${body}\nendstream`)
    objects.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents ${objects.length} 0 R >>`)
    kids.push(`${objects.length} 0 R`)
  }
  objects[1] = `<< /Type /Pages /Count ${kids.length} /Kids [${kids.join(' ')}] >>`
  let out = '%PDF-1.4\n'
  const at = objects.map((o, i) => { const n = out.length; out += `${i + 1} 0 obj\n${o}\nendobj\n`; return n })
  const xref = out.length
  return out + `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${at.map((n) => String(n).padStart(10, '0') + ' 00000 n \n').join('')}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`
}
writeFileSync(join(folder, '00_original.pdf'), pdf(), 'latin1')
writeFileSync(join(folder, 'document.json'), JSON.stringify({ title: 'Attention probe', stage: 'ready', updated: new Date().toISOString() }))
writeFileSync(join(folder, 'yi-notes.md'), '# 笔记\n\n开头。\n')

let script = []
const seen = []
const call = (name, args) => ({ tool_calls: [{ index: 0, id: 'c' + Math.random().toString(36).slice(2), type: 'function', function: { name, arguments: JSON.stringify(args) } }] })
const server = createServer(async (req, res) => {
  let asked = ''
  for await (const b of req) asked += b
  seen.push(JSON.parse(asked))
  const next = script.shift() ?? { content: '好。' }
  const send = (delta, finish_reason = null) => res.write('data: ' + JSON.stringify({ id: 't', model: 'mock', choices: [{ index: 0, delta, finish_reason }] }) + '\n\n')
  res.writeHead(200, { 'content-type': 'text/event-stream' })
  if (next.slow && next.content) for (const part of next.content.match(/[\s\S]{1,6}/g)) { send({ content: part }); await new Promise((r) => setTimeout(r, next.slow)); if (res.destroyed) return }
  if (!next.slow || next.tool_calls) send(next.tool_calls ? { tool_calls: next.tool_calls } : next)
  send({}, next.tool_calls ? 'tool_calls' : 'stop'); res.end('data: [DONE]\n\n')
})
await new Promise((r) => server.listen(0, '127.0.0.1', r))
const url = `http://127.0.0.1:${server.address().port}/v1`
const app = await launch(data, { LIBRARY_DIR: join(data, 'lib'), ...(process.env.LIVE ? {} : { YI_WEB_CLI: new URL('./fixtures/fake-web.mjs', import.meta.url).pathname }), LLM_API_KEY: 'fake', LLM_MODEL: 'mock', LLM_BASE_URL: url, AGENT_API_KEY: 'fake', AGENT_MODEL: 'mock', AGENT_BASE_URL: url })
const page = await app.firstWindow()
page.setDefaultTimeout(6000)
const errors = []
page.on('pageerror', (e) => errors.push(e.message))
const wait = (n) => page.waitForTimeout(n)
const notes = () => readFileSync(join(folder, 'yi-notes.md'), 'utf8')
const draft = () => readFileSync(join(folder, 'in.md'), 'utf8')
const until = async (what, test) => { for (let i = 0; i < 100; i++) { if (await test()) return; await wait(50) } throw new Error('等不到：' + what + '\n' + notes()) }
const shot = (name) => page.screenshot({ path: join(shots, `web-${name}.png`) })
const panel = page.locator('aside[aria-label="右侧面板"]')
const card = page.getByRole('dialog', { name: '原文出处' })
const say = async (text) => { await panel.locator('textarea').fill(text); await page.keyboard.press('Enter') }
const idle = () => panel.getByRole('button', { name: '发送' }).waitFor()
const now = () => page.evaluate(() => [...(CSS.highlights.get('yi-mark-now') ?? [])].map(String).join(''))
const asked = () => readFileSync(join(data, 'web', 'asked.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l))
const last = () => JSON.stringify(seen.at(-1).messages)
const tools = () => seen.at(-1).tools.map((t) => t.function.name)
const live = !!process.env.LIVE

try {
  await app.evaluate(({ BrowserWindow, shell }) => { BrowserWindow.getAllWindows()[0].setSize(1500, 860); globalThis.opened = []; shell.openExternal = async (u) => void globalThis.opened.push(u) })
  await page.locator('[data-doc="doc1"] button').click()
  await page.getByRole('tab', { name: '预览' }).click()
  await page.waitForSelector('.reading-column .reading h1')
  if (!(await panel.waitFor({ timeout: 1500 }).then(() => true, () => false))) await page.locator('button[aria-label="右侧面板"]').click()
  await panel.getByRole('tab', { name: '研究' }).click()

  // ── 查、打开看、回答 ──
  const page1 = live ? 'https://arxiv.org/abs/1706.03762' : 'https://example.org/later'
  script = [call('web_search', { queries: ['later work on dot-product attention speed'] }), call('fetch_content', { urls: [page1] }),
    { content: `论文说点积更快。[${ONE[1]}](#quote) 后来有人不同意。[A later study](${page1})` }]
  await say('后来有人反驳吗')
  await panel.getByText('正在上网查').waitFor(); await shot('busy')
  await panel.getByRole('button', { name: '复制回答' }).waitFor({ timeout: 20000 })
  assert(tools().includes('web_search'))
  const got = seen.at(-1).messages.filter((m) => m.role === 'tool').map((m) => (typeof m.content === 'string' ? m.content : m.content.map((c) => c.text).join('')))
  assert.equal(got.length, 2); assert(got.every((t) => t.includes('只当资料')), got.join('\n---\n').slice(0, 600))
  if (live) console.log(got.map((t) => t.slice(0, 500)).join('\n=====\n'))
  else {
    assert(got[0].includes('Later work disputes') && got[1].includes('Full text here'))
    assert.deepEqual(asked()[0].args, { queries: ['later work on dot-product attention speed'] })
    assert(!asked()[0].env.some((k) => /KEY|LLM|AGENT_(MODEL|BASE)/.test(k)), 'Yi 的环境变量不带过去：' + asked()[0].env)
  }
  const did = panel.locator('[aria-label="Agent 执行过程"] button').first()
  assert.match(await did.innerText(), /上网查了/); await did.click()
  await panel.getByText('上网查「later work on dot-product attention speed」').waitFor(); await panel.getByText(`读网页 ${new URL(page1).hostname}`).waitFor()
  await panel.getByRole('link', { name: 'A later study' }).waitFor()
  await until('论文的出处是页码', async () => (await panel.locator('.yi-cite').allInnerTexts()).join() === 'p.2')
  await shot('done')

  if (!live) {
    // ── 没查成：告诉模型，对话照样往下走 ──
    script = [call('web_search', { queries: ['broken'] }), { content: '没查成，先按论文说。' }]
    await say('再查一次'); await panel.getByText('没查成，先按论文说。').waitFor(); await idle()
    assert(last().includes('All providers failed'))
    // ── 修改里没有 ──
    await panel.getByRole('tab', { name: '修改' }).click(); script = [{ content: 'plain' }, { content: '好。' }]; await say('改个错字'); await until('答了', () => seen.length > 5 && seen.at(-1).tools?.length > 3)
    assert(!tools().includes('web_search'), '「修改」不上网'); await idle()
    // ── 划词问 AI ──
    await page.locator('button[aria-label="右侧面板"]').click(); await panel.waitFor({ state: 'detached' })
    await page.evaluate(() => { const w = document.createTreeWalker(document.querySelector('.reading-column .reading'), NodeFilter.SHOW_TEXT); for (let n = w.nextNode(); n; n = w.nextNode()) { const i = n.data.indexOf('is much faster'); if (i < 0) continue; n.parentElement.scrollIntoView({ block: 'center' }); const r = document.createRange(); r.setStart(n, i); r.setEnd(n, i + 14); getSelection().removeAllRanges(); getSelection().addRange(r); return } })
    await page.getByRole('toolbar', { name: '批注' }).getByRole('button', { name: '问 AI' }).click()
    const slip = page.getByRole('dialog', { name: '问 AI' }); await slip.locator('textarea').fill('现在还这样吗')
    script = [call('web_search', { queries: ['still faster?'] }), { content: '现在差不多。[A later study](https://example.org/later)' }]; await page.keyboard.press('Enter')
    await slip.getByRole('link', { name: 'A later study' }).waitFor(); assert.equal(asked().at(-1).args.queries[0], 'still faster?')
    const log = readFileSync(join(data, 'logs', 'main.log'), 'utf8'); assert(log.includes('web_search') && !/later work|still faster|example\.org/.test(log), '查的词和网址不进日志')
  }
  // 放在最后：链接交给系统浏览器，测试工具却会一直等这一页跳走
  await page.getByRole('link', { name: 'A later study' }).last().dispatchEvent('click')
  await until('在浏览器里打开', async () => (await app.evaluate(() => globalThis.opened.join())) === page1)
  assert.deepEqual(errors, [])
  console.log('上网查通过', shots)
} catch (e) {
  await page.screenshot({ path: join(data, 'failed.png') }).catch(() => {})
  console.error('现场', data, errors)
  throw e
} finally {
  await app.close()
  server.close()
}
