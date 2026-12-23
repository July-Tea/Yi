// 端到端：整理阶段把抽成假表格的图截回来、看着原页重做、留下待确认的地方，以及界面上怎么走到那一处。
// PDF 现场生成：两页的图标签完全一样，只有图号不同。模型与 Datalab 都是本机模拟的。
import { launch as launchApp } from './launch.mjs'
import http from 'node:http'
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import assert from 'node:assert/strict'

const wrap = (s) => s.match(/.{1,78}(?:\s|$)/g).map((l) => l.trim())
const text = (s, x, y, size = 10) => `BT /F1 ${size} Tf ${x} ${y} Td (${s.replace(/([()\\])/g, '\\$1')}) Tj ET`
const para = (s, y) => wrap(s).map((l, i) => text(l, 72, y - i * 14)).join('\n')
const chart = (color) => [
  `${color} RG 2 w 160 450 m 260 520 l 360 480 l 460 560 l S 0 0 0 RG 1 w 150 440 330 140 re S`,
  text('Headcount', 80, 505, 8), ...['0.8', '0.9', '1.0'].map((t, i) => text(t, 130, 450 + i * 55, 8)),
  ...['2021', '2022', '2023', '2024'].map((t, i) => text(t, 160 + i * 95, 428, 8)), text('Date', 300, 412, 8)
].join('\n')
const LOST = 'Activation times tell us the exact moment when users start posting, and separate the activists who led the protests from those who reacted at a later stage.'
const STUCK = 'Sociologists have long studied networks as the main recruitment channel through which movements grow, with examples drawn from civil rights campaigns of the past.'
const INTRO = 'The sample was drawn from a large panel of users who posted messages during the protests, and each of them was followed for thirty days in total.'
const OUTRO = 'Taken together the evidence supports the view that weak ties carried most of the information between otherwise separate communities of users.'
const cap = (n) => `Figure ${n}: Employment changes by age group for ${n === 1 ? 'young' : 'senior'} workers.`
const pages = [
  [para(INTRO, 740), chart('1 0 0'), para(cap(1), 380), para(LOST, 330)],
  [para(STUCK, 740), chart('0 0 1'), para(cap(2), 380), para(OUTRO, 330)]
].map((p) => p.join('\n'))
function makePdf(contents) {
  const objs = ['<< /Type /Catalog /Pages 2 0 R >>', `<< /Type /Pages /Count ${contents.length} /Kids [${contents.map((_, i) => `${4 + i * 2} 0 R`).join(' ')}] >>`, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>']
  contents.forEach((c, i) => objs.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents ${5 + i * 2} 0 R >>`, `<< /Length ${c.length} >>\nstream\n${c}\nendstream`))
  let out = '%PDF-1.4\n'
  const at = objs.map((o, i) => { const p = out.length; out += `${i + 1} 0 obj\n${o}\nendobj\n`; return p })
  const xref = out.length
  return out + `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${at.map((p) => String(p).padStart(10, '0') + ' 00000 n \n').join('')}trailer << /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`
}
const FAKE = ['| Headcount | | | | Date | | |', '|---|---|---|---|---|---|---|', '| 0.8 | | | | | | |', '| 0.9 | | | | | | |', '| 1.0 | | | | | | |', '| | 2021 2022 | 2023 2024 | | | | |'].join('\n')
// 垫些正文，让两处难题落在不同的清洗块里
const FILL = Array.from({ length: 24 }, (_, i) => `Paragraph number ${i + 1} adds background on cohort ${i * 7 + 11}, describing how records from wave ${i * 3 + 20} were merged, checked for duplicates, weighted by region, and finally compared with census totals before any of the models in this paper were estimated on them.`)
const raw = ['# Restored Paper', INTRO, FAKE, cap(1), LOST, ...FILL, '# Second Part', STUCK, FAKE.replace('1.0 |', '1.0  |'), cap(2), OUTRO].join('\n\n') + '\n'

const json = (res, body, code = 200) => (res.writeHead(code, { 'content-type': 'application/json' }), res.end(JSON.stringify(body)))
const vision = []
const server = http.createServer((req, res) => {
  let body = ''
  req.on('data', (c) => (body += c))
  req.on('end', () => {
    if (req.url.endsWith('/run')) return json(res, { execution_id: 'p1' })
    if (req.url.endsWith('/steps/0/result')) return json(res, { markdown: raw, images: {} })
    if (req.url.includes('/executions/')) return json(res, { execution_id: 'p1', status: 'completed', steps: [] })
    if (!req.url.endsWith('/chat/completions')) return json(res, { detail: 'nope' }, 404)
    const { model, messages } = JSON.parse(body)
    const reply = (content) => json(res, { id: 'x', object: 'chat.completion', created: 0, model, choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content } }] })
    if (messages[0].content.startsWith('你从学术文档')) return reply('{"title":"Restored Paper","authors":[],"year":null,"venue":"","doi":""}')
    const parts = Array.isArray(messages[1].content) ? messages[1].content : [{ type: 'text', text: messages[1].content }]
    const chunk = parts[0].text.split('CURRENT CHUNK (output this only):\n')[1].split('\n\nVERIFIER FEEDBACK')[0]
    const images = parts.filter((p) => p.type === 'image_url').map((p) => p.image_url.url)
    if (model === 'agent') vision.push(images)
    // 小模型每次都漏掉两段；Agent 模型看着原页能补回一段，另一段仍然漏
    const drop = model === 'agent' ? [STUCK] : [LOST, STUCK]
    reply(chunk.split('\n\n').filter((p) => !drop.includes(p)).join('\n\n') || '# x')
  })
})
await new Promise((r) => server.listen(0, r))
const base = `http://127.0.0.1:${server.address().port}`
const data = mkdtempSync(join(tmpdir(), 'yi-clean-'))
const lib = join(data, 'lib')
writeFileSync(join(data, '.env'), Object.entries({
  DATALAB_API_KEY: 'd', DATALAB_PIPELINE_ID: 'p', LLM_BASE_URL: base + '/v1', LLM_MODEL: 'worker', LLM_API_KEY: 'k',
  AGENT_BASE_URL: base + '/v1', AGENT_MODEL: 'agent', AGENT_API_KEY: 'k', AGENT_REVIEW: 'false', LIBRARY_DIR: lib
}).map(([k, v]) => `${k}="${v}"`).join('\n'))
writeFileSync(join(data, 'in.pdf'), makePdf(pages), 'latin1')

const app = await launchApp(data, { DATALAB_HOST: base })
const page = await app.firstWindow()
const errors = []
page.on('pageerror', (e) => errors.push(e.message))
process.on('uncaughtException', async (e) => { console.error(e); await page.screenshot({ path: join(data, 'failed.png') }).catch(() => {}); console.error('现场', data); await app.close(); process.exit(1) })
await page.waitForSelector('text=把 PDF 拖到这里')
await page.evaluate(() => { window.__seen = []; window.yi.convert.onEvent((e) => window.__seen.push(e)) })
const id = await page.evaluate((p) => window.yi.convert.start(p), join(data, 'in.pdf'))
await page.waitForFunction(() => window.__seen.some((e) => e.stage === 'complete' || e.stage === 'error'), null, { timeout: 30000 })
const seen = await page.evaluate(() => window.__seen)
const folder = join(lib, id)

// ── 图：各归各的图号，原稿不动 ──
const out = readFileSync(join(folder, 'in_cleaned.md'), 'utf8')
const blocks = out.trim().split('\n\n')
const above = (n) => blocks[blocks.findIndex((b) => new RegExp(`Figure ${n}[.:]`).test(b)) - 1]
assert.equal(above(1), '![](assets/chart-p1-1.png)', out)
assert.equal(above(2), '![](assets/chart-p2-1.png)', out)
assert(!out.includes('| 0.9 |'), '假表格应换成图片')
assert(readFileSync(join(folder, 'in_source.md'), 'utf8').includes('| 0.9 |'), '提取原稿保持原样')
const size = (f) => { const b = readFileSync(join(folder, 'assets', f)); return [b.readUInt32BE(16), b.readUInt32BE(20)] }
for (const f of ['chart-p1-1.png', 'chart-p2-1.png']) {
  const [w, h] = size(f)
  // 图高约 175pt、宽约 400pt，按 3 倍截；没带上题注和正文才会是这个大小
  assert(w > 1100 && w < 1400 && h > 480 && h < 600, `${f} 截图范围不对：${w}×${h}`)
}

// ── 看着原页重做：发了图片；修好一处，剩一处留给用户 ──
assert(vision.length >= 1 && vision.every((v) => v.length && v.every((u) => u.startsWith('data:image/jpeg'))), '应带上原页图片')
assert(out.includes(LOST) && out.includes(STUCK), '一段都不能丢')
const done = seen.find((e) => e.stage === 'complete')
assert.equal(done?.summary?.figures, 2)
assert.deepEqual([done.summary.questions, done.summary.rescued], [1, 1])
const rows = seen.flatMap((e) => (e.stage === 'cleaning' ? e.agents ?? [] : []))
assert(rows.some((r) => r.name === '还原图表' && r.doing === '从原页截回 2 张图'), '进度里说明截回几张')
assert(rows.some((r) => r.name === '对照原页' && /正在看第 \d 页/.test(r.doing)))
const [q] = JSON.parse(readFileSync(join(folder, 'review-questions.json'), 'utf8'))
assert.equal(q.page, 2)
assert(STUCK.includes(q.where))
const log = readFileSync(join(folder, 'debug.log'), 'utf8') + (existsSync(join(data, 'logs', 'main.log')) ? readFileSync(join(data, 'logs', 'main.log'), 'utf8') : '')
assert(!log.includes('Sociologists') && !log.includes('Activation times'), '日志里不能有正文')

// ── 界面 ──
await page.getByText('截回 2 张图，对照原页修好 1 处，还有 1 处需要你确认').waitFor()
await page.click('[data-sidebar="menu-button"]:has-text("Restored Paper")')
await page.waitForSelector('role=tab[name="预览"]')
await page.click('role=tab[name="预览"]')
await page.locator('button[aria-label="右侧面板"]').click()
const panel = page.locator('aside[aria-label="右侧面板"]')
await panel.getByRole('tab', { name: '修改' }).click()
await panel.getByText('有 1 处需要你确认').waitFor()
await panel.getByRole('button', { name: '让 Agent 改' }).click()
await page.waitForSelector('role=tab[name="编辑"][selected]')
await page.waitForFunction(() => [...document.querySelectorAll('[data-flash]')].some((e) => e.textContent.includes('Sociologists')))
assert.match(await panel.locator('textarea').inputValue(), /^关于「/)
const list = panel.getByLabel('需要确认的地方')
assert(await list.evaluate((e) => e.scrollWidth <= e.clientWidth), '长句子不能把列表撑宽')
await page.waitForTimeout(400)
await page.screenshot({ path: join(data, 'edit.png') })
await panel.getByRole('button', { name: '第 2 页' }).click()
await page.waitForSelector('role=tab[name="原文"][selected]')
await page.waitForFunction(() => { const p = document.querySelector('[data-page="2"]'); const r = p?.getBoundingClientRect(); return r && r.top < innerHeight * 0.6 && p.querySelector('canvas') }, null, { timeout: 15000 })
await page.waitForTimeout(700)
await page.screenshot({ path: join(data, 'page.png') })
assert.deepEqual(errors, [])
await app.close()
server.close()
console.log('整理阶段端到端通过', data)
process.exit(0)
