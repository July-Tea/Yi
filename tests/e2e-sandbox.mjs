// 端到端：「研究」在沙箱里动手：命令联网先问、看 PDF、把图裁下来写进笔记；「修改」没有这些工具。沙箱和 PDF 渲染都是真的。LIVE=1 从 arXiv 真的下载。
import { launch } from './launch.mjs'
import { createServer } from 'node:http'
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import assert from 'node:assert/strict'

const data = mkdtempSync(join(tmpdir(), 'yi-sandbox-'))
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
// 文档库放在用户目录里和平时一样：沙箱读不到用户目录，只有工作文件夹例外
const app = await launch(data, { LIBRARY_DIR: join(data, 'lib'), LLM_API_KEY: 'fake', LLM_MODEL: 'mock', LLM_BASE_URL: url, AGENT_API_KEY: 'fake', AGENT_MODEL: 'mock', AGENT_BASE_URL: url })
const page = await app.firstWindow()
page.setDefaultTimeout(8000)
const errors = []
page.on('pageerror', (e) => errors.push(e.message))
const panel = page.locator('aside[aria-label="右侧面板"]')
const ask = panel.getByRole('alertdialog', { name: '联网请求' })
const say = async (text) => { await panel.locator('textarea').fill(text); await page.keyboard.press('Enter') }
const answered = () => panel.getByRole('button', { name: '复制回答' }).last().waitFor({ timeout: 30000 })
const results = () => seen.at(-1).messages.filter((m) => m.role === 'tool').map((m) => JSON.stringify(m.content))
const tools = () => seen.at(-1).tools.map((t) => t.function.name)
const live = !!process.env.LIVE

try {
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1500, 860))
  await page.locator('[data-doc="doc1"] button').click()
  await page.getByRole('tab', { name: '预览' }).click()
  await page.waitForSelector('.reading-column .reading h1')
  if (!(await panel.waitFor({ timeout: 1500 }).then(() => true, () => false))) await page.locator('button[aria-label="右侧面板"]').click()
  await panel.getByRole('tab', { name: '研究' }).click()

  const host = live ? 'arxiv.org' : 'a.invalid'
  const get = live ? 'curl -sSL -o ext.pdf https://arxiv.org/pdf/1706.03762' : `curl -sS -m 5 http://${host}/x.pdf; cp paper.pdf ext.pdf`
  script = [
    call('bash', { command: get }),
    call('open_file', { path: 'ext.pdf', page: 1 }),
    call('save_figure', { path: 'ext.pdf', page: 1, x: 0, y: 0, width: 1, height: 0.5 }),
    call('write_notes', { text: '附录图 A1\n\n![](assets/note-1.png)' }),
    { content: '图已经截进笔记。' }
  ]
  await say('把附录首页的图截进笔记')
  await ask.getByText(`允许访问 ${host} 吗？`).waitFor()
  await page.screenshot({ path: join(shots, 'sandbox-ask.png') })
  await ask.getByRole('button', { name: live ? '允许' : '不允许', exact: true }).click()
  await answered()
  assert.equal(await ask.count(), 0)
  assert(tools().includes('bash') && tools().includes('save_figure'))
  assert(results().some((r) => r.includes('image_url') || r.includes('PDF 第 1 页')), results().join('\n'))
  assert.equal(readFileSync(join(folder, 'assets', 'note-1.png')).subarray(1, 4).toString(), 'PNG', results().join('\n'))
  assert.match(readFileSync(join(folder, 'yi-notes.md'), 'utf8'), /!\[\]\(assets\/note-1\.png\)/)
  await page.screenshot({ path: join(shots, 'sandbox-done.png') })

  // ── 提权：先看到命令和理由，点头才在沙箱外跑 ──
  const outside = join(data, 'outside.txt')
  writeFileSync(outside, 'OUTSIDE-FILE')
  script = [call('bash', { command: `cat '${outside}'`, outside: true, reason: '读你指定的本机文件' }), { content: '读到了。' }]
  await say('读一下那个文件')
  const raise = panel.getByRole('alertdialog', { name: '提权请求' })
  await raise.getByText('读你指定的本机文件').waitFor()
  await page.screenshot({ path: join(shots, 'sandbox-outside.png') })
  assert(!results().some((r) => r.includes('OUTSIDE-FILE')))
  await raise.getByRole('button', { name: '允许', exact: true }).click()
  await answered()
  await page.waitForTimeout(200)
  assert(results().some((r) => r.includes('OUTSIDE-FILE')), results().join('\n'))

  // ── 「修改」没有沙箱 ──
  await panel.getByRole('tab', { name: '修改' }).click()
  script = [{ content: '好。' }]
  const before = seen.length
  await say('你好')
  for (let i = 0; i < 100 && seen.length === before; i++) await page.waitForTimeout(50)
  assert(seen.length > before)
  assert(!tools().includes('bash') && !tools().includes('save_figure'))
  assert.deepEqual(errors, [])
  console.log('sandbox：通过')
} catch (e) {
  console.error(results().join('\n').slice(-1500))
  await page.screenshot({ path: join(shots, 'sandbox-fail.png') }).catch(() => {})
  console.error(results?.().join('\n'))
  throw e
} finally {
  await app.close()
  server.close()
}
