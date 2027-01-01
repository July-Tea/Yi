// 端到端：批注同步到另一种语言。划在英文上，中文里也标着（两个方向）；分成几截；重开不再问；连不上时标到句子；关了开关不问。
import { launch } from './launch.mjs'
import { createHash } from 'node:crypto'
import { createServer } from 'node:http'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import assert from 'node:assert/strict'

const data = mkdtempSync(join(tmpdir(), 'yi-twins-'))
const shots = process.env.SHOTS ?? data
const folder = join(data, 'lib', 'doc1')
mkdirSync(folder, { recursive: true })
const PAIRS = [
  ['# Twin probe', '# 对应测试'],
  ['Role theory is old. We rely on role theory in this study.', '角色理论由来已久。本研究依据角色理论展开。'],
  ['High-skill workers engaged in analysis gain the most from it. Others gain less.', '从事分析工作的高技能工人获益最多。其他人获益较少。'],
  ['Dot products grow large in magnitude. We scale them.', '点积的数值会变得很大。我们对其进行缩放。'],
  ['The final paragraph closes the argument. Nothing follows.', '最后一段收束论证。其后再无内容。']
]
const hash = (t) => createHash('sha256').update(t).digest('hex').slice(0, 16)
writeFileSync(join(folder, 'in.md'), PAIRS.map((p) => p[0]).join('\n\n') + '\n')
writeFileSync(join(folder, 'in_translated.md'), PAIRS.map((p) => p[1]).join('\n\n') + '\n')
writeFileSync(join(folder, 'in.yi.json'), JSON.stringify({ language: '简体中文', model: 'mock', total: PAIRS.length, entries: PAIRS.map(([s, t]) => ({ hash: hash(s), text: t })) }))
writeFileSync(join(folder, 'document.json'), JSON.stringify({ title: 'Twin probe', stage: 'ready', updated: new Date().toISOString() }))

