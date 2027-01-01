// 端到端：转录。ENGINE=claude、codex 时由（假的）Claude Code、Codex 来做，走的每一步都要和接口模型一样；中途改了设置也不换。
// 定目标 → Agent 看页、裁图、写稿 → 要联网时在页面上点头 → 暂停、重开窗口后续做 → 交稿。沙箱是真的，模型是假的。
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { launch } from './launch.mjs'

const CODEX = process.env.ENGINE === 'codex'
const CLAUDE = process.env.ENGINE === 'claude' || CODEX // 由本机的程序来做
const asked = []
const wrong = [] // 找错了模型的请求
let hold = null // 停在这一步，等测试放行
const call = (name, args) => ({ name, args })
const script = [
  { say: '先看第一页。', calls: [call('view_page', { n: 1 })] },
  { say: '第一页有一张图，裁下来。', calls: [call('capture_figure', { page: 1, x: 0.05, y: 0.08, width: 0.7, height: 0.25 })] },
  { say: '写第一页。', calls: [call('write', { path: 'paper.md', content: '# Branch Headcount\n\nThe sample covers every branch.\n\n![Headcount](assets/pdf-p1-1.png)\n\n> Figure 1: Headcount by month.\n' })] },
  { say: '想装 pypdf 核对文字，需要联网。', calls: [call('bash', { command: 'curl -sS -m 20 -o /dev/null -w "%{http_code}" http://yi-test.invalid/simple/' })] },
  { hold: true, say: '按你说的改。', calls: [call('bash', { command: "cat ~/../document.json; cat ../document.json; ls /Users; cat <<'EOF' >> paper.md\n\nSecond page text.\nEOF" })] },
  { say: '都抄完了。', calls: [call('update_goal', { status: 'complete' })] },
  { say: '转录完成，共 1 页。', calls: [] }
]
let at = 0
const server = createServer(async (req, res) => {
  let body = ''
  for await (const c of req) body += c
  const ask = JSON.parse(body)
  const viaClaude = req.url.startsWith('/local')
  if (viaClaude !== CLAUDE) wrong.push(req.url)
  const card = '{"title":"Branch Headcount","authors":[],"year":null,"venue":"","doi":""}'
  if (viaClaude && !ask.tools.length) return res.end(JSON.stringify({ text: card }))
  if (!viaClaude && !ask.stream) { // 做完后的文献卡片
    res.writeHead(200, { 'content-type': 'application/json' })
    return res.end(JSON.stringify({ id: 'c', object: 'chat.completion', created: 0, model: 'mock', choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: card } }] }))
  }
  asked.push(ask)
  const step = script[Math.min(at, script.length - 1)]
  if (!viaClaude) res.writeHead(200, { 'content-type': 'text/event-stream' })
  if (step.hold && hold) { let gone = false; res.on('close', () => { gone = true }); await hold; if (gone) return }
  at++
  if (viaClaude) return res.end(JSON.stringify({ text: step.say, calls: step.calls }))
  const chunk = (delta, reason) => `data: ${JSON.stringify({ id: 'x', model: 'mock', choices: [{ index: 0, delta, finish_reason: reason }] })}\n\n`
  res.write(chunk({ role: 'assistant', content: step.say }, null))
  step.calls.forEach((c, i) => res.write(chunk({ tool_calls: [{ index: i, id: `c${at}-${i}`, type: 'function', function: { name: c.name, arguments: JSON.stringify(c.args) } }] }, null)))
  res.end(chunk({}, step.calls.length ? 'tool_calls' : 'stop') + 'data: [DONE]\n\n')
})
await new Promise((r) => server.listen(0, '127.0.0.1', r))
const data = mkdtempSync(join(tmpdir(), CLAUDE ? `yi-scribe-${process.env.ENGINE}-` : 'yi-scribe-'))
mkdirSync(join(data, 'lib'))
writeFileSync(join(data, '.env'), `LIBRARY_DIR="${join(data, 'lib')}"\n`)
const url = `http://127.0.0.1:${server.address().port}/v1`
const env = { AGENT_API_KEY: 'fake-secret-key', AGENT_MODEL: 'mock', AGENT_BASE_URL: url, LLM_BASE_URL: '', LLM_MODEL: '', LLM_API_KEY: '', YI_CLAUDE_BIN: join(import.meta.dirname, 'fixtures/fake-claude.mjs'), FAKE_CLAUDE_URL: url.replace('/v1', '/local'), YI_CODEX_BIN: join(import.meta.dirname, 'fixtures/fake-codex.mjs'), FAKE_CODEX_URL: url.replace('/v1', '/local'), AGENT_CLAUDE_CODE: CLAUDE && !CODEX ? 'opus' : '', AGENT_CODEX: CODEX ? 'gpt-small' : '' }
const NAME = CODEX ? 'Codex（gpt-small）' : CLAUDE ? 'Claude Code（Opus）' : 'mock'
let app = await launch(data, env)
let page = await app.firstWindow()
const errors = []
const ready = async () => { page.setDefaultTimeout(15000); page.on('pageerror', (e) => errors.push(e.message)); await page.setViewportSize({ width: 1380, height: 860 }) }
await ready()
const shot = async (name) => { await page.waitForTimeout(300); await page.screenshot({ path: join(data, name + '.png') }) }
const heading = (name) => page.getByRole('status').filter({ hasText: name }).waitFor()
try {
  const bars = [60, 90, 120, 150].map((h, i) => `<rect x="${60 + i * 90}" y="${190 - h}" width="40" height="${h}" fill="#47a"/>`).join('')
  const pdf = await app.evaluate(async ({ BrowserWindow }, html) => {
    const w = new BrowserWindow({ show: false }); await w.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html))
    const b = await w.webContents.printToPDF({}); w.destroy(); return b.toString('base64')
  }, `<body style="font:14px Georgia"><svg width="480" height="220">${bars}</svg><p>Figure 1: Headcount by month.</p><p style="margin:70px 0">The sample covers every branch.</p><p>Quarterly revenue grew steadily across northern regions.</p></body>`)
  const source = join(data, 'probe.pdf')
  writeFileSync(source, Buffer.from(pdf, 'base64'))
  await app.evaluate(({ ipcMain }, path) => { ipcMain.removeHandler('library:pickPdfs'); ipcMain.handle('library:pickPdfs', () => [path]) }, source)

  // ── 定目标 ──
  await page.locator('[data-main]').getByRole('button', { name: '导入 PDF' }).click()
  await page.getByRole('heading', { name: '给 Agent 定个目标' }).waitFor()
  await page.locator('[data-scribe-pdf] canvas').first().waitFor(); await shot('setup-fresh')
  const restore = page.getByRole('button', { name: '恢复自带的' })
  assert.equal(await restore.count(), 0, '没改过就不用恢复')
  await page.emulateMedia({ colorScheme: 'dark' }); await shot('setup-dark'); await page.emulateMedia({ colorScheme: 'light' })
  await page.getByLabel('排版和表格规则').fill('乱改'); await restore.click(); assert.match(await page.getByLabel('排版和表格规则').inputValue(), /只留论文正文内容/)
  await page.getByLabel('目标', { exact: true }).fill('把这份 PDF 转录成 Markdown。目标标记甲。')
  await page.getByLabel('排版和表格规则').fill('表格用管道表。规则标记乙。')
  await page.getByText(`这篇从头到尾用 ${NAME}`).waitFor()
  // 左边默认就是 PDF；窄了只留任务单
  const beside = page.locator('[data-scribe-pdf]')
  await beside.locator('canvas').first().waitFor()
  const at0 = await beside.boundingBox(), form = await page.getByLabel('目标', { exact: true }).boundingBox()
  assert(at0.width > 400 && at0.x + at0.width <= form.x, '左边 PDF，右边目标')
  await shot('setup')
  // PDF 可以关，开关记得住
  const pdfSwitch = page.getByRole('button', { name: 'PDF', exact: true })
  await pdfSwitch.click(); assert.equal(await beside.count(), 0); await shot('setup-single')
  assert.equal(await page.evaluate(() => localStorage.getItem('yi.scribe.setup.pdf')), '0')
  await pdfSwitch.click(); await beside.locator('canvas').first().waitFor()
  await page.setViewportSize({ width: 900, height: 860 }); await shot('setup-narrow'); assert(!(await beside.isVisible()))
  await page.setViewportSize({ width: 1380, height: 860 })
  let release
  hold = new Promise((r) => { release = r })
  await page.getByRole('button', { name: '开始转录' }).click()

  // ── 联网：弹出来问，不点不放行 ──
  const card = page.getByRole('alertdialog', { name: '联网请求' })
  await card.getByText('允许访问 yi-test.invalid 吗？').waitFor()
  await heading('等你点头')
  const first = JSON.stringify(asked[0].messages)
  assert.match(first, /目标标记甲/); assert.match(first, /规则标记乙/)
  assert.deepEqual(asked[0].tools.map((t) => t.name ?? t.function.name).sort(), ['bash', 'capture_figure', 'edit', 'find_figure', 'find_page', 'get_goal', 'read', 'update_goal', 'view_page', 'write', 'zoom_page'])
  await page.locator('header').getByText(NAME).waitFor()
  if (CLAUDE) await page.locator('[data-quota]').getByText(/5 小时已用 \d+%/).waitFor()
  await shot('ask')
  await card.getByRole('button', { name: '不允许' }).click()
  await card.waitFor({ state: 'detached' })
  await page.locator('[data-place]').getByText('The sample covers every branch.').waitFor()
  assert.equal(await page.locator('[data-blank]').count(), 0, '有稿子了，占位的话就收起')
  await page.locator('[data-place] img').evaluate((img) => img.decode())

  // ── 暂停：停在原处；关掉应用再开，过程和稿子都在，继续就接着做 ──
  for (let i = 0; i < 100 && at < 4; i++) await page.waitForTimeout(100)
  await page.waitForTimeout(500)
  assert.match(JSON.stringify(asked.at(-1).messages), /用户不同意访问 yi-test\.invalid/)
  // ── 纠偏：正等着模型时说一句，先挂着；这时暂停、关掉，话也不丢 ──
  const box = page.getByLabel('和 Agent 说')
  assert.equal(await page.locator('footer').count(), 0, '最下面那一栏去掉了')
  await box.fill('图注不要用引用格式')
  await page.getByRole('button', { name: '发送' }).click()
  await page.getByText('做完手头这一步就看').waitFor(); assert.equal(await box.inputValue(), '')
  await shot('told')
  // ── PDF 分栏：点开三栏并排，关掉回到两栏 ──
  const pdfBox = page.locator('[data-scribe-pdf]')
  assert(!(await pdfBox.isVisible()))
  await page.getByRole('button', { name: 'PDF', exact: true }).click()
  await pdfBox.locator('canvas').first().waitFor(); await page.waitForTimeout(400); await shot('pdf')
  const lefts = await page.evaluate(() => [document.querySelector('[aria-label="运作过程"]'), document.querySelector('[data-scribe-pdf]'), document.querySelector('[data-draft]')].map((e) => { const r = e.getBoundingClientRect(); return [r.left, r.width] }))
  assert(lefts[0][0] < lefts[1][0] && lefts[1][0] < lefts[2][0] && lefts.every(([, w]) => w > 250), JSON.stringify(lefts))
  // ── PDF 和稿子互相点着跳：另一边滚过去并点亮；稿子里还没有的说清楚 ──
  await page.setViewportSize({ width: 1380, height: 460 })
  const draft = page.locator('[data-draft]'), inPdf = (t) => pdfBox.locator('.textLayer').getByText(t)
  await draft.evaluate((e) => { e.scrollTop = 0 })
  await inPdf('Figure 1: Headcount by month.').click()
  await draft.locator('[data-flash]').filter({ hasText: 'Headcount by month' }).waitFor()
  assert(await draft.evaluate((e) => e.scrollTop) > 50, '稿子滚过去了'); await shot('to-draft')
  await inPdf('Quarterly revenue grew').click()
  await page.getByText('稿子里没找到这一处，可能还没抄到').waitFor()
  await draft.getByText('The sample covers every branch.').click()
  await pdfBox.locator('[data-pdf-location-highlight]').waitFor(); await shot('to-pdf')
  await page.setViewportSize({ width: 1380, height: 860 })
  await page.getByRole('button', { name: '暂停' }).click()
  await heading('已暂停')
  await shot('paused')
  hold = null; release()
  await app.close()
  // 设置换成了另一种模型：这一篇仍用开始时的做完
  app = await launch(data, { ...env, AGENT_CLAUDE_CODE: CLAUDE ? '' : 'opus', AGENT_CODEX: '' })
  page = await app.firstWindow(); await ready()
  const id = readdirSync(join(data, 'lib')).find((n) => n.includes('probe'))
  await page.locator(`[data-doc="${id}"]`).click()
  await heading('已暂停')
  await page.getByText('第一页有一张图，裁下来。').waitFor()
  await page.getByText('图注不要用引用格式').waitFor()
  await page.locator('header').getByText(NAME).waitFor()
  await page.locator('[data-scribe-pdf] canvas').first().waitFor() // 分栏记得住
  await page.getByRole('button', { name: 'PDF', exact: true }).click(); assert(!(await page.locator('[data-scribe-pdf]').isVisible()))
  await page.getByLabel('和 Agent 说').fill('第二页别漏了')
  await page.getByLabel('和 Agent 说').press('Enter')

  // ── 交稿 ──
  const folder = join(data, 'lib', id)
  const meta = () => JSON.parse(readFileSync(join(folder, 'document.json'), 'utf8'))
  for (let i = 0; i < 150 && meta().stage !== 'ready'; i++) await page.waitForTimeout(100)
  assert.equal(meta().stage, 'ready'); assert.equal(meta().title, 'Branch Headcount')
  const text = readFileSync(join(folder, 'probe_cleaned.md'), 'utf8')
  assert.match(text, /The sample covers every branch\.[\s\S]*Second page text\./)
  assert(existsSync(join(folder, 'assets', 'pdf-p1-1.png')))
  const all = JSON.stringify(asked.at(-1).messages)
  assert.match(all, /第二页别漏了/); assert.equal(all.split('图注不要用引用格式').length, 2, '纠偏的话送到一次，不丢不重')
  const boxed = asked.at(-1).messages.filter((m) => m.role === 'tool' || (CLAUDE && m.role === 'user')).map((m) => JSON.stringify(m.content)).join('')
  assert(!boxed.includes('pdfHash'), '工作文件夹外的文件读不到'); assert(!boxed.includes('Shared'), '用户目录列不出来')
  await page.locator('.reading').getByText('Second page text.').waitFor(); await shot('done')
  const swept = ['.scribe/session.sqlite', 'workspace', '.ai-cache']
  for (let i = 0; i < 50 && swept.some((p) => existsSync(join(folder, p))); i++) await page.waitForTimeout(100)
  for (const p of swept) assert(!existsSync(join(folder, p)), `交稿后应该删掉 ${p}`)
  assert(existsSync(join(folder, '.scribe/run.json')))
  // ── 复核已经去掉：右键菜单、整页、设置里都不再出现 ──
  await page.locator(`[data-doc="${id}"]`).click({ button: 'right' }); await page.getByRole('menuitem', { name: '在访达中显示' }).waitFor()
  assert(!(await page.locator('body').innerText()).includes('复核')); await shot('menu')
  await page.keyboard.press('Escape'); await page.getByRole('button', { name: '设置' }).click()
  const dialog = page.getByRole('dialog'); await dialog.waitFor()
  for (const tab of await dialog.getByRole('tab').all()) { await tab.click(); await page.waitForTimeout(200); assert(!(await dialog.innerText()).includes('复核'), await tab.innerText()) }
  for (const word of ['Datalab', 'Marker', '同时提取', '清洗']) for (const tab of ['通用', '服务']) { await dialog.getByRole('tab', { name: tab }).click(); assert(!(await dialog.innerText()).includes(word), word) }
  await page.waitForTimeout(200); await shot('settings')
  await page.keyboard.press('Escape'); await dialog.waitFor({ state: 'detached' })

  // ── 重新识别：旧稿子不动，可以反悔；做完才换，旧的另存一份，旧图不覆盖 ──
  const again = async () => { await page.locator(`[data-doc="${id}"]`).click({ button: 'right' }); await page.getByRole('menuitem', { name: '重新识别' }).click(); await page.getByRole('heading', { name: '给 Agent 定个目标' }).waitFor() }
  const image = join(folder, 'assets', 'pdf-p1-1.png'), before = readFileSync(image)
  await again(); await shot('again')
  assert.match(await page.getByLabel('目标', { exact: true }).inputValue(), /逐字转录/, '重新识别从自带的目标开始')
  assert.equal(readFileSync(join(folder, 'probe_cleaned.md'), 'utf8'), text)
  assert.equal(await page.getByRole('button', { name: '改用原来的流程' }).count(), 0)
  await page.getByRole('button', { name: '沿用原来的稿子' }).click()
  await page.getByRole('tab', { name: '预览' }).waitFor(); assert.equal(meta().stage, 'ready')
  // 做完了再重新识别，才轮到设置里现在选的
  assert.deepEqual(wrong, [], '中途没有换过模型')
  await again()
  await page.getByText(`这篇从头到尾用 ${CLAUDE ? 'mock' : 'Claude Code（Opus）'}`).waitFor()
  await app.close(); app = await launch(data, env); page = await app.firstWindow(); await ready()
  await page.locator(`[data-doc="${id}"]`).click(); await page.getByText(`这篇从头到尾用 ${NAME}`).waitFor()
  script.splice(0, script.length,
    { say: '重裁。', calls: [call('capture_figure', { page: 1, x: 0.05, y: 0.08, width: 0.5, height: 0.2 })] },
    { say: '看一眼裁得对不对。', calls: [call('read', { path: 'assets/pdf-p1-1.png' })] },
    { say: '重写。', calls: [call('write', { path: 'paper.md', content: '# Branch Headcount\n\nA better second draft.\n\n![Headcount](assets/pdf-p1-1.png)\n' })] },
    { say: '好了。', calls: [call('update_goal', { status: 'complete' })] }, { say: '完成。', calls: [] })
  at = 0
  await page.getByRole('button', { name: '开始转录' }).click()
  for (let i = 0; i < 150 && meta().stage !== 'ready'; i++) await page.waitForTimeout(100)
  assert.equal(readFileSync(join(folder, 'probe_cleaned.md'), 'utf8'), '# Branch Headcount\n\nA better second draft.\n\n![Headcount](assets/pdf-p1-1-v2.png)\n')
  assert.equal(readFileSync(join(folder, 'probe_cleaned.md.bak'), 'utf8'), text, '旧稿另存了一份')
  assert(readFileSync(image).equals(before), '旧图没被覆盖'); assert(existsSync(join(folder, 'assets', 'pdf-p1-1-v2.png')))
  const looked = asked.map((a) => JSON.stringify(a.messages)).find((m) => m.includes('Read image file'))
  assert(looked, 'read 能打开图片'); assert(!looked.includes('Image omitted'), '图片没有被略去')
  assert.deepEqual(meta().paper, { authors: [] }, '做完后也整理文献信息')
  const log = readFileSync(join(data, 'logs', 'main.log'), 'utf8') + readFileSync(join(folder, 'debug.log'), 'utf8')
  for (const word of ['目标标记甲', '规则标记乙', 'Second page', 'yi-test.invalid', 'fake-secret-key', '别漏了', '图注不要']) assert(!log.includes(word), '不该进日志：' + word)
  assert.deepEqual(wrong, []); assert(!readFileSync(join(folder, '.scribe/run.json'), 'utf8').includes('fake-secret-key'), '密钥不进文档文件夹')
  assert.deepEqual(errors, [])
  console.log('转录：通过', data)
} catch (e) { await shot('failed').catch(() => {}); console.error('截图在', data, '模型走到第', at, '步', JSON.stringify(asked.at(-1)?.messages.slice(-2)).slice(0, 1500)); throw e } finally { await app.close().catch(() => {}); server.closeAllConnections(); server.close() }
