// 端到端：Agent 对话、偏好、复核疑问、对话记录落盘、从手改学习。
// 第一部分不需要模型服务；设置环境变量 LIVE_CHAT=1 时再用项目 .env 里的模型实测（只发送下面自造的文稿）。
import { _electron as electron } from 'playwright-core'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parse } from 'dotenv'
import assert from 'node:assert/strict'

const live = !!process.env.LIVE_CHAT
const data = mkdtempSync(join(tmpdir(), 'yi-chat-'))
const lib = join(data, 'lib')
const folder = join(lib, 'doc1')
mkdirSync(folder, { recursive: true })
const body = ['# Chat Probe', '> Authors: A. Writer', '# Abstract', 'We model growth with a simple rule.', '# Method', 'The growth rate follows the equation below.', '$$g = r N (1 - N / K) : \\text{where r is the intrinsic growth rate of the population and K is the carrying capacity}$$', '# Results', 'Estimated values are reported for every season.']
const bodyText = body.join('\n\n') + '\n'
writeFileSync(join(folder, 'in.md'), bodyText)
writeFileSync(join(folder, 'review-baseline.txt'), bodyText) // 复核结果 = 现在的稿子：没有手改
copyFileSync(new URL('./fixtures/sample.pdf', import.meta.url), join(folder, '00_original.pdf')) // 让对话 Agent 能开 PDF 页面窗口
writeFileSync(join(folder, 'document.json'), JSON.stringify({ title: 'Probe', stage: 'ready', updated: new Date().toISOString(), reviewQuestions: 2 }))
writeFileSync(join(folder, 'review-questions.json'), JSON.stringify([{ where: 'We model growth', question: '这句是摘要还是引言？' }, { where: 'Estimated values', question: '这里要不要加小标题？' }]))
// 上次的对话记录（重启后应当还在；没处理完的提议只剩状态）
writeFileSync(join(folder, 'chat.json'), JSON.stringify([
  { role: 'user', text: '上次：把作者行补全' },
  { role: 'agent', text: '上次：已补全。', proposal: { state: 'applied' }, remembered: [{ preference: { id: 'old', text: '作者行写全称', enabled: true, createdAt: '', source: 'chat' }, removed: true }] },
  { role: 'user', text: '上次：再改一处' },
  { role: 'agent', text: '上次：改好了。', proposal: { state: 'expired' } }
]))
// 第二篇：用户相对复核结果手改了三处（Fig. → Figure）
const caps = (label) => ['# Learn Probe', '> Authors: A. Writer', '# Results', `${label} 1. Women over time in the sample.`, 'Some text between the figures that stays the same.', `${label} 2. Men over time in the sample.`, 'More text that stays the same here too.', `${label} 3. Everyone over time in the sample.`].join('\n\n') + '\n'
mkdirSync(join(lib, 'doc2'))
writeFileSync(join(lib, 'doc2', 'in.md'), caps('Figure'))
writeFileSync(join(lib, 'doc2', 'review-baseline.txt'), caps('Fig.'))
writeFileSync(join(lib, 'doc2', 'document.json'), JSON.stringify({ title: 'Learn', stage: 'ready', updated: new Date(0).toISOString() }))

const env = { LIBRARY_DIR: lib }
if (live) {
  const mine = parse(readFileSync(new URL('../.env', import.meta.url), 'utf8'))
  Object.assign(env, { LLM_BASE_URL: mine.AGENT_BASE_URL || mine.LLM_BASE_URL, LLM_MODEL: mine.AGENT_MODEL || mine.LLM_MODEL, LLM_API_KEY: mine.AGENT_API_KEY || mine.LLM_API_KEY })
}
writeFileSync(join(data, '.env'), Object.entries(env).map(([k, v]) => `${k}="${v}"`).join('\n'))

// 开发模式会读项目根目录的 .env；不实测模型时显式清空密钥，模拟「没配模型」
const launch = () => electron.launch({ args: ['.', `--user-data-dir=${data}`], env: { ...process.env, ...(live ? {} : { LLM_API_KEY: '', AGENT_API_KEY: '' }) } })
let app = await launch()
let page = await app.firstWindow()
const errors = []
const watch = () => { page.on('pageerror', (e) => errors.push(e.message)); page.on('console', (m) => m.type() === 'error' && errors.push(m.text())) }
watch()
const wait = (n = 300) => page.waitForTimeout(n)
process.on('uncaughtException', async (e) => { console.error(e); await page.screenshot({ path: join(data, 'failed.png') }).catch(() => {}); console.error('现场', join(data, 'failed.png')); await app.close(); process.exit(1) })
const read = () => page.evaluate(() => window.yi.library.read('doc1', 'in.md'))
const panel = () => page.locator('aside[aria-label="Agent 对话"]')
const prefs = () => JSON.parse(readFileSync(join(data, 'preferences.json'), 'utf8'))
const openDoc = async (name) => { await page.click(`[data-sidebar="menu-button"]:has-text("${name}")`); await page.waitForSelector('role=tab[name="编辑"]'); await page.click('role=tab[name="编辑"]') }
// 面板是懒加载的，打开文档后先等一会儿；确实没开（上次是收起的）才点按钮
const ensurePanel = async () => {
  const shown = await panel().waitFor({ timeout: 2500 }).then(() => true, () => false)
  if (!shown) await page.locator('button[aria-label="Agent 对话"]').click()
  await panel().waitFor()
}