const answers = { 'role theory': [{ text: '角色理论', before: '本研究依据' }], 'High-skill workers engaged': [{ text: '从事', before: '' }, { text: '高技能工人', before: '分析工作的' }], '缩放': [{ text: 'scale', before: 'We ' }], 'final paragraph': [{ text: '最后一段', before: '' }] }
const seen = []
let down = false
const server = createServer(async (req, res) => {
  let body = ''
  for await (const b of req) body += b
  const { messages, stream } = JSON.parse(body)
  const user = messages.at(-1).content
  const picked = typeof user === 'string' && /⟦(.+)⟧/.exec(user)?.[1]
  if (picked) seen.push(picked)
  if (down) return void res.writeHead(500).end('{}')
  const content = picked ? JSON.stringify({ parts: answers[picked] ?? [] }) : '答好了。'
  if (!stream) return void res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content } }] }))
  res.writeHead(200, { 'content-type': 'text/event-stream' })
  for (const [delta, finish_reason] of [[{ content }, null], [{}, 'stop']]) res.write('data: ' + JSON.stringify({ id: 't', model: 'mock', choices: [{ index: 0, delta, finish_reason }] }) + '\n\n')
  res.end('data: [DONE]\n\n')
})
await new Promise((r) => server.listen(0, '127.0.0.1', r))
const url = `http://127.0.0.1:${server.address().port}/v1`
const errors = []
let app, page
const start = async (more = {}) => {
  app = await launch(data, { LIBRARY_DIR: join(data, 'lib'), LLM_API_KEY: 'fake', LLM_MODEL: 'mock', LLM_BASE_URL: url, AGENT_API_KEY: 'fake', AGENT_MODEL: 'mock', AGENT_BASE_URL: url, ...more })
  page = await app.firstWindow()
  page.setDefaultTimeout(6000)
  page.on('pageerror', (e) => errors.push(e.message))
  await page.locator('[data-doc="doc1"] button').first().click()
  await page.getByRole('tab', { name: '预览' }).click()
  await page.waitForSelector('.reading-column .reading h1')
}
const until = async (what, test) => { for (let i = 0; i < 100; i++) { if (await test()) return; await page.waitForTimeout(50) } throw new Error('等不到：' + what) }
const lit = (name) => page.evaluate((n) => [...(CSS.highlights.get(n) ?? [])].map(String), name)
const is = (name, want) => until(`${name} = ${JSON.stringify(want)}`, async () => JSON.stringify(await lit(name)) === JSON.stringify(want))
const title = (t) => page.locator('.reading-column .reading h1', { hasText: t }).waitFor()
const flip = async (t) => { await page.getByRole('button', { name: /译文|原文/ }).filter({ visible: true }).first().click(); await title(t) }
const pick = async (row, text, last = false) => {
  await page.evaluate(([row, text, last]) => {
    const p = document.querySelectorAll('.reading-column .reading > p')[row - 1]
    const node = p.firstChild
    const i = last ? node.data.lastIndexOf(text) : node.data.indexOf(text)
    const r = document.createRange(); r.setStart(node, i); r.setEnd(node, i + text.length)
    getSelection().removeAllRanges(); getSelection().addRange(r)
  }, [row, text, last])
  await page.getByRole('toolbar', { name: '批注' }).waitFor()
}
const bar = (name) => page.getByRole('toolbar', { name: '批注' }).getByRole('button', { name })
const marks = () => JSON.parse(readFileSync(join(folder, 'annotations.json'), 'utf8'))
try {
  await start()
  // 高亮：第二次出现的那处；还没切过去就已经问好
  await pick(1, 'role theory', true); await page.keyboard.press('Meta+Shift+KeyH')
  await is('yi-mark-yellow', ['role theory'])
  await until('后台先问', () => seen.includes('role theory'))
  // 评论：散成两截
  await pick(2, 'High-skill workers engaged'); await bar('评论').click()
  await page.getByRole('dialog', { name: '评论' }).locator('textarea').fill('谁获益最多'); await page.keyboard.press('Enter')
  await is('yi-comment', ['High-skill workers engaged'])
  await page.keyboard.press('Escape')
  await flip('对应测试')
  await is('yi-mark-yellow', ['角色理论']); await is('yi-comment', ['从事', '高技能工人'])
  assert.equal(await page.evaluate(() => [...CSS.highlights.get('yi-mark-yellow')][0].startOffset), 14, '是第二处')
  await page.screenshot({ path: join(shots, 'twins.png') })
  // 译文里点第二截，开的是同一条评论
  const spot = await page.evaluate(() => { const r = [...CSS.highlights.get('yi-comment')][1].getClientRects()[0]; return [r.left + r.width / 2, r.top + r.height / 2] })
  await page.mouse.click(...spot)
  await page.getByRole('dialog', { name: '评论' }).getByText('谁获益最多').waitFor()
  assert.deepEqual(await lit('yi-mark-now'), ['从事', '高技能工人']); await page.keyboard.press('Escape')
  // 在译文上给同一处换色：改的是那一条，不另加
  await pick(1, '角色理论', true); await page.getByRole('toolbar', { name: '批注' }).getByRole('button').nth(1).click()
  await until('换色', () => marks().length === 2 && marks()[0].color !== 'yellow'); assert.equal(marks()[0].side, 'source')
  // 反过来：在译文上问 AI
  await pick(3, '缩放'); await bar('问 AI').click()
  const card = page.getByRole('dialog', { name: '问 AI' })
  await card.locator('textarea').fill('为什么'); await page.keyboard.press('Enter'); await card.getByText('答好了').waitFor(); await page.keyboard.press('Escape')
  await flip('Twin probe')
  await is('yi-asked', ['scale'])
  const asked = seen.length
  assert.equal(new Set(seen).size, asked, '每处只问一次：' + seen)
  await until('存下来', () => existsSync(join(folder, 'yi-twins.json')) && Object.keys(JSON.parse(readFileSync(join(folder, 'yi-twins.json'), 'utf8'))).length === 3)
  await app.close()

  // 重开：不再问；连不上时先标那一句
  down = true
  await start(); await is('yi-asked', ['scale']); assert.equal(seen.length, asked, '存过的不再问')
  await pick(4, 'final paragraph'); await page.keyboard.press('Meta+Shift+KeyH')
  await until('问了但没成', () => seen.length > asked)
  await flip('对应测试')
  const color = marks().at(-1).color
  await is(`yi-near-${color}`, ['最后一段收束论证。'])
  await page.screenshot({ path: join(shots, 'near.png') })
  // 网络恢复：不用任何操作，自己补上
  down = false
  const tried = seen.length
  const cached = readFileSync(join(folder, 'yi-twins.json'), 'utf8')
  await page.evaluate(() => window.dispatchEvent(new Event('online')))
  await until('恢复后补问', async () => (await lit(`yi-mark-${color}`)).includes('最后一段'))
  assert.equal(seen.length, tried + 1, '只补问一次')
  await app.close()
  // 撤掉刚补上的那条，再断网开一次：欠着的重开后接着问
  writeFileSync(join(folder, 'yi-twins.json'), cached)
  down = true
  await start(); await until('欠着', () => seen.length > tried + 1)
  await app.close()

  // 关着：不问，照样标到句子；开着：补上
  down = false
  const before = seen.length
  await start({ SYNC_MARKS: '0' }); await is(`yi-near-${color}`, ['最后一段收束论证。']); await page.waitForTimeout(300); assert.equal(seen.length, before, '关了就不问')
  await app.close()
  await start(); await until('补上', async () => (await lit(`yi-mark-${color}`)).includes('最后一段')); assert.deepEqual(await lit(`yi-near-${color}`), [])
  assert.deepEqual(errors, [])
  console.log('通过', shots)
} catch (e) { await page?.screenshot({ path: join(shots, 'failed.png') }).catch(() => {}); console.error('现场', shots, seen, errors); throw e } finally { await app?.close().catch(() => {}); server.close() }
