import { launch } from './launch.mjs'
import { createServer } from 'node:http'
import { existsSync, mkdirSync, mkdtempSync, writeFileSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import assert from 'node:assert/strict'

// 端到端：复核照原页量出表格的画线、分组横线和粗体，写错的改过来；每张表盲抄一份逐格比对；总控看成品、派人改。PDF 当场生成，模型是本机假服务。
const REVIEW = [
  [['view_page', { n: 1 }], ['check', {}]],
  [['update_goal', { status: 'complete' }]]
]
const sure = (value) => ({ value, confidence: 1 })
const JUDGMENTS = {
  submit_plan_semantic_assessment: { steps: [{ index: 0, specific: sure(true), actionCount: sure('one'), outputCount: sure('one'), verificationCount: sure('one'), hiddenSubtasks: sure(false) }] },
  submit_evidence_semantic_assessment: { decision: 'supported', confidence: 1, issues: [] }
}
const D = mkdtempSync(join(tmpdir(), 'yi-rev-')); const F = join(D, 'lib', 'doc1'); mkdirSync(join(F, 'assets'), { recursive: true })
writeFileSync(join(F, 'assets', 'a.png'), readFileSync('build/icon.png'))
const para = (k) => `This is ordinary body text number ${k} that explains the setting of the study in enough words to count as a real paragraph on this page.`
const T1 = [['Variable', 'Before', 'After'], ['Income level', '10.51', '11.62'], ['Observations', '1450', '1450'], ['Urban share', '14.95', '15.16'], ['Observations', '1450', '1450']]
const T2 = [['Region', 'Firms', 'Workers'], ['Northern', '231', '4182'], ['Southern', '367', '5293'], ['Coastal', '458', '6374'], ['Inland', '529', '7415']]
const T3 = [['Method', 'Accuracy', 'Recall'], ['Baseline', '71.25', '68.14'], ['Weighted', '74.36', '70.52'], ['Ensemble', '79.81', '75.93'], ['Combined', '82.47', '78.66']]
const table = (rows, note) => [rows[0], ['---', '---', '---'], ...rows.slice(1)].map((r) => `| ${r.join(' | ')} |`).join('\n') + (note ? `\n<!-- table: ${note} -->` : '')
const doc = (a, b, c) => ['# Probe', '# Introduction', para(1), '> Table 1. Outcomes by period', table(T1, a), para(2), '> Table 2. Firms by region', table(T2, b), para(3), '> Table 3. Model results', table(T3, c), para(4), '$$\\hat{\\beta} = \\frac{\\sum_i x_i y_i}{\\sum_i x_i^2}$$', '![](assets/a.png)'].join('\n\n') + '\n'
for (const n of ['in_cleaned.md', 'in_source.md']) writeFileSync(join(F, n), doc('lines=grid head=bold', '', 'rules=2 merge=B2:C2').replace('| 458 |', '| 453 |').replace(para(3), para(3).replace('enough', 'enuogh'))); writeFileSync(join(F, 'document.json'), JSON.stringify({ title: 'Probe', stage: 'ready', updated: new Date().toISOString() }))
let final = null
/** 各个角色的 Agent 都做了什么；盲抄时给的是哪几张图 */
const seen = { copies: 0, original: [], render: [], fixed: 0, most: 0, page: null }
const roleOf = (system) => (system.includes('原样抄成') ? 'copy' : system.includes('论文表格的核对员') ? 'table' : system.includes('Markdown 的修改员') ? 'fix' : system.includes('复核的总控') ? 'chief' : 'part')
const pictures = (messages) => messages.flatMap((m) => (Array.isArray(m.content) ? m.content : [])).filter((c) => c.type === 'image_url').map((c) => c.image_url.url)
const server = createServer(async (req, res) => {
  let body = ''; for await (const x of req) body += x
  const input = JSON.parse(body)
  const tools = (input.tools ?? []).map((t) => t.function.name)
  const judging = tools.find((n) => n.startsWith('submit_'))
  const called = input.messages.flatMap((m) => m.tool_calls ?? []).map((c) => c.function.name)
  if (tools.includes('dispatch') && !final) final = JSON.stringify(input.messages)
  const role = roleOf(JSON.stringify(input.messages[0].content))
  const words = JSON.stringify(input.messages)
  if (role === 'copy') {
    seen.copies++
    writeFileSync(join(D, `copy-${seen.copies}.jpg`), Buffer.from(pictures(input.messages)[0].split(',')[1], 'base64'))
    // 假模型看不了图：一律照 Table 2 抄。另外两张比出来全是疑点，正好验证疑点不挡流程
    res.writeHead(200, { 'content-type': 'application/json' })
    return res.end(JSON.stringify({ id: 'c', model: 'm', object: 'chat.completion', choices: [{ index: 0, message: { role: 'assistant', content: table(T2) }, finish_reason: 'stop' }], usage: {} }))
  }
  const last = pictures(input.messages).at(-1)
  if (called.at(-1) === 'compare_page' && !seen.page) seen.page = { shots: pictures(input.messages), said: words }
  if (last && called.at(-1) === 'view_original') seen.original.push(last)
  if (last && called.at(-1) === 'view_render') seen.render.push([role, last]), (seen.most = Math.max(seen.most, pictures(input.messages).length))
  const goal = [['update_goal', { status: 'complete' }]]
  // 单表：看原页、看成品；Table 2 的错字照抄录改掉
  const tableTurns = [[['view_original', {}]], ...(words.includes('抄录「458」') ? [[['edit', { path: /table-\d+\.md/.exec(words)?.[0], edits: [{ oldText: '| 453 |', newText: '| 458 |' }] }]]] : []), [['view_render', {}]], [['check', {}]], goal]
  // 总控：先看成品，派两处（其中两个问题落在同一段），验收后收工
  const chiefTurns = [[['compare_page', { n: 1 }]], [['capture_figure', { page: 1, x: 0, y: 0, width: 1, height: 0.25 }]], [['edit', { path: 'full.md', edits: [{ oldText: '![](assets/a.png)', newText: '![](assets/pdf-p1-1.png)' }] }]], [['view_render', {}]], [['dispatch', { tasks: [{ start: 'This is ordinary body text number 3', problem: '少了一个词' }, { start: 'This is ordinary body text number 3', problem: '标点不对' }] }]], ...REVIEW.slice(0)]
  const fixTurns = [[['edit', { path: /fix-\d+\.md/.exec(words)?.[0], edits: [{ oldText: 'in enuogh words', newText: 'in enough words' }] }]], [['check', {}]], goal]
  const script = role === 'table' ? tableTurns : role === 'chief' ? chiefTurns : role === 'fix' ? fixTurns : REVIEW
  if (role === 'fix' && !called.length) { seen.fixed++; assert(/少了一个词[\s\S]*标点不对/.test(words), '落在同一段的两个问题交给同一个人') }
  const turn = judging ? [[judging, JUDGMENTS[judging]]] : !tools.length ? null : script.find((t) => !called.includes(t[0][0]) && tools.includes(t[0][0]))
  const next = turn ? { tool_calls: turn.map(([name, args], index) => ({ index, id: 'call_' + name, type: 'function', function: { name, arguments: JSON.stringify(args) } })) } : { content: '好。' }
  const frame = (d, f = null) => 'data: ' + JSON.stringify({ id: 't', model: 'm', choices: [{ index: 0, delta: d, finish_reason: f }] }) + '\n\n'
  res.writeHead(200, { 'content-type': 'text/event-stream' }); res.end(frame(next) + frame({}, next.tool_calls ? 'tool_calls' : 'stop') + 'data: [DONE]\n\n')
}); await new Promise((r) => server.listen(0, '127.0.0.1', r))
const url = `http://127.0.0.1:${server.address().port}/v1`
const app = await launch(D, { LIBRARY_DIR: join(D, 'lib'), LLM_API_KEY: 'x', LLM_MODEL: 'm', LLM_BASE_URL: url, AGENT_API_KEY: 'x', AGENT_MODEL: 'm', AGENT_BASE_URL: url }); const page = await app.firstWindow()
try {
  const draw = (rows, cls) => `<table class="${cls}">${rows.map((r, i) => `<tr>${r.map((c) => (i ? `<td>${c}</td>` : `<th>${c}</th>`)).join('')}</tr>`).join('')}</table>`
  const css = 'body{font:14px Georgia;margin:40px}table{border-collapse:collapse;width:100%}td,th{padding:4px 10px;text-align:left;font-weight:400}.three{border-top:2px solid #000;border-bottom:2px solid #000}.three tr:first-child>*{border-bottom:1px solid #000}.panel tr:nth-child(3)>*{border-bottom:1px solid #000}.grid :is(td,th){border:1px solid #000}.grid th{font-weight:700}'
  const html = `<meta charset="utf-8"><style>${css}</style><h1>Probe</h1><h2>Introduction</h2><p>${para(1)}</p><p>Table 1. Outcomes by period</p>${draw(T1, 'three panel')}<p>${para(2)}</p><p>Table 2. Firms by region</p>${draw(T2, 'grid')}<p>${para(3)}</p><p>Table 3. Model results</p>${draw(T3, 'three')}<p>${para(4)}</p>`
  const pdf = await app.evaluate(async ({ BrowserWindow }, html) => { const w = new BrowserWindow({ show: false }); await w.loadURL('data:text/html;base64,' + Buffer.from(html).toString('base64')); const d = await w.webContents.printToPDF({ printBackground: true }); w.destroy(); return d.toString('base64') }, html)
  writeFileSync(join(F, '00_original.pdf'), Buffer.from(pdf, 'base64'))
  await page.reload(); await page.locator('[data-doc="doc1"] button').click()
  await page.evaluate(() => window.yi.convert.review('doc1'))
  const text = () => readFileSync(join(F, 'in_cleaned.md'), 'utf8')
  const want = doc('rules=3', 'lines=grid head=bold', 'merge=B2:C2').replace('assets/a.png', 'assets/pdf-p1-1.png') // 总控重新截的那张换进来了
  for (let i = 0; i < 400 && text() !== want; i++) await page.waitForTimeout(100)
  if (text() !== want) console.log(readFileSync(join(F, 'debug.log'), 'utf8').split('\n').slice(-25).join('\n'))
  assert.equal(text(), want, '画线、横线和粗体照原页改好，合并留给 Agent')
  assert(final.includes('全文有 3 张表格') && final.includes('第 1 页「Table 2. Firms by region」：5 行 3 列，表头 1 行，合并 0 处，完整网格，表头粗体'), '终审拿到表格清单，画线已经量好')
  assert(/Table 3\. Model results」.*B2:C2 无效/.test(final), '写错的合并在清单里说明')
  assert(existsSync(join(F, 'assets', 'pdf-p1-1.png')) && existsSync(join(F, 'assets', 'a.png')), '重新截图存成新文件，原图不动')
  assert.equal(seen.copies, 3, '每张表各抄一份')
  assert(seen.original.length >= 3, '单表核对看得到原页截图')
  assert(seen.render.some(([r]) => r === 'table') && seen.render.some(([r]) => r === 'chief'), '单表和总控都看得到排出来的样子')
  assert(seen.most >= 2, '超过一屏的切成几张')
  assert.equal(seen.fixed, 1, '只派了一个人')
  assert(seen.page?.shots.length >= 2 && /第 1 张图是原页第 1 页/.test(seen.page.said) && seen.page.said.includes('Table 2. Firms by region'), '终审逐页对照：原页、成品、源码一次给齐')
  seen.page.shots.forEach((url, i) => writeFileSync(join(D, `page-${i}.jpg`), Buffer.from(url.split(',')[1], 'base64')))
  writeFileSync(join(D, 'original.jpg'), Buffer.from(seen.original[0].split(',')[1], 'base64'))
  seen.render.forEach(([r, url], i) => writeFileSync(join(D, `render-${i}-${r}.jpg`), Buffer.from(url.split(',')[1], 'base64')))
  const rule = page.locator('.reading .yi-table tr.yi-rule')
  await rule.first().waitFor()
  assert.equal(await rule.count(), 1)
  assert.match(await rule.innerText(), /Observations/)
  assert.equal(await rule.evaluate((tr) => getComputedStyle(tr).borderBottomWidth), '1px')
  assert.equal(await page.locator('.reading table.yi-grid.yi-bold').count(), 1)
  if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT })
  console.log('✓ 复核表格', D)
} finally { await app.close(); server.close() }
