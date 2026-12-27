// 端到端：对话栏。出处收成页码、停上去看原文；写进笔记的回执能看、能撤销；往上翻不被拉走；停下能重答；改动能撤回；笔记页的发送框和它是同一个。
import { launch } from './launch.mjs'
import { createServer } from 'node:http'
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import assert from 'node:assert/strict'

const data = mkdtempSync(join(tmpdir(), 'yi-ask-'))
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
const app = await launch(data, { LIBRARY_DIR: join(data, 'lib'), LLM_API_KEY: 'fake', LLM_MODEL: 'mock', LLM_BASE_URL: url, AGENT_API_KEY: 'fake', AGENT_MODEL: 'mock', AGENT_BASE_URL: url })
const page = await app.firstWindow()
page.setDefaultTimeout(6000)
const errors = []
page.on('pageerror', (e) => errors.push(e.message))
const wait = (n) => page.waitForTimeout(n)
const notes = () => readFileSync(join(folder, 'yi-notes.md'), 'utf8')
const draft = () => readFileSync(join(folder, 'in.md'), 'utf8')
const until = async (what, test) => { for (let i = 0; i < 100; i++) { if (await test()) return; await wait(50) } throw new Error('等不到：' + what + '\n' + notes()) }
const shot = (name) => page.screenshot({ path: join(shots, `ask-${name}.png`) })
const panel = page.locator('aside[aria-label="右侧面板"]')
const card = page.getByRole('dialog', { name: '原文出处' })
const say = async (text) => { await panel.locator('textarea').fill(text); await page.keyboard.press('Enter') }
const idle = () => panel.getByRole('button', { name: '发送' }).waitFor()
const now = () => page.evaluate(() => [...(CSS.highlights.get('yi-mark-now') ?? [])].map(String).join(''))
// 两份各跑一半，都不长：PART=1 研究，2 笔记页和修改
const runs = (n) => !process.env.PART || process.env.PART === n

