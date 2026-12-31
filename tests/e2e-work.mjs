// 端到端：目标和任务的状态条、「/」菜单、暂停、继续、补充说明、结束。模型是本地假的，内容都是自造的。
import { launch as launchApp, turnTo } from './launch.mjs'
import { createServer } from 'node:http'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import assert from 'node:assert/strict'

const data = mkdtempSync(join(tmpdir(), 'yi-work-'))
const folder = join(data, 'lib', 'doc1')
mkdirSync(folder, { recursive: true })
writeFileSync(join(folder, 'in.md'), '# Work Probe\n\nThe frist sentence has a typo.\n\nAnother paragraph.\n')
writeFileSync(join(folder, 'document.json'), JSON.stringify({ title: 'Probe', stage: 'ready', updated: new Date().toISOString() }))

const frame = (delta, finish_reason) => 'data: ' + JSON.stringify({ id: 'x', model: 'mock', choices: [{ index: 0, delta, finish_reason }] }) + '\n\n'
let calls = 0
const tool = (name, args) => ({ tool_calls: [{ index: 0, id: 'c' + ++calls, type: 'function', function: { name, arguments: JSON.stringify(args) } }] })
const sure = (value) => ({ value, confidence: 1 })
const script = [] // 依次给出的回答；'hold' 是一直不回
const asked = []
const server = createServer(async (req, res) => {
  let body = ''
  for await (const part of req) body += part
  const input = JSON.parse(body)
  const names = (input.tools ?? []).map((t) => t.function.name)
  let answer
  if (names.includes('submit_plan_semantic_assessment')) {
    answer = tool('submit_plan_semantic_assessment', { steps: [0, 1, 2].map((index) => ({ index, specific: sure(true), actionCount: sure('one'), outputCount: sure('one'), verificationCount: sure('one'), hiddenSubtasks: sure(false) })) })
  } else {
    asked.push(JSON.stringify(input.messages))
    answer = await (script.shift() ?? { content: '好的。' })
  }
  if (answer === 'hold') return
  res.writeHead(200, { 'content-type': 'text/event-stream' })
  res.end(frame(answer, null) + frame({}, answer.tool_calls ? 'tool_calls' : 'stop') + 'data: [DONE]\n\n')
})
await new Promise((done) => server.listen(0, '127.0.0.1', done))
const url = 'http://127.0.0.1:' + server.address().port + '/v1'
const launch = () => launchApp(data, { LIBRARY_DIR: join(data, 'lib'), LLM_API_KEY: 'fake', LLM_MODEL: 'mock', LLM_BASE_URL: url, AGENT_API_KEY: 'fake', AGENT_MODEL: 'mock', AGENT_BASE_URL: url })
let app = await launch()
let page = await app.firstWindow()
const errors = []
const watch = () => page.on('pageerror', (e) => errors.push(e.message))
watch()
process.on('uncaughtException', async (e) => { console.error(e); await page.screenshot({ path: join(data, 'failed.png') }).catch(() => {}); console.error('现场', join(data, 'failed.png')); await app.close(); process.exit(1) })
const panel = () => page.locator('aside[aria-label="右侧面板"]')
const box = () => panel().getByRole('textbox')
const bar = () => panel().locator('[data-work-bar]')
const menu = () => panel().getByRole('listbox', { name: '命令' })
const options = () => menu().getByRole('option').evaluateAll((els) => els.map((el) => el.firstElementChild.textContent))
const shot = (name) => page.screenshot({ path: join(data, name + '.png') })
const until = async (test, what) => { for (let i = 0; i < 200; i++) { if (await test()) return; await page.waitForTimeout(40) } throw new Error('等不到：' + what) }
const openPanel = async () => {
  await page.click('[data-sidebar="menu-button"]:has-text("Probe")')
  await page.waitForSelector('role=tab[name="编辑"]')
  if (!(await panel().waitFor({ timeout: 2500 }).then(() => true, () => false))) await page.locator('button[aria-label="右侧面板"]').click()
  await turnTo(panel(), '修改')
  await box().waitFor()
}

await openPanel()

// ── 「/」菜单：键盘上下、收起、选中 ──
await box().click()
await page.keyboard.type('/')
await menu().waitFor()
assert.deepEqual(await options(), ['/goal'])
await page.waitForTimeout(300)
await shot('menu')
await page.keyboard.press('Escape')
assert.equal(await menu().count(), 0)
assert.equal(await box().inputValue(), '/')
await page.keyboard.type('g')
await page.keyboard.press('Enter')
assert.equal(await box().inputValue(), '/goal ')
assert.ok(await panel().getByRole('button', { name: '发送' }).isDisabled(), '只有命令没有内容时不能发')