await openDoc('Probe')
await ensurePanel()

// ── 上次的对话记录恢复 ──
await panel().getByText('上次：把作者行补全').waitFor()
await panel().getByText('上次：已补全。').waitFor()
await panel().getByText('改动已采纳').waitFor()
await panel().getByText(/已删除偏好：作者行写全称/).waitFor()
await panel().getByText('改动已过期（重启后无法再采纳）').waitFor()
assert.equal(await panel().getByRole('button', { name: '采纳' }).count(), 0, '恢复的提议不能再采纳')

// ── 复核疑问 ──
await panel().getByText('复核时有 2 处拿不准').waitFor()
await panel().getByText('这句是摘要还是引言？').click()
assert.match(await panel().locator('textarea').inputValue(), /^关于「We model growth」（这句是摘要还是引言？）：/, '点疑问把它带进输入框')
await panel().getByRole('button', { name: '忽略这一条' }).first().click({ force: true }); await wait(300)
await panel().getByText('复核时有 1 处拿不准').waitFor()
assert.equal(JSON.parse(readFileSync(join(folder, 'review-questions.json'), 'utf8')).length, 1)
await panel().getByText('全部忽略').click(); await wait(300)
assert.equal(existsSync(join(folder, 'review-questions.json')), false, '全部忽略后文件删掉')
assert.equal(JSON.parse(readFileSync(join(folder, 'document.json'), 'utf8')).reviewQuestions, undefined)
assert.equal(await panel().getByText(/手改了/).count(), 0, '没手改过，不显示学习提示')

// ── 新对话：清掉记录文件 ──
assert.equal(existsSync(join(folder, 'chat.json')), true)
await panel().getByRole('button', { name: '新对话' }).click(); await wait(500)
assert.equal(existsSync(join(folder, 'chat.json')), false, '新对话清掉落盘的记录')
await panel().getByText('上次：把作者行补全').waitFor({ state: 'detached' })
await page.screenshot({ path: join(data, 'chat-empty.png') })

// ── 偏好设置：加、改、停用、删，没有数量和长度上限 ──
await page.getByText('设置', { exact: true }).first().click(); await wait(400)
await page.getByRole('tab', { name: '偏好' }).click()
await page.getByText('还没有偏好').waitFor()
const add = page.getByPlaceholder(/自己写一条/)
await add.fill('目录一律删掉'); await add.press('Enter'); await wait(400)
const rows = page.locator('[role=dialog] input[type=text], [role=dialog] input:not([type])') // 各条偏好 + 最后一个「添加」输入框
await page.waitForFunction(() => document.querySelectorAll('[role=dialog] input[type=text], [role=dialog] input:not([type])').length === 2)
assert.equal(await rows.first().inputValue(), '目录一律删掉')
assert.deepEqual(prefs().map((p) => [p.text, p.enabled, p.source]), [['目录一律删掉', true, 'manual']])
await add.fill('目录一律删掉。'); await add.press('Enter'); await wait(300)
assert.equal(prefs().length, 1, '重复的不再添加')
const long = '很长的一条偏好：' + '内容'.repeat(300)
await add.fill(long); await add.press('Enter'); await wait(400)
assert.equal(prefs()[1].text, long, '长度不设上限')
const row = rows.first()
await row.fill('目录和图目录一律删掉'); await row.blur(); await wait(400)
assert.equal(prefs()[0].text, '目录和图目录一律删掉')
await page.getByRole('switch', { name: '启用' }).first().click(); await wait(300)
assert.equal(prefs()[0].enabled, false)
await page.getByRole('button', { name: '删除' }).first().click(); await wait(300)
await page.getByRole('button', { name: '删除' }).first().click(); await wait(300)
assert.equal(prefs().length, 0)
await page.keyboard.press('Escape'); await wait(300)

