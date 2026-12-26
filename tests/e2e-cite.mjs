// 端到端：笔记里的引用。收成页码、停上去看原文、点句子增减、放进笔记再收回、点了跳到论文；划词补整句；AI 写的也收。源码逐处核对。
import { launch } from './launch.mjs'
import { createServer } from 'node:http'
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import assert from 'node:assert/strict'

const data = mkdtempSync(join(tmpdir(), 'yi-cite-'))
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
const START = [
  '# 笔记', '点积注意力更快。 [is much faster and more](#quote)', '维度大了要缩放。', '见 [counteract this effect](#quote)，嵌在句子里的。',
  '- 列表一\n- 列表二。 [p.2](#quote "It relies on optimized matrix code.")\n- 列表三', '| 说法 | 出处 |\n| --- | --- |\n| 更快 | 是。 [p.2](#quote "It relies on optimized matrix code.") |',
  '> grow large in magnitude [原文](#mark-old)', '结尾'
].join('\n\n') + '\n'
writeFileSync(join(folder, 'yi-notes.md'), START)
writeFileSync(join(folder, 'annotations.json'), JSON.stringify([{ id: 'old', side: 'source', color: 'green', quote: 'grow large in magnitude', prefix: '', suffix: '', pos: 0.8, by: 'me', at: new Date().toISOString(), comments: [] }]))