// ── 定一个目标：状态条、步骤 ──
script.push(tool('yi_enable_tasks', {}), tool('task_plan', { title: '核对', objective: '核对稿子', acceptance_criteria: ['标题无误'], initial_steps: ['核对标题', '核对第一段', '核对第二段'] }), 'hold')
await page.keyboard.type('把错字都改对')
await page.keyboard.press('Enter')
await bar().getByText('进行中').waitFor()
await bar().getByText('把错字都改对').waitFor()
await bar().getByText('0/3').waitFor({ timeout: 15000 })
assert.ok(!(await panel().textContent()).includes('/goal'), '对话里显示标签，不显示斜杠命令')
assert.ok(!asked[0].includes('/goal'), '发给模型的话不带命令')
await bar().getByRole('button', { name: '任务步骤' }).click()
assert.equal(await bar().getByRole('listitem').count(), 3)
await page.waitForTimeout(300)
await shot('running')
await until(() => script.length === 0, '第三次请求')

// ── 关掉窗口再打开（应用没退出）：正在做的这一轮接回来，之后的进展照样显示 ──
const reopen = async () => {
  await Promise.all([page.waitForEvent('close'), app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].close())])
  const next = app.waitForEvent('window')
  await app.evaluate(({ app }) => { app.emit('activate') })
  page = await next
  watch()
  await openPanel()
}
await reopen()
await bar().getByText('进行中').waitFor()
assert.equal(await bar().getByRole('button', { name: /^暂停/ }).count(), 0, '状态条上不再有第二个暂停')
await panel().getByRole('button', { name: '暂停', exact: true }).waitFor()
assert.equal(await panel().getByRole('button', { name: '停止' }).count(), 0, '目标在做时只有一个停法')
assert.equal(await panel().getByText('把错字都改对').count(), 2, '重开窗口后，说过的话还在')
assert.equal(await panel().getByLabel('Agent 执行过程').count(), 1, '重开窗口后，看得到正在做的过程')
await page.waitForTimeout(300)
await shot('reopened')

// ── 用命令暂停；重开应用后还在，不会多出重复的消息 ──
await box().click()
await page.keyboard.type('/')
assert.deepEqual(await options(), ['/pause', '/stop'])
await page.keyboard.press('ArrowDown')
assert.match(await menu().locator('[aria-selected=true]').textContent(), /^\/stop/)
await page.keyboard.press('ArrowUp')
await page.keyboard.press('Enter')
await bar().getByText('已暂停').waitFor()
await panel().getByRole('button', { name: '继续', exact: true }).waitFor()
const said = () => panel().getByText('把错字都改对').count()
await page.waitForTimeout(600)
assert.equal(await said(), 2) // 消息和状态条各一处
await turnTo(panel(), '提问')
assert.equal(await bar().count(), 0, '研究里没有目标')
await turnTo(panel(), '修改')
await bar().waitFor()
await page.waitForTimeout(300)
assert.equal(await said(), 2, '切回来不重复')
await app.close()
app = await launch()
page = await app.firstWindow()
watch()
await openPanel()
await bar().getByText('已暂停').waitFor()
await bar().getByText('0/3').waitFor()
assert.equal(await said(), 2, '重开后不重复')

// ── 停着时随口说的话是普通消息，目标还在 ──
script.push({ content: '普通回答。' })
await box().fill('第二段讲什么')
await page.keyboard.press('Enter')
await panel().getByText('普通回答。').waitFor()
await bar().getByText('已暂停').waitFor()

// ── 继续：它要资料，停下等补充；下一句话就是补充 ──
script.push({ content: '第二段的出处是什么？', ...tool('yi_blocked', {}) })
await bar().getByRole('button', { name: '继续目标' }).click()
await bar().getByText('等你补充').waitFor()
assert.ok(asked.at(-1).includes('第二段讲什么'), '暂停期间说过的话也要交给它')
assert.equal(await panel().getByRole('alert').count(), 0, '等补充不算出错')
assert.match(await box().getAttribute('placeholder'), /补充说明/)
await page.waitForTimeout(300)
await shot('waiting')
script.push('hold')
await box().fill('出处是 Smith 2020')
await page.keyboard.press('Enter')
await bar().getByText('进行中').waitFor()
await until(() => script.length === 0, '补充后的请求')
assert.ok(asked.at(-1).includes('Smith 2020'))