// ── 没配模型时发消息：给出看得懂的原因，面板不卡住 ──
if (!live) {
  await panel().locator('textarea').fill('把标题改一下')
  await panel().getByRole('button', { name: '发送' }).click()
  await panel().getByText('请先在设置中配置复核模型').waitFor()
  assert.equal(await panel().getByRole('button', { name: '发送' }).count(), 1, '出错后恢复成可发送')
  await wait(700)
  assert.equal(JSON.parse(readFileSync(join(folder, 'chat.json'), 'utf8')).length, 2, '出错的这一轮也记下了')
}

// ── 从手改里学习：第二篇相对复核结果手改了三处 ──
await openDoc('Learn')
await ensurePanel()
await panel().getByText('你相对复核结果手改了 3 处').waitFor({ timeout: 10_000 })
const learnBtn = panel().getByRole('button', { name: '学习', exact: true })
if (!live) {
  await learnBtn.click()
  await panel().getByText('请先在设置中配置复核模型').waitFor()
  assert.equal(readFileSync(join(lib, 'doc2', 'review-baseline.txt'), 'utf8').includes('Fig. 1.'), true, '学习失败时基线不动，下次还能学')
}

// ── 真实模型 ──
if (live) {
  await learnBtn.click()
  await panel().getByText(/看了你手改的 3 处/).waitFor({ timeout: 180_000 })
  await panel().getByText(/你相对复核结果手改了/).waitFor({ state: 'detached' })
  assert.equal(readFileSync(join(lib, 'doc2', 'review-baseline.txt'), 'utf8'), caps('Figure'), '学完后基线更新为当前稿子')
  console.log('学到的偏好：', JSON.stringify(prefs().map((p) => p.text)))
  await page.evaluate(async () => { for (const p of await window.yi.memory.list()) await window.yi.memory.remove(p.id) })

  await openDoc('Probe')
  await ensurePanel()
  await panel().locator('textarea').fill('把公式后面的说明文字拆到公式外面，格式是「$公式$: 说明」。以后遇到这种情况都这么处理。')
  await panel().getByRole('button', { name: '发送' }).click()
  await panel().getByRole('button', { name: '采纳' }).waitFor({ timeout: 180_000 })
  await panel().getByText(/已记住：/).first().waitFor({ timeout: 30_000 })
  assert.ok(prefs().length >= 1 && prefs().every((p) => p.source === 'chat'), '自动记住并落盘')
  const before = await read()
  await panel().getByRole('button', { name: '采纳' }).click(); await wait(1500)
  const after = await read()
  assert.notEqual(after, before, '采纳后稿子变了')
  assert.doesNotMatch(after, /\\text\{where r is/, '说明文字已拆出公式')
  assert.match(after, /carrying capacity/, '说明文字没丢')
  await panel().getByText('已采纳').waitFor()
  assert.equal(await page.evaluate((t) => window.yi.chat.changes('doc1', t), after), 0, '采纳的改动不算用户手改（基线跟着变）')
  // 撤销记住
  await panel().getByRole('button', { name: '撤销' }).first().click(); await wait(400)
  await panel().getByText(/已删除偏好：/).first().waitFor()
  // 第二轮：接着同一段对话再改一处；这一轮的提议不去采纳，重启后应变成「已过期」
  await panel().locator('textarea').fill('把 Results 标题改成 Findings')
  await panel().getByRole('button', { name: '发送' }).click()
  await panel().getByRole('button', { name: '采纳' }).last().waitFor({ timeout: 180_000 })
  await page.screenshot({ path: join(data, 'chat-live.png') })
  await wait(800)
  const saved = readFileSync(join(folder, 'chat.json'), 'utf8')
  assert.ok(JSON.parse(saved).length >= 4, '对话记录已落盘')
  assert.ok(!saved.includes('Findings\\n') && !/"(base|after)"/.test(saved), '落盘的记录不含整篇稿子')
  assert.ok(JSON.parse(saved).some((m) => m.proposal?.state === 'expired'), '没处理的提议存成「已过期」')

  // 重启：对话记录还在，Agent 能接着聊
  await app.close()
  app = await launch(); page = await app.firstWindow(); watch()
  await openDoc('Probe')
  await ensurePanel()
  await panel().getByText('把 Results 标题改成 Findings').waitFor()
  await panel().getByText('改动已过期（重启后无法再采纳）').last().waitFor()
  await panel().locator('textarea').fill('我上一条消息让你把 Results 改成了什么？只回答那个词，不要改稿。')
  await panel().getByRole('button', { name: '发送' }).click()
  await panel().getByText(/Findings/).last().waitFor({ timeout: 120_000 })
  await wait(500)
  await page.screenshot({ path: join(data, 'chat-resumed.png') })
}

const real = errors.filter((e) => !/Autofill|DevTools/.test(e))
assert.deepEqual(real, [], '界面没有报错')
console.log('通过', live ? '（含真实模型）' : '', '截图：', data)
await app.close()