let script = []
const call = (name, args) => ({ tool_calls: [{ index: 0, id: 'c' + Math.random().toString(36).slice(2), type: 'function', function: { name, arguments: JSON.stringify(args) } }] })
const server = createServer(async (req, res) => {
  for await (const _ of req);
  const delta = script.shift() ?? { content: '好。' }
  const frame = (d, finish_reason = null) => 'data: ' + JSON.stringify({ id: 't', model: 'mock', choices: [{ index: 0, delta: d, finish_reason }] }) + '\n\n'
  res.writeHead(200, { 'content-type': 'text/event-stream' })
  res.end(frame(delta) + frame({}, delta.tool_calls ? 'tool_calls' : 'stop') + 'data: [DONE]\n\n')
})
await new Promise((r) => server.listen(0, '127.0.0.1', r))
const url = `http://127.0.0.1:${server.address().port}/v1`
const app = await launch(data, { LIBRARY_DIR: join(data, 'lib'), LLM_API_KEY: 'fake', LLM_MODEL: 'mock', LLM_BASE_URL: url, AGENT_API_KEY: 'fake', AGENT_MODEL: 'mock', AGENT_BASE_URL: url })
const page = await app.firstWindow()
page.setDefaultTimeout(6000)
const errors = []
page.on('pageerror', (e) => errors.push(e.message))
const wait = (n) => page.waitForTimeout(n)
const notes = () => readFileSync(join(folder, 'yi-notes.md'), 'utf8')
const until = async (what, test) => { for (let i = 0; i < 100; i++) { if (await test()) return; await wait(50) } throw new Error('等不到：' + what + '\n' + notes()) }
const shot = (name) => page.screenshot({ path: join(shots, `cite-${name}.png`) })
const chips = page.locator('[data-note-page] .yi-cite')
const card = page.getByRole('dialog', { name: '原文出处' })
const hover = async (el) => { await page.mouse.move(5, 300); await card.waitFor({ state: 'detached' }); await el.hover(); await card.waitFor() }
const undo = async (what) => { await page.locator('[data-note-page] .cm-content').getByText('结尾', { exact: true }).click(); await page.keyboard.press('Meta+z'); await until(what, () => notes() === START) }
try {
  await page.locator('[data-doc="doc1"] button').first().click()
  await page.click('role=tab[name="预览"]')
  await page.waitForSelector('.reading-column .reading h1')
  await page.getByRole('button', { name: '笔记', exact: true }).first().click()
  await chips.first().waitFor()

  // ── 旧写法也收成页码，文件不动 ──
  await until('页码', async () => (await chips.allTextContents()).join() === 'p.2,p.2,p.2')
  assert.equal(await page.locator('[data-note-page] .yi-note-link').innerText(), 'counteract this effect', '嵌在句子里的照旧')
  assert.equal(await page.locator('[data-note-page] .yi-cite-from').innerText(), '4 Why scale，第 3 页')
  await wait(400); await shot('list')
  assert.equal(notes(), START, '光是看不改文件')

  // ── 停上去看原文，点句子增减 ──
  await hover(chips.first())
  assert.match(await card.innerText(), /3\.2 Scaled attention，第 2 页/)
  const lines = card.locator('.yi-cite-line')
  assert.deepEqual(await lines.evaluateAll((l) => l.map((e) => [e.textContent, e.getAttribute('aria-pressed')])), ONE.map((s, i) => [s, String(i === 1)]))
  await shot('card')
  await lines.nth(2).click()
  const two = START.replace('[is much faster and more](#quote)', `[p.2](#quote "${ONE[1]} ${ONE[2]}")`)
  await until('多引一句', () => notes() === two)
  assert.equal(await card.count(), 1, '接着能改')
  await lines.nth(0).click(); await until('再往前一句', () => notes().includes(`[p.2](#quote "${ONE.join(' ')}")`))
  await lines.nth(0).click(); await lines.nth(2).click()
  await until('只剩一句', () => notes().includes(`更快。 [p.2](#quote "${ONE[1]}")`))
  await lines.nth(1).click(); await wait(300); assert(notes().includes(`"${ONE[1]}"`), '至少留一句')

  // ── 放进笔记，再收回来 ──
  await card.getByRole('button', { name: '放进笔记' }).click(); await card.waitFor({ state: 'detached' })
  await until('整段', () => notes().includes(`点积注意力更快。\n\n> ${ONE[1]} [p.2](#quote)\n\n维度大了`))
  await wait(300); await shot('quote')
  await hover(page.locator('[data-note-page] .yi-cite-from').first())
  await card.getByRole('button', { name: '收成出处' }).click()
  await until('收回', () => notes().includes(`点积注意力更快。 [p.2](#quote "${ONE[1]}")\n\n维度大了`))
  // 列表里的一条：放在这一条下面，别的条不受影响
  await hover(chips.nth(1)); await card.getByRole('button', { name: '放进笔记' }).click()
  await until('列表', () => notes().includes(`- 列表二。\n\n> ${ONE[2]} [p.2](#quote)\n\n- 列表三`))
  await page.locator('[data-note-page] .cm-content').getByText('结尾', { exact: true }).click(); await page.keyboard.press('Meta+z')
  await until('撤销一步', () => notes().includes('- 列表二。 [p.2](#quote "It relies'))

  // ── 旧的半句引用：补成整句；上面是表格，不给收 ──
  await hover(page.locator('[data-note-page] .yi-cite-from'))
  assert.equal(await card.getByRole('button', { name: '收成出处' }).count(), 0)
  await shot('partial')
  await card.getByRole('button', { name: '补成整句' }).click()
  await until('补成整句', () => notes().includes(`> ${TWO[0]} [p.3](#mark-old)`))

  // ── 表格里的：能看、能改范围，不能放进笔记，点了也不进格子 ──
  await hover(chips.nth(2))
  assert.equal(await card.getByRole('button', { name: '放进笔记' }).count(), 0)
  await card.locator('.yi-cite-line').nth(1).click()
  await until('表格里改范围', () => notes().includes(`| 更快 | 是。 [p.2](#quote "${ONE[1]} ${ONE[2]}") |`))
  await page.mouse.move(5, 300)
  await chips.nth(2).click(); await wait(200)
  assert.equal(await page.locator('[data-note-page] .yi-cell').count(), 0)
  const lit = () => page.evaluate(() => [...(CSS.highlights.get('yi-mark-now') ?? [])].map((r) => r.toString()).join())
  await until('跳到论文', async () => (await lit()) === `${ONE[1]} ${ONE[2]}`); await shot('jump')

  // ── 光标当它是一个整体：退格整个删 ──
  await page.locator('[data-note-page] .cm-content').getByText('点积注意力更快。').click(); await page.keyboard.press('End'); await page.keyboard.press('Backspace')
  await until('整个删掉', () => notes().includes('点积注意力更快。 \n\n维度大了'))
  await page.keyboard.press('Meta+z'); await until('撤回', () => notes().includes('点积注意力更快。 [p.2](#quote'))

  // ── 划半句：默认补成整句 ──
  await page.evaluate((words) => {
    const w = document.createTreeWalker(document.querySelector('.reading-column .reading'), NodeFilter.SHOW_TEXT)
    for (let n = w.nextNode(); n; n = w.nextNode()) { const i = n.data.indexOf(words); if (i < 0) continue; n.parentElement.scrollIntoView({ block: 'center' }); const r = document.createRange(); r.setStart(n, i); r.setEnd(n, i + words.length); getSelection().removeAllRanges(); getSelection().addRange(r); return }
  }, 'uses a feed-forward')
  await page.getByRole('toolbar', { name: '批注' }).getByRole('button', { name: '记笔记' }).click()
  const slip = page.getByRole('dialog', { name: '记笔记' })
  assert.equal(await slip.locator('[data-slip-quote]').innerText(), ONE[0])
  await slip.getByRole('button', { name: '只要选中的' }).click(); assert.equal(await slip.locator('[data-slip-quote]').innerText(), 'uses a feed-forward')
  await slip.getByRole('button', { name: '补成整句' }).click(); await shot('slip')
  await slip.getByRole('textbox').fill('加性的多一层网络。'); await slip.getByRole('textbox').press('Enter')
  await until('记下', () => new RegExp(`加性的多一层网络。 \\[p\\.2\\]\\(#mark-[\\w-]+ "${ONE[0].replace('.', '\\.')}"\\)`).test(notes()))

  // ── AI 写的：补成整句、收成页码；嵌在句子里的不动 ──
  script = [call('write_notes', { text: '缩放抵消了这个影响。[counteract this effect](#quote)\n\n见 [scale them](#quote)。' }), { content: '写好了。' }]
  await page.getByRole('textbox', { name: '让 AI 改笔记' }).fill('补一句'); await page.keyboard.press('Enter')
  await until('AI 写的', () => notes().includes(`缩放抵消了这个影响。 [p.3](#quote "${TWO[1]}")\n\n见 [scale them](#quote)。`))
  await wait(500); await shot('ai')
  assert.deepEqual(errors, [])
  console.log('引用端到端通过 ' + shots)
} catch (e) { await shot('failed').catch(() => {}); console.error('现场 ' + shots, errors); throw e } finally { await app.close().catch(() => {}); server.close() }