try {
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1500, 860))
  await page.locator('[data-doc="doc1"] button').click()
  await page.getByRole('tab', { name: '预览' }).click()
  await page.waitForSelector('.reading-column .reading h1')
  if (!(await panel.count())) await page.locator('button[aria-label="右侧面板"]').click()
  await panel.getByRole('tab', { name: '研究' }).click()
  assert.equal(await panel.locator('textarea').getAttribute('placeholder'), null, '没有默认的占位字')

  if (runs('1')) {
    // ── 出处：边写边看不到半截原话，写完是页码 ──
    script = [call('read', { path: 'doc.md' }), { slow: 25, content: `点积注意力更快。[${ONE[1]}](#quote) 这是为了 [counteract this effect](#quote)。编出来的。[Nobody ever wrote this sentence here.](#quote) 图在[第 3 页](#page-3)。` }]
    await say('为什么更快')
    let leaked = false
    await until('答完', async () => { const t = await panel.locator('[data-turn]').innerText().catch(() => ''); leaked ||= /\[Dot|Dot-product/.test(t); return (await panel.getByRole('button', { name: '复制回答' }).count()) > 0 })
    assert(!leaked, '半截的原话不露出来')
    const chips = panel.locator('.yi-cite')
    await until('页码', async () => (await chips.first().innerText()) === 'p.2')
    assert.equal(await chips.count(), 2)
    assert.equal(await chips.nth(1).innerText(), '原文'); assert.equal(await chips.nth(1).getAttribute('data-lost'), '')
    assert.equal(await panel.locator('a[href="#page-3"]').innerText(), 'p.3')
    await panel.getByRole('link', { name: 'counteract this effect' }).waitFor()
    await panel.getByText(/^看了论文/).click(); await panel.getByText('阅读稿子').waitFor(); await panel.getByText(/^看了论文/).click()
    await chips.first().hover(); await card.waitFor(); await wait(150)
    assert.deepEqual(await card.getByRole('button').allInnerTexts(), ['在论文里看'], '只能看，没有别的按钮')
    assert((await card.innerText()).includes('第 2 页') && (await card.locator('.yi-cite-on').innerText()) === ONE[1]); await shot('card')
    await card.getByRole('button', { name: '在论文里看' }).click()
    await until('论文停在那句', async () => (await now()) === ONE[1])
    await chips.first().click(); assert.equal(await chips.first().getAttribute('data-now'), ''); await shot('now')
    await chips.nth(1).hover(); await card.getByText('稿子里没找到这句话').waitFor(); await page.mouse.move(400, 400); await card.waitFor({ state: 'detached' })

    // ── 写进笔记：回执、撤销、恢复、去看 ──
    script = [call('write_notes', { text: `## 为什么快\n\n能用矩阵乘法。[${ONE[1]}](#quote)` }), { content: '记好了。' }]
    await say('记到笔记里')
    const receipt = panel.locator('[data-receipt]')
    await receipt.getByText('写进笔记「为什么快」').waitFor(); await idle()
    assert.equal(await page.getByText('AI 写进笔记').count(), 0, '看得见回执就不再弹提示')
    assert((await receipt.innerText()).includes('能用矩阵乘法。') && !(await receipt.innerText()).includes('p.2'))
    const written = notes(); assert(written.includes('## 为什么快') && written.includes('[p.2](#quote'), written)
    await receipt.getByRole('button').first().click(); await until('回执里的页码', async () => (await receipt.locator('.yi-cite').innerText()) === 'p.2'); assert.equal(await receipt.getByRole('heading').count(), 0, '标题不重复'); await page.emulateMedia({ colorScheme: 'dark' }); await wait(500); await shot('dark'); await page.emulateMedia({ colorScheme: 'light' }); await wait(200); await shot('receipt')
    await receipt.getByRole('button', { name: '撤销' }).click(); await panel.getByText('已从笔记撤销').waitFor()
    await until('撤销落盘', () => !notes().includes('为什么快') && notes().includes('开头。'))
    await panel.getByRole('button', { name: '恢复' }).click(); await until('恢复', () => notes() === written)
    await receipt.getByRole('button').first().click(); await receipt.getByRole('button', { name: '在笔记里看' }).click()
    await page.locator('[data-note-page] .yi-note-flash').first().waitFor(); await shot('see')
    await page.getByRole('button', { name: '笔记', exact: true }).click(); await page.locator('[data-note-page]').waitFor({ state: 'detached' })

    // ── 滚动：在底部就跟着，往上翻了不拉走；问的那句钉在上面 ──
    script = [{ slow: 12, content: Array.from({ length: 70 }, (_, i) => `第 ${i} 段，说得长一点好让它滚起来。`).join('\n\n') }]
    await say('慢慢讲')
    const box = panel.locator('[data-chat-scroll]')
    const left = () => box.evaluate((e) => e.scrollHeight - e.scrollTop - e.clientHeight)
    await panel.getByText('第 25 段').waitFor(); assert((await left()) < 30, '在底部时跟着走')
    const pinned = await panel.locator('[data-asked]').last().boundingBox(); assert(Math.abs(pinned.y - (await box.boundingBox()).y) < 3, '问的那句钉在上面')
    await box.hover(); await page.mouse.wheel(0, -400); await wait(300)
    const top = await box.evaluate((e) => e.scrollTop); await wait(400)
    const later = await box.evaluate((e) => e.scrollTop); assert(Math.abs(later - top) < 2, `往上翻了就不动：${top} → ${later}`); await shot('away')
    await panel.getByRole('button', { name: '回到最新' }).click(); await until('回到最新', async () => (await left()) < 30)
    await panel.getByRole('button', { name: '停止' }).click(); await panel.getByText('已停止').waitFor()
    script = [{ content: '这次答完了。' }]
    await panel.getByRole('button', { name: '重新回答' }).click(); await panel.getByText('这次答完了').waitFor()
    assert.equal(await panel.getByText('慢慢讲').count(), 1, '换掉没答完的那一条')
    await panel.getByText('慢慢讲').hover(); await panel.getByRole('button', { name: '放回输入框' }).last().click()
    assert.equal(await panel.locator('textarea').inputValue(), '慢慢讲'); await panel.locator('textarea').fill('')
  }

  if (runs('2')) {
    // ── 研究没显示时 AI 写了笔记：弹提示；笔记页的发送框和对话栏同一个 ──
    await page.getByRole('button', { name: '笔记', exact: true }).click()
    const note = page.locator('[data-note-page]')
    await note.locator('.cm-content').waitFor(); await wait(400)
    const frame = async (root) => { const [b, t, g] = [await root.locator('[data-ask-box]').boundingBox(), await root.locator('[data-ask-box] textarea').boundingBox(), await root.locator('[data-ask-box] button[type=submit]').boundingBox()]; return { bottom: b.y + b.height, height: b.height, inset: t.x - b.x, button: [g.width, g.height, b.x + b.width - g.x - g.width] } }
    assert.deepEqual(await frame(note), await frame(panel), '两个发送框一样高、底边对齐')
    assert.equal(await note.locator('textarea').getAttribute('placeholder'), null)
    script = [{ slow: 40, content: '你写了一段开头。' }]
    await note.locator('textarea').fill('我写了什么'); await page.keyboard.press('Enter')
    await note.getByRole('button', { name: '停止' }).waitFor(); assert.equal(await note.locator('textarea').count(), 1, '忙的时候框还在'); await shot('note-busy')
    await note.getByRole('status').getByText('你写了一段开头').waitFor(); await shot('note-said')
    await page.getByRole('button', { name: '笔记', exact: true }).click(); await note.waitFor({ state: 'detached' })
    script = [{ slow: 60, ...call('write_notes', { text: '后台写的一段。' }), content: '先想一想，再动笔写。' }, { content: '写好了。' }]
    await say('记一笔'); await panel.getByRole('tab', { name: '修改' }).click()
    await page.getByText('AI 写进笔记', { exact: true }).waitFor()

    // ── 修改：在原句里看改动，采纳、撤回 ──
    const before = draft()
    script = [{ content: 'plain' }, call('edit', { path: 'doc.md', edits: [{ oldText: 'is much faster and more', newText: 'is far faster and much more' }, { oldText: TWO[1], newText: 'To counteract this effect we scale the products.' }] }), { content: '改好了。' }]
    await say('润色一下')
    const proposal = panel.getByRole('region', { name: '建议改动' })
    await proposal.getByRole('button', { name: '稿子改了 2 处' }).waitFor(); await idle()
    const words = async () => [await proposal.locator('del').allInnerTexts(), (await proposal.locator('ins').allInnerTexts()).map((t) => t.trim())]
    assert.deepEqual(await words(), [['much'], ['far', 'much']])
    await proposal.getByRole('button', { name: /^4 Why scale/ }).click(); assert.deepEqual(await words(), [['them'], ['the products']], '一次只开一节')
    await proposal.getByRole('button', { name: /^3.2 Scaled attention/ }).click()
    await shot('proposal')
    await proposal.locator('[data-change]').first().click(); await until('跳到那一段', async () => (await now()).includes('Dot-product attention is much faster'))
    await proposal.getByRole('button', { name: '采纳' }).click(); await proposal.getByText('已采纳，改了 2 处').waitFor(); await until('写进稿子', () => draft().includes('far faster'))
    await proposal.getByRole('button', { name: '撤回' }).click(); await until('撤回', () => draft() === before)
    await proposal.getByRole('button', { name: '放弃' }).click(); await proposal.getByText('已放弃，稿子没变').waitFor()
    await shot('edit')
  }
  assert.deepEqual(errors, [])
  console.log('对话栏通过', shots)
} catch (e) {
  await page.screenshot({ path: join(data, 'failed.png') }).catch(() => {})
  console.error('现场', data, errors)
  throw e
} finally {
  await app.close()
  server.close()
}
