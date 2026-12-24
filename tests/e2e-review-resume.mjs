// 端到端：复核没做完就停下，再复核时从断点继续，或者从头开始（界面上已经没有入口，直接调接口）。模型是本地假服务。
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { launch } from './launch.mjs'

let money = false
let asked = []
const server = createServer(async (req, res) => {
  let body = ''
  for await (const c of req) body += c
  const { messages, tools = [] } = JSON.parse(body)
  const file = /part-\d+\.md/.exec(JSON.stringify(messages[1] ?? ''))?.[0] ?? 'full.md'
  asked.push(file)
  // 分段改好一处就没额度了；充值以后都做得完
  const edited = messages.some((m) => m.role === 'tool')
  if (!money && (edited || file === 'full.md')) { res.writeHead(402, { 'content-type': 'application/json' }); return res.end('{"error":{"message":"Insufficient Balance"}}') }
  const call = (name, args) => ({ tool_calls: [{ index: 0, id: 'c' + asked.length, type: 'function', function: { name, arguments: JSON.stringify(args) } }] })
  const goal = tools.some((t) => t.function.name === 'update_goal') && messages.at(-1).role !== 'tool'
  const delta = !money && !edited ? call('edit', { path: file, edits: [{ oldText: 'sampel', newText: 'sample' }] }) : goal ? call('update_goal', { status: 'complete' }) : { content: 'ok' }
  res.writeHead(200, { 'content-type': 'text/event-stream' })
  const chunk = (d, r) => `data: ${JSON.stringify({ id: 'x', model: 'mock', choices: [{ index: 0, delta: d, finish_reason: r }] })}\n\n`
  res.end(chunk(delta, null) + chunk({}, delta.tool_calls ? 'tool_calls' : 'stop') + 'data: [DONE]\n\n')
})
await new Promise((r) => server.listen(0, '127.0.0.1', r))
const url = `http://127.0.0.1:${server.address().port}/v1`

const text = 'BT /F1 12 Tf 72 740 Td (This sample paragraph describes the regional household survey in detail.) Tj ET'
const objs = ['<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Count 1 /Kids [4 0 R] >>', '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>', '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents 5 0 R >>', `<< /Length ${text.length} >>\nstream\n${text}\nendstream`]
let pdf = '%PDF-1.4\n'
const at = objs.map((o, i) => { const n = pdf.length; pdf += `${i + 1} 0 obj\n${o}\nendobj\n`; return n })
const xref = pdf.length
pdf += `xref\n0 6\n0000000000 65535 f \n${at.map((n) => String(n).padStart(10, '0') + ' 00000 n \n').join('')}trailer << /Size 6 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`

const data = mkdtempSync(join(tmpdir(), 'yi-review-resume-')), lib = join(data, 'lib'), folder = join(lib, 'd1')
const draft = '# Title\n\nThis sampel paragraph describes the regional household survey in detail.\n'
mkdirSync(folder, { recursive: true })
writeFileSync(join(folder, '00_original.pdf'), pdf)
for (const name of ['x_source.md', 'x_cleaned.md']) writeFileSync(join(folder, name), draft)
writeFileSync(join(folder, 'document.json'), JSON.stringify({ title: 'Resume probe', stage: 'ready' }))
writeFileSync(join(data, '.env'), `LIBRARY_DIR="${lib}"\n`)

const app = await launch(data, { AGENT_API_KEY: 'fake', AGENT_MODEL: 'mock', AGENT_BASE_URL: url })
const page = await app.firstWindow()
page.setDefaultTimeout(15000)
const errors = []
page.on('pageerror', (e) => errors.push(e.message))
const read = (name) => readFileSync(join(folder, name), 'utf8')
const again = (fresh = false) => page.evaluate((f) => window.yi.convert.review('d1', f), fresh)
const settled = async () => { for (let i = 0; i < 100; i++) { const m = JSON.parse(read('document.json')); if (m.stage === 'ready' && !m.reviewing && asked.length) return m; await page.waitForTimeout(150) } throw new Error('复核没有停下来') }

try {
  // 没有进度时不问，直接开始
  await again()
  const first = await settled()
  assert.equal(first.reviewLeft, '第 1 部分和终审没做完，还差 1 页')
  assert.match(read('x_cleaned.md'), /sample paragraph/, '停下前改好的已经进了稿子')
  assert.equal(read('x_cleaned.md.bak'), draft)
  assert(existsSync(join(folder, 'review-pending.json')))

  // 从断点继续，又停一次：进度和最早的备份都在
  asked = []
  await again()
  await settled(); assert(asked.includes('part-01.md')); assert.equal(read('x_cleaned.md.bak'), draft)

  // 从头开始：上次的进度清掉，在现在的稿子上重做一遍
  money = true; asked = []
  await again(true)
  const last = await settled()
  assert.equal(last.reviewIncomplete, false); assert.equal(last.reviewLeft, undefined)
  assert(asked.includes('part-01.md') && asked.includes('full.md'))
  assert(!existsSync(join(folder, '.pi-review')) && !existsSync(join(folder, 'review-pending.json')))
  assert.match(readFileSync(join(folder, 'debug.log'), 'utf8'), /重新复核（从头开始）/)
  assert.deepEqual(errors, [])
  console.log('断点继续：通过', data)
} catch (e) {
  await page.screenshot({ path: join(data, 'failed.png') }).catch(() => {})
  console.error('现场：' + data, errors)
  throw e
} finally { await app.close(); server.closeAllConnections(); server.close() }
