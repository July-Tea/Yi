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
const start = () => launch(data, { LIBRARY_DIR: join(data, 'lib'), LLM_API_KEY: 'fake', LLM_MODEL: 'mock', LLM_BASE_URL: url, AGENT_API_KEY: 'fake', AGENT_MODEL: 'mock', AGENT_BASE_URL: url })
let app = await start()
let page = await app.firstWindow()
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
  assert.equal(await ask().getByRole('button').count(), 1, '只有发出')
  script = [{ text: '先快后慢，有上限。见 [Survey weights correct](#quote)。' + '这一段写长一点。'.repeat(12), slow: 15 }]
  await ask().getByRole('textbox').fill('为什么'); await page.keyboard.press('Enter')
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
  // 记进笔记：放在末尾
  await ask().getByRole('button', { name: '记进笔记' }).click()
  await until('问答进笔记', () => notes().includes('第二个回答'))
  assert(notes().indexOf('第二个回答') > notes().indexOf('还没写') && notes().includes('> The growth rate follows a logistic rule fitted to each cohort. [原文](#mark-'), notes())
  await page.getByText('记进了笔记').waitFor()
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
  await ask().getByRole('textbox').fill('讲讲'); await page.keyboard.press('Enter'); await ask().getByText('慢慢说').first().waitFor()
  await ask().getByRole('button', { name: '停止' }).click(); await ask().getByText('已停止').waitFor()
  script = [{ fail: true }, { text: '重试成功。' }]
  await ask().getByRole('textbox').fill('再来'); await page.keyboard.press('Enter')
  await ask().getByRole('button', { name: '重试' }).click(); await ask().getByText('重试成功').waitFor()

  // ── 评论常驻在右侧：问过的也排成一张卡，点了就地展开 ──
  await page.keyboard.press('Escape'); await ask().waitFor({ state: 'detached' })
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1500, 850))
  const stack = page.locator('[data-side-cards]')
  await stack.getByText('重试成功').waitFor(); await wait(400); await shot('beside')
  const apart = async () => { const r = (await stack.locator('[data-side-card]').evaluateAll((l) => l.map((e) => { const r = e.getBoundingClientRect(); return [r.top, r.bottom, r.left] }))).sort((a, b) => a[0] - b[0]); assert(r.length === 2 && r[0][1] <= r[1][0] && r[0][2] === r[1][2], '两张不叠：' + JSON.stringify(r)) }
  await apart()
  await again().click(); await stack.locator('[data-ask]').waitFor(); assert.equal(await ask().count(), 1); await wait(300); await apart()
  await stack.getByText('重试成功').hover(); await wait(200); assert.equal(await page.locator('[data-grip]').count(), 0, '卡片里的回答不是正文，没有抓手'); await shot('beside-open')
  script = [{ text: '在右侧接着答。' + '再长一点。'.repeat(20) }]
  await ask().getByRole('textbox').fill('还有呢'); await page.keyboard.press('Enter'); await stack.getByText('在右侧接着答').waitFor(); await wait(400); await apart()
  // 点旁边的评论：换那张展开；点别处收起，卡片还在
  await stack.getByRole('button', { name: '4 条评论' }).click(); await stack.getByRole('dialog', { name: '评论' }).waitFor(); assert.equal(await ask().count(), 0)
  await again().click(); await ask().waitFor(); assert.equal(await stack.getByRole('dialog', { name: '评论' }).count(), 0)
  await page.locator('.reading-column .reading h1').click(); await ask().waitFor({ state: 'detached' }); assert.equal(await again().count(), 1)
  // 收起评论：回到小图标；再摊开又是卡片
  const toggle = page.getByRole('button', { name: '在右侧显示评论' })
  await toggle.click(); await page.locator('[data-bubble^="asked:"]').waitFor(); await toggle.click(); await stack.getByText('在右侧接着答').waitFor(); await wait(400)
  // 不想留的可以去掉
  await select('Older cohorts'); await bar().getByRole('button', { name: '问 AI' }).click(); await ask().getByRole('textbox').fill('这句不留'); await page.keyboard.press('Enter'); await ask().getByRole('button', { name: '留成评论' }).waitFor(); await page.keyboard.press('Escape')
  const extra = stack.locator('[data-side-card]', { hasText: '这句不留' }); await extra.hover(); await extra.getByRole('button', { name: '不留这一问' }).click(); await extra.waitFor({ state: 'detached' })
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1280, 820)); await wait(500)
  await again().click()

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
  // 「提问」开着：直接在那里问
  await select('Survey weights'); await bar().getByRole('button', { name: '问 AI' }).click(); await wait(200)
  assert.equal(await ask().count(), 0)
  await page.locator('button[aria-label="右侧面板"]').click(); await wait(500)

  // ── 记笔记：先写一句，不开笔记页 ──
  await select('uneven sampling')
  await bar().getByRole('button', { name: '记笔记' }).click()
  await slip().waitFor(); await placed(slip(), 'uneven sampling')
  assert.deepEqual(await slip().getByRole('button').allInnerTexts(), ['只要选中的', '放在笔记末尾', '取消', '记下'])
  // 选了放哪、再点回纸条别处：只收菜单，纸条还在（没写字也一样）
  for (const at of [20, 90]) {
    await slip().getByRole('button', { name: '放在哪' }).click(); await page.getByRole('menuitem', { name: '方法' }).click(); await page.getByRole('menu').waitFor({ state: 'detached' })
    await slip().getByRole('button', { name: '放在哪' }).click(); await page.getByRole('menu').waitFor()
    const b = await slip().boundingBox(); await page.mouse.click(b.x + b.width - 40, b.y + at); await page.getByRole('menu').waitFor({ state: 'detached' }); await wait(100)
    assert.equal(await slip().count(), 1, '点纸条自己不收')
  }
  await slip().getByText('放在「方法」下').waitFor()
  await slip().getByRole('textbox').fill('我先写的'); await shot('slip')
  // 点到别处不收，Esc 收起；写的还在
  await page.locator('.reading-column .reading h1').click(); assert.equal(await slip().count(), 1)
  await page.keyboard.press('Escape'); await slip().waitFor({ state: 'detached' })
  await select('uneven sampling'); await bar().getByRole('button', { name: '记笔记' }).click()
  assert.equal(await slip().getByRole('textbox').inputValue(), '我先写的')
  await slip().getByRole('button', { name: '放在哪' }).click(); await shot('place')
  await page.keyboard.press('Escape'); await wait(150); assert.equal(await slip().count(), 1, 'Esc 先收菜单')
  await slip().getByRole('button', { name: '放在哪' }).click(); await page.getByRole('menuitem', { name: '结果' }).click()
  await slip().getByRole('textbox').press('Enter')
  await until('记下', () => /我先写的 \[原文\]\(#mark-[\w-]+ "Survey weights correct for uneven sampling across regions\."\)/.test(notes()))
  assert(notes().indexOf('我先写的') > notes().indexOf('还没写'), '放在选的那一节')
  await page.getByText('记在了「结果」下').waitFor()
  assert.equal(await page.locator('[data-note-page]').count(), 0, '不打开笔记页')
  assert(notes().startsWith('# 我的笔记\n\n## 方法\n\n先前记的'), '原来的没动')
  await page.getByRole('button', { name: '打开', exact: true }).click(); await page.locator('[data-note-page] .yi-cite-from').first().waitFor(); await wait(1000); await shot('noted')
  const icon = await page.evaluate(() => [document.querySelector('[data-bubble]').getBoundingClientRect().left, document.querySelector('.reading-column > .reading').getBoundingClientRect().right])
  assert(icon[0] >= icon[1], '页边图标不压正文：' + icon)
  // 窄窗口、几栏都开着：纸条跟着变窄，不出界
  await page.locator('button[aria-label="右侧面板"]').click()
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(900, 700)); await wait(900)
  await select('Older cohorts'); await bar().getByRole('button', { name: '记笔记' }).click(); await slip().waitFor(); await placed(slip(), 'Older cohorts')
  const [sb, db] = [await slip().boundingBox(), await page.locator('#page').boundingBox()]
  assert(sb.x >= db.x && sb.x + sb.width <= db.x + db.width + 1, JSON.stringify({ sb, db })); await shot('narrow')

  // ── 关掉应用再开：问过的还在；点叉才删 ──
  await page.keyboard.press('Escape'); await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1280, 820))
  await select('Older cohorts'); await bar().getByRole('button', { name: '问 AI' }).click()
  if (await ask().count() === 0) { await page.locator('button[aria-label="右侧面板"]').click(); await wait(500); await select('Older cohorts'); await bar().getByRole('button', { name: '问 AI' }).click() }
  script = [{ text: '重开也在。' }]
  await ask().getByRole('textbox').fill('留着吗'); await page.keyboard.press('Enter'); await ask().getByRole('button', { name: '留成评论' }).waitFor()
  const saved = () => existsSync(join(folder, 'yi-asks.json')) ? readFileSync(join(folder, 'yi-asks.json'), 'utf8') : ''
  await until('问答落盘', () => saved().includes('重开也在'))
  const reopenApp = async () => {
    await app.close(); app = await start(); page = await app.firstWindow(); page.setDefaultTimeout(6000); page.on('pageerror', (e) => errors.push(e.message))
    await page.locator('[data-doc="doc1"] button').first().click(); await page.click('role=tab[name="预览"]'); await page.waitForSelector('.reading-column .reading h1'); await wait(800)
  }
  await reopenApp()
  const openAsk = async () => { await again().last().click(); await ask().waitFor() }
  await openAsk(); await ask().getByText('重开也在').waitFor(); await shot('reopened')
  const before = JSON.parse(saved()).length
  await ask().getByRole('button', { name: '不留这一问' }).click(); await ask().waitFor({ state: 'detached' })
  await until('删掉后落盘', () => !saved().includes('重开也在'))
  assert.equal(saved() ? JSON.parse(saved()).length : 0, before - 1)
  await reopenApp(); assert.equal(await again().count(), before - 1, '删掉的不再回来')

  assert(!/logistic|我先写的|重试成功/.test(readFileSync(join(data, 'logs', 'main.log'), 'utf8')), '内容不进日志')
  assert.deepEqual(errors, [])
  console.log('通过')
} catch (e) { await shot('failed').catch(() => {}); console.error('现场 ' + shots, errors); throw e } finally { await app.close().catch(() => {}); server.close() }
