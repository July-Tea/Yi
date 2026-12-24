// 端到端：复核一开始，程序先把误认成表格的图换回原页截图，Agent 拿到的就是换好的；真表格不动。
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { launch } from './launch.mjs'

const asked = []
const server = createServer(async (req, res) => {
  let body = ''
  for await (const c of req) body += c
  const { messages, tools = [], stream } = JSON.parse(body)
  if (!stream) { res.writeHead(200, { 'content-type': 'application/json' }); return res.end(JSON.stringify({ choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: '看不清' } }] })) }
  asked.push(messages)
  const file = /(part|table)-\d+\.md/.exec(JSON.stringify(messages[1] ?? ''))?.[0] ?? 'full.md'
  const last = messages.at(-1).role === 'tool'
  const call = (name, args) => ({ tool_calls: [{ index: 0, id: 'c' + asked.length, type: 'function', function: { name, arguments: JSON.stringify(args) } }] })
  const delta = !last ? call('read', { path: file }) : file === 'full.md' && !JSON.stringify(messages).includes('complete') ? call('update_goal', { status: 'complete' }) : { content: 'ok' }
  res.writeHead(200, { 'content-type': 'text/event-stream' })
  const chunk = (d, r) => `data: ${JSON.stringify({ id: 'x', model: 'mock', choices: [{ index: 0, delta: d, finish_reason: r }] })}\n\n`
  res.end(chunk(delta, null) + chunk({}, delta.tool_calls ? 'tool_calls' : 'stop') + 'data: [DONE]\n\n')
})
await new Promise((r) => server.listen(0, '127.0.0.1', r))
const data = mkdtempSync(join(tmpdir(), 'yi-review-figures-')), folder = join(data, 'lib', 'd1')
mkdirSync(folder, { recursive: true })
const words = 'The sample covers every branch that reported monthly headcount during the whole study period without gaps.'
const caption = 'Figure 1: Headcount by month for all reporting branches in the sample.'
const fake = '| 1.1 | | | | |\n|---|---|---|---|---|\n| 1.0 | | | | |\n| 0.9 | | | | |\n| 0.8 | | | | |\n| | 2021 | 2022 | 2023 | 2024 |\n| | | Date | | |'
const real = '| Branch | Staff |\n|---|---|\n| North | 412 |\n| South | 388 |'
const draft = ['# Second', words, fake, '> ' + caption, '> Table 1: Staff by branch', real].join('\n\n') + '\n'
for (const n of ['x_source.md', 'x_cleaned.md']) writeFileSync(join(folder, n), draft)
writeFileSync(join(folder, 'document.json'), JSON.stringify({ title: 'Figure probe', stage: 'ready' }))
writeFileSync(join(data, '.env'), `LIBRARY_DIR="${join(data, 'lib')}"\n`)
const app = await launch(data, { AGENT_API_KEY: 'fake', AGENT_MODEL: 'mock', AGENT_BASE_URL: `http://127.0.0.1:${server.address().port}/v1` })
const page = await app.firstWindow()
page.setDefaultTimeout(15000)
try {
  const bars = [60, 90, 120, 150].map((h, i) => `<rect x="${90 + i * 90}" y="${200 - h}" width="40" height="${h}" fill="#47a"/><text x="${92 + i * 90}" y="220">${2021 + i}</text>`).join('')
  const ticks = [0.8, 0.9, 1.0, 1.1].map((v, i) => `<text x="40" y="${200 - i * 50}">${v.toFixed(1)}</text>`).join('')
  const pdf = await app.evaluate(async ({ BrowserWindow }, html) => {
    const w = new BrowserWindow({ show: false }); await w.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html))
    const b = await w.webContents.printToPDF({}); w.destroy(); return b.toString('base64')
  }, `<body style="font:14px Georgia"><p>${words}</p><svg width="480" height="250" font-size="11">${bars}${ticks}<text x="220" y="240">Date</text></svg><p>${caption}</p><p>Table 1: Staff by branch</p><table><tr><td>Branch</td><td>Staff</td></tr><tr><td>North</td><td>412</td></tr><tr><td>South</td><td>388</td></tr></table>`)
  writeFileSync(join(folder, '00_original.pdf'), Buffer.from(pdf, 'base64'))
  await page.reload()
  await page.evaluate(() => window.yi.convert.review('d1'))
  const meta = () => JSON.parse(readFileSync(join(folder, 'document.json'), 'utf8'))
  for (let i = 0; i < 150 && !(asked.length && meta().stage === 'ready' && !meta().reviewing); i++) await page.waitForTimeout(150)
  const text = readFileSync(join(folder, 'x_cleaned.md'), 'utf8')
  assert.match(text, /!\[[^\]]*\]\(assets\/pdf-p1-1\.png\)/); assert(!text.includes('| 2021')); assert(text.includes(caption)); assert(text.includes('| North | 412 |'))
  assert.deepEqual(readdirSync(join(folder, 'assets')), ['pdf-p1-1.png'], '用上的截图留着')
  const first = asked.find((m) => m.at(-1).role === 'tool' && JSON.stringify(m[1]).includes('part-01.md'))
  assert.match(JSON.stringify(first.at(-1)), /pdf-p1-1\.png/, 'Agent 一上来看到的就是换好的')
  console.log('复核前换回原图：通过', data)
} finally { await app.close(); server.close() }
