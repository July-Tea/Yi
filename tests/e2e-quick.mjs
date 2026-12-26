// 端到端：划一处就地问 AI、接着问、停下、出错重试，留成评论、记进笔记、到侧栏接着聊；记笔记的小纸条。模型是本机假服务，不联网。
import { launch } from './launch.mjs'
import { createServer } from 'node:http'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import assert from 'node:assert/strict'

const data = mkdtempSync(join(tmpdir(), 'yi-quick-'))
const shots = process.env.SHOTS ?? data
const folder = join(data, 'lib', 'doc1')
mkdirSync(folder, { recursive: true })
writeFileSync(join(folder, 'in.md'), ['# Quick probe', 'The growth rate follows a logistic rule fitted to each cohort.', 'Survey weights correct for uneven sampling across regions.', ...Array.from({ length: 16 }, (_, i) => `Filler sentence number ${i} keeps the page long enough to scroll, with some more words to wrap the line.`), 'Older cohorts recover more slowly than younger ones.'].join('\n\n') + '\n')
writeFileSync(join(folder, 'document.json'), JSON.stringify({ title: 'Quick probe', stage: 'ready', updated: new Date().toISOString() }))
const START = '# 我的笔记\n\n## 方法\n\n先前记的 [原文](#mark-old)\n\n## 结果\n\n还没写\n'
writeFileSync(join(folder, 'yi-notes.md'), START)
writeFileSync(join(folder, 'annotations.json'), JSON.stringify([{ id: 'old', side: 'source', color: 'green', quote: 'fitted to each cohort', prefix: 'logistic rule ', suffix: '.', pos: 0.03, by: 'me', at: new Date().toISOString(), comments: [] }]))