// ── 结束：状态条没了，进度也删掉 ──
await bar().getByRole('button', { name: '结束目标' }).click()
await bar().waitFor({ state: 'detached' })
await panel().getByRole('button', { name: '发送' }).waitFor()
await until(() => !existsSync(join(folder, '.chat', 'workflow.json')) && !existsSync(join(folder, '.chat', 'workflow.sqlite')), '清掉进度')
assert(!['workflow-steps.json', 'workflow.md'].some((f) => existsSync(join(folder, '.chat', f))), '步骤和半成品一起清掉')

// ── 做完的目标：给出改动，留一句话 ──
script.push(tool('edit', { path: 'doc.md', edits: [{ oldText: 'frist', newText: 'first' }] }), 'hold')
await box().fill('/goal 改掉 frist')
await page.keyboard.press('Enter')
await until(() => script.length === 0, '改完之后的请求')
await panel().getByRole('button', { name: '暂停', exact: true }).click()
await bar().getByText('已暂停').waitFor()
await panel().getByRole('button', { name: '继续', exact: true }).waitFor()
script.push(tool('update_goal', { status: 'complete' }), { content: '错字改好了。' })
await box().fill('、resume') // 中文输入法出的顿号也认
await page.keyboard.press('Enter')
await panel().getByText('目标已达成').waitFor()
await bar().waitFor({ state: 'detached' })
await panel().getByRole('button', { name: '采纳' }).click()
await until(() => readFileSync(join(folder, 'in.md'), 'utf8').includes('The first sentence'), '暂停前做到一半的改动也在')
await page.waitForTimeout(500)
await shot('done')

// ── 找疑似断段：工具读的是稿子现在的内容，结果交给模型 ──
await page.evaluate(() => window.yi.chat.reset('doc1', 'edit'))
const cut = '# Work Probe\n\n## Method\n\nWe asked every participant to report the\n\naverage hours of sleep.\n'
script.push({ content: 'plain' }, tool('find_breaks', {}), { content: '有一处断开了。' })
const found = await page.evaluate((text) => window.yi.chat.send('doc1', { file: 'in.md', text, message: '有没有被截断的段落' }), cut)
assert.equal(found.reply, '有一处断开了。')
assert.equal(found.proposal, undefined, '只查不改')
assert.match(asked.at(-1), /共 1 处可疑[^]*第 5 行[^]*接第 7 行/)

// ── 没写命令，Agent 自己判断要分步做：一样有状态条和步骤 ──
await page.evaluate(() => window.yi.chat.reset('doc1', 'edit'))
script.push({ content: 'tasks' }, tool('task_plan', { title: '核对', objective: '逐段核对', acceptance_criteria: ['核对完'], initial_steps: ['看标题', '看第一段', '看第二段'] }), 'hold')
await box().fill('逐段核对全文')
await page.keyboard.press('Enter')
await bar().getByText('0/3').waitFor({ timeout: 15000 })
assert.equal(await bar().getAttribute('aria-label'), '任务，进行中')
await bar().getByRole('button', { name: '结束任务' }).click()
await bar().waitFor({ state: 'detached' })

// ── 普通消息和研究里的提问：关窗时还没答完，重开后接着显示，答完照样进对话 ──
let release
const later = (content) => new Promise((done) => { release = () => done({ content }) })
await page.evaluate(() => window.yi.chat.reset('doc1', 'edit'))
await reopen()
for (const [tab, name, before] of [['修改', '普通问题', [{ content: 'plain' }]], ['提问', '研究问题', []]]) {
  await turnTo(panel(), tab)
  script.push(...before, later(name + '答完了'))
  await box().fill(name)
  await page.keyboard.press('Enter')
  await until(() => script.length === 0, name + '的请求')
  await reopen()
  await turnTo(panel(), tab)
  await panel().getByText(name, { exact: true }).waitFor()
  await panel().getByRole('button', { name: '暂停' }).waitFor()
  release()
  await panel().getByText(name + '答完了').waitFor()
  await panel().getByRole('button', { name: '发送' }).waitFor()
  await page.waitForTimeout(600)
  assert.equal(await panel().getByText(name, { exact: true }).count(), 1, name + '不重复')
}

// ── 日志不带目标的内容 ──
const log = readFileSync(join(process.env.YI_LOG_DIR ?? join(data, 'logs'), 'main.log'), 'utf8')
for (const secret of ['把错字都改对', 'Smith 2020', '核对第一段', 'report the']) assert.ok(!log.includes(secret), '日志里不能有：' + secret)
assert.deepEqual(errors, [])
console.log('目标与任务通过', data)
await app.close()
server.closeAllConnections()
server.close()
