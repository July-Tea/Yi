// 端到端：「提问」把要改稿子的事交给「修改」。自动开始、就地采纳、结果带回下一次提问；动图片先问；正忙就排队；稿子变了能重做；重开后不自己接着跑。
import { launch, turnTo } from './launch.mjs'
import { createServer } from 'node:http'
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import assert from 'node:assert/strict'

const data = mkdtempSync(join(tmpdir(), 'yi-handover-'))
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

const seen = []
let hold = null // 「修改」做到一半先停在这
let ask = []
const has = (r, t) => (r.tools ?? []).some((x) => x.function.name === t)
const call = (name, args) => ({ tool_calls: [{ index: 0, id: 'c' + Math.random().toString(36).slice(2), type: 'function', function: { name, arguments: JSON.stringify(args) } }] })
const server = createServer(async (req, res) => {
  let body = ''; for await (const b of req) body += b
  const r = JSON.parse(body); seen.push(r)
  const last = r.messages.at(-1), send = (delta, end = null) => res.write('data: ' + JSON.stringify({ id: 't', model: 'mock', choices: [{ index: 0, delta, finish_reason: end }] }) + '\n\n')
  res.writeHead(200, { 'content-type': 'text/event-stream' })
  let next
  if (!r.tools?.length) next = { content: 'plain' }
  else if (has(r, 'edit')) {
    const said = JSON.stringify(last.content), swap = /把 (\w+) 改成 (\w+)/.exec(said)
    if (last.role !== 'tool' && hold) await hold
    next = last.role === 'tool' ? { content: '改好了一处。' } : swap ? call('edit', { path: 'doc.md', edits: [{ oldText: swap[1], newText: swap[2] }] }) : { content: '看过了，不用改。' }
  } else next = last.role === 'tool' ? { content: '交过去了。' } : ask.shift() ?? { content: '好。' }
  send(next); send({}, next.tool_calls ? 'tool_calls' : 'stop'); res.end('data: [DONE]\n\n')
})
await new Promise((r) => server.listen(0, '127.0.0.1', r))
const url = `http://127.0.0.1:${server.address().port}/v1`
const app = await launch(data, { LIBRARY_DIR: join(data, 'lib'), LLM_API_KEY: 'fake', LLM_MODEL: 'mock', LLM_BASE_URL: url, AGENT_API_KEY: 'fake', AGENT_MODEL: 'mock', AGENT_BASE_URL: url })
const page = await app.firstWindow()
page.setDefaultTimeout(6000)
const errors = []
page.on('pageerror', (e) => errors.push(e.message))
const wait = (n) => page.waitForTimeout(n)
const draft = () => readFileSync(join(folder, 'in.md'), 'utf8')
const until = async (what, test) => { for (let i = 0; i < 100; i++) { if (await test()) return; await wait(50) } throw new Error('等不到：' + what) }
const shot = (name) => page.screenshot({ path: join(shots, `handover-${name}.png`) })
const panel = page.locator('aside[aria-label="右侧面板"]')
const card = () => panel.locator('[data-handed]').last()
const say = async (text) => { await panel.getByRole('button', { name: '发送' }).waitFor(); await panel.locator('textarea').fill(text); await page.keyboard.press('Enter') }
const edits = () => seen.filter((r) => has(r, 'edit'))
const asks = () => seen.filter((r) => has(r, 'hand_to_editor'))
const heard = (r) => JSON.stringify(r.messages.findLast((m) => m.role === 'user').content)
const open = async () => {
  await page.locator('[data-doc="doc1"] button').click(); await page.getByRole('tab', { name: '预览' }).click(); await page.waitForSelector('.reading-column .reading h1')
  if (!(await panel.waitFor({ timeout: 1500 }).then(() => true, () => false))) await page.locator('button[aria-label="右侧面板"]').click()
  await turnTo(panel, '提问')
}

