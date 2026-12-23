import { launch } from './launch.mjs'
import { createServer } from 'node:http'
import { mkdirSync, mkdtempSync, writeFileSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { deflateSync, crc32 } from 'node:zlib'
import assert from 'node:assert/strict'

// 端到端：复核把原页上并排的图排回去。PDF 当场生成（三张图并排、一张单独），模型是本机假服务。
const REVIEW = [
  [['view_page', { n: 1 }], ['check', {}]],
  [['task_plan', { title: '复核', objective: '核对稿件', acceptance_criteria: ['校验通过'], initial_steps: ['校验候选稿'] }]],
  [['task_evidence', { task_id: 'T1', type: 'review', level: 'static_read', summary: 'check 返回通过', passed: 'true', references: ['check'], criterion_ids: ['T1-AC1'], step_ids: ['T1-S1'], quality: { source: 'check', reproducible: true, verifier: 'tool', command: 'check', artifactRefs: ['check'], observedOutput: '通过' } }]],
  [['task_update', { task_id: 'T1', step_id: 'T1-S1', step_status: 'done', step_evidence_ids: ['E1'] }]],
  [['task_complete', { task_id: 'T1', summary: '复核完成', evidence_ids: ['E1'], criterion_results: [{ criterionId: 'T1-AC1', status: 'satisfied', evidenceIds: ['E1'] }] }]],
  [['update_goal', { status: 'complete' }]]
]
const sure = (value) => ({ value, confidence: 1 })
const JUDGMENTS = {
  submit_plan_semantic_assessment: { steps: [{ index: 0, specific: sure(true), actionCount: sure('one'), outputCount: sure('one'), verificationCount: sure('one'), hiddenSubtasks: sure(false) }] },
  submit_evidence_semantic_assessment: { decision: 'supported', confidence: 1, issues: [] }
}
const D = mkdtempSync(join(tmpdir(), 'yi-rev-')); const F = join(D, 'lib', 'doc1'); mkdirSync(join(F, 'assets'), { recursive: true })
const png = (w, h) => { const chunk = (t, d) => { const b = Buffer.concat([Buffer.from(t), d]); const o = Buffer.alloc(8 + d.length + 4); o.writeUInt32BE(d.length, 0); b.copy(o, 4); o.writeUInt32BE(crc32(b), 8 + d.length); return o }; const ih = Buffer.alloc(13); ih.writeUInt32BE(w, 0); ih.writeUInt32BE(h, 4); ih[8] = 8; ih[9] = 0; return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ih), chunk('IDAT', deflateSync(Buffer.alloc((w + 1) * h, 120))), chunk('IEND', Buffer.alloc(0))]) }
for (const n of 'abcd') writeFileSync(join(F, 'assets', n + '.png'), png(300, 200))
const para = (k) => `This is ordinary body text number ${k} that explains the setting of the study in enough words to count as a real paragraph on this page.`
const md = ['# Probe', '# Introduction', para(1), '![](assets/a.png)', '![](assets/b.png)', '![](assets/c.png)', '> Figure 1. Output by region and year', para(2), '![](assets/d.png)', '> Figure 2. Map of the northern firms', para(3)]
for (const n of ['in_cleaned.md', 'in_source.md']) writeFileSync(join(F, n), md.join('\n\n') + '\n'); writeFileSync(join(F, 'document.json'), JSON.stringify({ title: 'Probe', stage: 'ready', updated: new Date().toISOString() }))
let final = null
const server = createServer(async (req, res) => {
  let body = ''; for await (const x of req) body += x
  const input = JSON.parse(body)
  const tools = (input.tools ?? []).map((t) => t.function.name)
  const judging = tools.find((n) => n.startsWith('submit_'))
  const called = input.messages.flatMap((m) => m.tool_calls ?? []).map((c) => c.function.name)
  const able = tools.includes('arrange')
  if (able && !final) final = JSON.stringify(input.messages)
  const turn = judging ? [[judging, JUDGMENTS[judging]]] : !tools.length ? null : able && !called.includes('arrange') ? [['arrange', { columns: ['assets/a.png', 'assets/b.png', 'assets/c.png'] }]] : REVIEW.find((t) => !called.includes(t[0][0]))
  const next = turn ? { tool_calls: turn.map(([name, args], index) => ({ index, id: 'call_' + name, type: 'function', function: { name, arguments: JSON.stringify(args) } })) } : { content: '好。' }
  const frame = (d, f = null) => 'data: ' + JSON.stringify({ id: 't', model: 'm', choices: [{ index: 0, delta: d, finish_reason: f }] }) + '\n\n'
  res.writeHead(200, { 'content-type': 'text/event-stream' }); res.end(frame(next) + frame({}, next.tool_calls ? 'tool_calls' : 'stop') + 'data: [DONE]\n\n')
}); await new Promise((r) => server.listen(0, '127.0.0.1', r))
const url = `http://127.0.0.1:${server.address().port}/v1`
const app = await launch(D, { LIBRARY_DIR: join(D, 'lib'), LLM_API_KEY: 'x', LLM_MODEL: 'm', LLM_BASE_URL: url, AGENT_API_KEY: 'x', AGENT_MODEL: 'm', AGENT_BASE_URL: url }); const page = await app.firstWindow()
try {
  const pic = '<div style="width:190px;height:127px;background:#7aa5c9"></div>'
  const html = `<body style="font:14px Georgia;margin:40px"><h1>Probe</h1><h2>Introduction</h2><p>${para(1)}</p><div style="display:flex;gap:16px">${pic.repeat(3)}</div><p>Figure 1. Output by region and year</p><p>${para(2)}</p><div style="width:300px;height:200px;background:#a75"></div><p>Figure 2. Map of the northern firms</p><p>${para(3)}</p>`
  const pdf = await app.evaluate(async ({ BrowserWindow }, html) => { const w = new BrowserWindow({ show: false }); await w.loadURL('data:text/html;base64,' + Buffer.from(html).toString('base64')); const d = await w.webContents.printToPDF({ printBackground: true }); w.destroy(); return d.toString('base64') }, html)
  writeFileSync(join(F, '00_original.pdf'), Buffer.from(pdf, 'base64'))
  await page.reload(); await page.locator('[data-doc="doc1"] button').click()
  await page.evaluate(() => window.yi.convert.review('doc1'))
  const text = () => readFileSync(join(F, 'in_cleaned.md'), 'utf8')
  for (let i = 0; i < 200 && !text().includes('columns:'); i++) await page.waitForTimeout(100)
  assert(final.includes('第 1 页：assets/a.png | assets/b.png | assets/c.png'), '并排的三张图作为线索交给终审')
  assert(!final.includes('assets/d.png |') && !final.includes('| assets/d.png'), '单独一张的不算')
  assert.equal(text(), [...md.slice(0, 3), '<!-- columns: 1 1 1 -->', md[3], '<!-- column -->', md[4], '<!-- column -->', md[5], '<!-- /columns -->', ...md.slice(6)].join('\n\n') + '\n')
  console.log('✓ 复核排版', D)
} finally { await app.close(); server.close() }