let script = []
const seen = []
const server = createServer(async (req, res) => {
  let body = ''
  for await (const b of req) body += b
  seen.push(JSON.parse(body))
  const next = script.shift() ?? { text: '好。' }
  if (next.fail) { res.writeHead(401, { 'content-type': 'application/json' }); return void res.end('{"error":{"message":"bad key"}}') }
  const send = (delta, finish_reason = null) => res.write('data: ' + JSON.stringify({ id: 't', model: 'mock', choices: [{ index: 0, delta, finish_reason }] }) + '\n\n')
  res.writeHead(200, { 'content-type': 'text/event-stream' })
  for (const part of next.text.match(/[\s\S]{1,8}/g)) { send({ content: part }); await new Promise((r) => setTimeout(r, next.slow ?? 5)); if (res.destroyed) return }
  send({}, 'stop'); res.end('data: [DONE]\n\n')
})
await new Promise((r) => server.listen(0, '127.0.0.1', r))
const url = `http://127.0.0.1:${server.address().port}/v1`
const app = await launch(data, { LIBRARY_DIR: join(data, 'lib'), LLM_API_KEY: 'fake', LLM_MODEL: 'mock', LLM_BASE_URL: url, AGENT_API_KEY: 'fake', AGENT_MODEL: 'mock', AGENT_BASE_URL: url })
const page = await app.firstWindow()
page.setDefaultTimeout(6000)
const errors = []
page.on('pageerror', (e) => errors.push(e.message))
const wait = (n) => page.waitForTimeout(n)
const until = async (what, test) => { for (let i = 0; i < 120; i++) { if (await test()) return; await wait(50) } throw new Error('等不到：' + what) }
const shot = (name) => page.screenshot({ path: join(shots, `quick-${name}.png`) })
const marks = () => JSON.parse(readFileSync(join(folder, 'annotations.json'), 'utf8'))
const notes = () => readFileSync(join(folder, 'yi-notes.md'), 'utf8')
const prompt = () => JSON.stringify(seen.at(-1).messages)
const bar = () => page.getByRole('toolbar', { name: '批注' })
const ask = () => page.getByRole('dialog', { name: '问 AI' })
const slip = () => page.getByRole('dialog', { name: '记笔记' })
const panel = () => page.locator('aside[aria-label="右侧面板"]')
const again = () => page.getByRole('button', { name: '再看刚才的回答' })
const select = async (words) => {
  await page.evaluate((words) => {
    const w = document.createTreeWalker(document.querySelector('.reading-column .reading'), NodeFilter.SHOW_TEXT)
    for (let n = w.nextNode(); n; n = w.nextNode()) {
      const i = n.data.indexOf(words)
      if (i < 0) continue
      n.parentElement.scrollIntoView({ block: 'center' })
      const r = document.createRange(); r.setStart(n, i); r.setEnd(n, i + words.length)
      getSelection().removeAllRanges(); getSelection().addRange(r); return
    }
  }, words)
  await bar().waitFor()
}
/** 整张在窗口里，也不压着划的那句 */
const placed = async (card, words) => {
  const box = await card.boundingBox()
  const at = await page.evaluate((words) => { const r = [...CSS.highlights.get('yi-mark-now')].find((r) => r.toString() === words)?.getBoundingClientRect(); return r && { top: r.top, bottom: r.bottom, w: innerWidth, h: innerHeight } }, words)
  assert(at && box.x >= 0 && box.x + box.width <= at.w && box.y + box.height <= at.h && (box.y >= at.bottom || box.y + box.height <= at.top), JSON.stringify({ box, at }))
}
try {
  await page.locator('[data-doc="doc1"] button').first().click()
  await page.click('role=tab[name="预览"]')
  await page.waitForSelector('.reading-column .reading h1'); await wait(500)

  // ── 就地问：不开侧栏 ──
  await select('logistic rule')
  await bar().getByRole('button', { name: '问 AI' }).click()
  await ask().waitFor(); await placed(ask(), 'logistic rule'); await shot('ask')
  script = [{ text: '先快后慢，有上限。见 [Survey weights correct](#quote)。' + '这一段写长一点。'.repeat(12), slow: 15 }]
  await ask().getByRole('button', { name: '为什么' }).click()
  await ask().getByText('先快后慢').waitFor()
  assert.equal(await ask().getByRole('button', { name: '记进笔记' }).count(), 0, '没答完不能留')
  await ask().getByRole('button', { name: '记进笔记' }).waitFor(); await placed(ask(), 'logistic rule'); await shot('answer')
  assert.equal(await panel().count(), 0, '不弹侧栏')
  assert(prompt().includes('logistic rule') && prompt().includes('fitted to each cohort'), '带上原话和前后文')
  assert(!(seen.at(-1).tools ?? []).some((t) => ['edit', 'write', 'bash', 'add_mark', 'write_notes'].includes(t.function.name)), '就地问只能看')
  // 接着问：带上刚才那句
  script = [{ text: '第二个回答。' }]
  await ask().getByRole('textbox').fill('那上限是多少？'); await page.keyboard.press('Enter')
  await ask().getByText('第二个回答').waitFor()
  assert(prompt().includes('先快后慢') && prompt().includes('那上限是多少'))
  // 关掉、从页边再打开
  await page.keyboard.press('Escape'); await ask().waitFor({ state: 'detached' })
  await again().click(); await ask().getByText('第二个回答').waitFor()
  // 记进笔记：接在附近原文以前记的那一节
  await ask().getByRole('button', { name: '记进笔记' }).click()
  await until('问答进笔记', () => notes().includes('第二个回答'))
  assert(notes().indexOf('第二个回答') < notes().indexOf('## 结果') && notes().includes('> logistic rule [原文](#mark-'), notes())
  await page.getByText('记在了「方法」下').waitFor()
  // 留成评论：我问、AI 答各一条，页边图标换成评论
  await again().click(); await ask().getByRole('button', { name: '留成评论' }).click()
  await until('留成评论', () => marks().find((m) => m.quote === 'logistic rule')?.comments.length === 4)
  assert.deepEqual(marks().find((m) => m.quote === 'logistic rule').comments.map((c) => c.by), ['me', 'ai', 'me', 'ai'])
  assert.equal(await again().count(), 0)

  // ── 停下、出错重试；没问就关的不留 ──
  await select('Survey weights')
  await bar().getByRole('button', { name: '问 AI' }).click(); await page.keyboard.press('Escape'); await ask().waitFor({ state: 'detached' })
  assert.equal(await again().count(), 0)
  await select('Survey weights'); await bar().getByRole('button', { name: '问 AI' }).click()
  script = [{ text: '慢慢说。'.repeat(80), slow: 60 }]
  await ask().getByRole('button', { name: '讲明白些' }).click(); await ask().getByText('慢慢说').first().waitFor()
  await ask().getByRole('button', { name: '停止' }).click(); await ask().getByText('已停止').waitFor()
  script = [{ fail: true }, { text: '重试成功。' }]
  await ask().getByRole('textbox').fill('再来'); await page.keyboard.press('Enter')
  await ask().getByRole('button', { name: '重试' }).click(); await ask().getByText('重试成功').waitFor()

  // ── 到侧栏接着聊：看得到，Agent 也知道 ──
  await ask().getByRole('button', { name: '到侧栏接着聊' }).click()
  await panel().getByText('重试成功').waitFor(); await wait(500); await shot('carried')
  script = [{ text: '接上了。' }]
  await panel().locator('textarea').fill('继续说'); await panel().getByRole('button', { name: '发送' }).click()
  await panel().getByText('接上了').waitFor()
  assert(prompt().includes('重试成功') && prompt().includes('继续说'))
  await panel().locator('textarea').fill('再说一句'); await panel().getByRole('button', { name: '发送' }).click()
  await until('第二句', () => prompt().includes('再说一句'))
  assert.equal(prompt().split('重试成功').length, 2, '转来的只带一次')
  // 「研究」开着：直接在那里问
  await select('Survey weights'); await bar().getByRole('button', { name: '问 AI' }).click(); await wait(200)
  assert.equal(await ask().count(), 0)
  await page.locator('button[aria-label="右侧面板"]').click(); await wait(500)

  // ── 记笔记：先写一句，不开笔记页 ──
  await select('uneven sampling')
  await bar().getByRole('button', { name: '记笔记' }).click()
  await slip().waitFor(); await placed(slip(), 'uneven sampling')
  await slip().getByRole('textbox').fill('我先写的'); await shot('slip')
  script = [{ text: '加权是为了补上抽样不均。', slow: 15 }]
  await slip().getByRole('button', { name: '替我概括' }).click()
  await until('拟好', async () => (await slip().getByRole('textbox').inputValue()) === '加权是为了补上抽样不均。' && await slip().getByRole('button', { name: '换个说法' }).count() === 1)
  assert(prompt().includes('我先写的') && prompt().includes('先前记的')); await shot('drafted')
  await slip().getByRole('button', { name: '用回我写的' }).click()
  assert.equal(await slip().getByRole('textbox').inputValue(), '我先写的')
  // 点到别处不收，Esc 收起；写的还在
  await page.mouse.click(700, 120); assert.equal(await slip().count(), 1)
  await page.keyboard.press('Escape'); await slip().waitFor({ state: 'detached' })
  await select('uneven sampling'); await bar().getByRole('button', { name: '记笔记' }).click()
  assert.equal(await slip().getByRole('textbox').inputValue(), '我先写的')
  await slip().getByRole('button', { name: '放在哪' }).click(); await shot('place')
  await page.keyboard.press('Escape'); await wait(150); assert.equal(await slip().count(), 1, 'Esc 先收菜单')
  await slip().getByRole('button', { name: '放在哪' }).click(); await page.getByRole('menuitem', { name: '结果' }).click()
  await slip().getByRole('textbox').press('Enter')
  await until('记下', () => notes().includes('我先写的\n\n> uneven sampling [原文](#mark-'))
  assert(notes().indexOf('我先写的') > notes().indexOf('还没写'), '放在选的那一节')
  await page.getByText('记在了「结果」下').waitFor()
  assert.equal(await page.locator('[data-note-page]').count(), 0, '不打开笔记页')
  assert(notes().startsWith('# 我的笔记\n\n## 方法\n\n先前记的'), '原来的没动')
  await page.getByRole('button', { name: '打开', exact: true }).click(); await page.locator('[data-note-page] .yi-note-quote').first().waitFor(); await wait(1000); await shot('noted')
  const icon = await page.evaluate(() => [document.querySelector('[data-bubble]').getBoundingClientRect().left, document.querySelector('.reading-column > .reading').getBoundingClientRect().right])
  assert(icon[0] >= icon[1], '页边图标不压正文：' + icon)
  // 窄窗口、几栏都开着：纸条跟着变窄，不出界
  await page.locator('button[aria-label="右侧面板"]').click()
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(900, 700)); await wait(900)
  await select('Older cohorts'); await bar().getByRole('button', { name: '记笔记' }).click(); await slip().waitFor(); await placed(slip(), 'Older cohorts')
  const [sb, db] = [await slip().boundingBox(), await page.locator('#page').boundingBox()]
  assert(sb.x >= db.x && sb.x + sb.width <= db.x + db.width + 1, JSON.stringify({ sb, db })); await shot('narrow')

  assert(!/logistic|我先写的|重试成功/.test(readFileSync(join(data, 'logs', 'main.log'), 'utf8')), '内容不进日志')
  assert.deepEqual(errors, [])
  console.log('通过')
} catch (e) { await shot('failed').catch(() => {}); console.error('现场 ' + shots, errors); throw e } finally { await app.close().catch(() => {}); server.close() }