try {
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1500, 860))
  await open()
  // ── 只是问：不交 ──
  await say('这句通顺吗'); await panel.getByText('好。').waitFor(); assert.equal(await panel.locator('[data-handed]').count(), 0); assert.equal(edits().length, 0)
  // ── 要改：自动开始，人还在「提问」里 ──
  let go; hold = new Promise((r) => { go = r })
  ask = [call('hand_to_editor', { request: '把 faster 改成 quicker', quote: ONE[1] })]
  await say('faster 换成 quicker'); await card().getByText(/^修改中/).waitFor(); await panel.getByText('交过去了。').waitFor()
  await card().getByText('把 faster 改成 quicker').waitFor(); await panel.locator('button[title="修改"] [data-pen="busy"]').waitFor(); assert.equal(await panel.getByText('交给了修改').count(), 0, '卡片说了，过程里不再说')
  await shot('busy')
  // 正忙时又来一件：排队
  ask = [call('hand_to_editor', { request: '把 optimized 改成 tuned' })]; await say('optimized 也换成 tuned'); await card().getByText('等「修改」忙完手上的').waitFor()
  hold = null; go()
  await until('两件都做完', async () => (await panel.getByRole('button', { name: '采纳', exact: true }).count()) === 2); assert.equal(await panel.locator('[data-handed] [data-change-piece]').count(), 2, '没看过的改动不收起来'); await panel.locator('button[title="修改"] [data-waiting]').waitFor(); await shot('done')
  const first = heard(edits()[0])
  assert(first.includes('「提问」转来的') && first.includes('faster 换成 quicker') && first.includes('用户选中的内容') && first.includes(ONE[1]), first)
  assert(!edits().some((r) => has(r, 'crop_image')), '没点过头，不给动图片的工具'); assert(has(edits()[0], 'view_image') && has(edits()[0], 'read_other_chat'))
  // ── 就地采纳；另一件是照旧稿子改的，拦下来，能重做 ──
  const cards = panel.locator('[data-handed]')
  await cards.first().getByRole('button', { name: '采纳', exact: true }).click(); await until('写进稿子', () => draft().includes('much quicker')); await cards.first().getByText(/已采纳/).waitFor()
  if (!(await cards.last().getByRole('button', { name: '采纳', exact: true }).isVisible())) await cards.last().getByRole('button').first().click()
  await cards.last().getByRole('button', { name: '采纳', exact: true }).click(); await page.getByRole('button', { name: '重做' }).click()
  await until('重做了', () => edits().some((r) => heard(r).includes('tuned') && r.messages.length > 6)); await wait(600)
  await cards.last().getByRole('button', { name: '采纳', exact: true }).click(); await until('第二件也写进去', () => draft().includes('tuned matrix') && draft().includes('much quicker'))
  // ── 结果带回下一次提问，只说一次 ──
  await say('改得怎么样'); await until('问了', () => heard(asks().at(-1)).includes('改得怎么样')); const news = heard(asks().at(-1))
  assert(news.includes('之前交给「修改」的事') && news.includes('用户已采纳') && news.includes('改好了一处'), news)
  await say('再问一句'); await until('又问了', () => heard(asks().at(-1)).includes('再问一句')); assert(!heard(asks().at(-1)).includes('之前交给'), '没有新结果就不说')
  // ── 动图片：点了才开始，这回有工具 ──
  const before = edits().length
  ask = [call('hand_to_editor', { request: '把第一张图裁掉白边', images: true })]; await say('第一张图裁掉白边'); await card().getByRole('button', { name: '开始' }).waitFor(); await wait(400); assert.equal(edits().length, before, '没点就不动'); await shot('image')
  await card().getByRole('button', { name: '开始' }).click(); await card().getByText('做完了，正文没有改动').waitFor(); assert(has(edits().at(-1), 'crop_image'))
  // ── 「修改」里也看得到；看得到「提问」里说过什么 ──
  await card().getByRole('button', { name: '查看' }).click(); await panel.getByText('把第一张图裁掉白边').waitFor(); assert.equal(await panel.getByRole('button', { name: '来自提问' }).count(), 4); await panel.getByRole('button', { name: '收起修改' }).click()
  // ── 重开：没采纳的不再能采纳，做过的不重做 ──
  await wait(700); const count = edits().length; await page.reload(); await open(); await cards.first().getByText(/已采纳/).waitFor(); await wait(500); assert.equal(edits().length, count, '重开后不自己接着跑'); assert.equal(await cards.count(), 3); await shot('again')
  assert.deepEqual(errors, [])
  console.log('交给修改通过', shots)
} catch (e) {
  await page.screenshot({ path: join(data, 'failed.png') }).catch(() => {})
  console.error('现场', data, errors)
  throw e
} finally {
  await app.close()
  server.close()
}
