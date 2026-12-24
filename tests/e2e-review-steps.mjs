// 端到端：复核的等待页。进度由测试推给真实窗口：阶段的先后、终审看到第几页、指着一页看经过、展开明细、先读现在的稿子。
import { launch } from './launch.mjs'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import assert from 'node:assert/strict'

const data = mkdtempSync(join(tmpdir(), 'yi-steps-'))
const dir = join(data, 'lib', 'd1')
mkdirSync(dir, { recursive: true })
writeFileSync(join(data, '.env'), `APP_VERSION="9.9.9"\nLIBRARY_DIR="${join(data, 'lib')}"\n`)
writeFileSync(join(dir, 'document.json'), JSON.stringify({ id: 'd1', title: '自动化与就业', stage: 'ready' }))
writeFileSync(join(dir, 'a_cleaned.md'), '# Draft Title\n\nThe draft as it was before the review.\n')
const app = await launch(data)
const page = await app.firstWindow()
await page.setViewportSize({ width: 1280, height: 860 })
// 没有真的在复核，主进程会当成被打断的；列表由测试给
const meta = (more) => app.evaluate(({ ipcMain }, doc) => { ipcMain.removeHandler('library:list'); ipcMain.handle('library:list', () => ({ docs: [doc], folders: [], order: [] })) },
  { id: 'd1', title: '自动化与就业', updated: '2026-01-01T00:00:00.000Z', files: ['a_cleaned.md'], primary: 'a_cleaned.md', hasPdf: true, ...more })
const errors = []
page.on('pageerror', (e) => errors.push(e.message))
const shot = (name) => page.screenshot({ path: join(data, name + '.png') })
const send = async (event) => { await app.evaluate(({ BrowserWindow }, e) => BrowserWindow.getAllWindows().forEach((w) => w.webContents.send('convert:event', e)), { id: 'd1', ...event }); await page.waitForTimeout(350) }
const heading = (text) => page.getByRole('heading', { level: 2, name: text }).waitFor({ timeout: 5000 })
const range = (a, b) => Array.from({ length: b - a + 1 }, (_, i) => a + i)

const again = [[8, '两段相接'], [11, '前面改动过'], [17, '两段相接'], [18, '前面改动过'], [25, '前面改动过'], [32, '留有疑点'], [42, '前面改动过']].map(([page, why]) => ({ page, why }))
const flow = (more) => ({ startedAt: Date.now() - 31 * 60_000, pages: 47, mine: range(1, 47), looked: [], copied: [], again: [], rechecked: [], ...more })
const part = (n, more) => ({ stage: 'part', name: `第 ${n} 部分`, doing: '完成，无需修改', done: true, ...more })
const review = (agents, f, more) => send({ stage: 'reviewing', message: 'Agent 正在复核', current: 1, total: 14, reviewOnly: true, agents, flow: flow(f), ...more })
const sheets = [16, 17, 25, 28, 31, 32]
try {
  await page.click('text=自动化与就业')
  await meta({ stage: 'converting', reviewing: true })
  await send({ stage: 'reviewing' })
  await heading('正在准备复核'); await shot('start')

  // ── 分段：按次序列着，没轮到的不混进正在跑的里 ──
  const busy = [[1, 6], [2, 14], [3, 22], [4, 30], [5, 36]].map(([n, p]) => part(n, { doing: `对照第 ${p} 页（5/8）`, page: p, done: false }))
  await review([...busy, part(6, { doing: '排队中', waiting: true, done: false })], { looked: [...range(1, 6), ...range(9, 14), ...range(17, 22), ...range(25, 30), ...range(31, 36)] })
  await heading('正在逐页对照 PDF')
  assert.equal(await page.getByRole('list', { name: '进展' }).locator('li').count(), 5)
  await page.getByRole('button', { name: /逐页对照/ }).click()
  assert.deepEqual(await page.getByRole('list', { name: '逐页对照的明细' }).locator('li > span:first-child').allTextContents(), range(1, 6).map((n) => `第 ${n} 部分`))
  await page.getByRole('button', { name: /逐页对照/ }).click(); await shot('parts')

  // ── 终审：看到第几页；四个阶段先后不变 ──
  const before = [...range(1, 6).map((n) => part(n)), { stage: 'copy', name: '重录表格', doing: '完成，录了 6 张', done: true }, ...sheets.map((p, i) => ({ stage: 'table', name: `表格 ${i + 1}`, doing: '完成，改了 1 次', done: true, page: p }))]
  const seen = { looked: range(1, 47), copied: sheets, again }
  await review([...before, { stage: 'final', name: '终审', doing: '阅读稿子' }], seen)
  await heading('终审正在通读全文')
  await review([...before, { stage: 'final', name: '终审', doing: '对照第 17 页（3/7）', page: 17 }], { ...seen, rechecked: [8, 11, 17] })
  await heading('终审正在复查第 17 页')
  await page.getByText('共 7 页要复查，看了 3 页').waitFor()
  await page.getByText('已用 31 分钟').waitFor()
  assert.deepEqual((await page.locator('[data-step] > :first-child').allTextContents()).map((t) => t.replace(/复查 |\d.*/g, '')), ['逐页对照', '重录表格', '核对表格', '终审'])
  await page.waitForTimeout(300); await shot('final')

  // ── 改过的页先由几个 Agent 同时复查，终审等着 ──
  await review([...before, { stage: 'final', name: '终审', doing: '等复查做完', waiting: true }, { stage: 'final', name: '复查第 8–18 页', doing: '对照第 11 页（2/4）', page: 11 }, { stage: 'final', name: '复查第 25–42 页', doing: '对照第 25 页（1/3）', page: 25 }], { ...seen, rechecked: [8, 11, 25] })
  await heading('正在复查改过的页')
  await page.getByText('2 个 Agent 同时在看，共 7 页，看了 3 页').waitFor(); await shot('looks')
  await review([...before, { stage: 'final', name: '终审', doing: '对照第 17 页（3/7）', page: 17 }], { ...seen, rechecked: [8, 11, 17] })

  // ── 接口断了在重试：直说，计数不动 ──
  await review([...before, { stage: 'final', name: '终审', doing: '连接断了，15 秒后接着做（第 2/5 次重试）', page: 17, retrying: true }], { ...seen, rechecked: [8, 11, 17] })
  await page.locator('header').getByText('连接断了，15 秒后接着做（第 2/5 次重试）').waitFor(); await shot('retry')
  await review([...before, { stage: 'final', name: '终审', doing: '对照第 17 页（3/7）', page: 17 }], { ...seen, rechecked: [8, 11, 17] })

  // ── 指着第 25 页：几排同一列标出来，下面说它经过了什么 ──
  const leaf = page.locator('.yi-leaves').last().locator('i').nth(24)
  const box = await leaf.boundingBox()
  await page.mouse.move(box.x + box.width / 2, box.y - 4)
  await page.getByText('对照过，表格核对过，等终审复查（刚才改过）').waitFor()
  assert.equal(await page.locator('.yi-leaves > [data-at]').count(), 4)
  // 截图会让窗口收到一次「指针离开」，先挡掉
  await page.evaluate(() => { for (const t of ['pointerout', 'pointerleave', 'mouseout']) window.addEventListener(t, (e) => e.stopImmediatePropagation(), { capture: true, once: false, signal: (window.__stop ??= new AbortController()).signal }) })
  await shot('hover')
  await page.evaluate(() => window.__stop.abort())
  await page.mouse.move(5, 400)
  await page.getByRole('button', { name: /终审/ }).click(); await page.getByText('等待复查（起因：有拿不准的地方）').waitFor(); await shot('final-open')
  await page.emulateMedia({ colorScheme: 'dark' }); await page.waitForTimeout(600); await shot('dark'); await page.emulateMedia({ colorScheme: 'light' })

  // ── 先读现在的稿子：能看不能改，进度还在走 ──
  await page.getByRole('button', { name: '先读现在的稿子' }).click()
  await page.locator('[data-draft]').getByText('The draft as it was before the review.').waitFor()
  await review([...before, { stage: 'final', name: '终审', doing: '对照第 18 页（4/7）', page: 18 }], { ...seen, rechecked: [8, 11, 17, 18] })
  await page.getByText('终审正在复查第 18 页。改好的地方会自动出现').waitFor(); await shot('draft')
  await page.getByRole('button', { name: '回到进度' }).click()
  await heading('终审正在复查第 18 页')

  // ── 没有表格、有一段没做成、窗口很窄 ──
  await review([part(1), part(2, { failed: true, doing: '保留原稿，模型接口出错：401 Invalid API key' }), { stage: 'final', name: '终审', doing: '交给别的 Agent 修改', page: 18 }, { stage: 'final', name: '修改 1', doing: '查看第 18 页' }], { ...seen, copied: [], rechecked: [8] })
  await heading('终审发现问题，正在修改')
  assert.equal(await page.getByText('没有表格，跳过').count(), 2)
  await page.getByText('保留原稿，模型接口出错').waitFor()
  await page.setViewportSize({ width: 860, height: 700 }); await page.waitForTimeout(300); await shot('narrow')
  assert.equal(await page.locator('[data-convert]').evaluate((e) => e.scrollWidth > e.clientWidth), false)

  // ── 第一次转换：前两步也在同一张单子上；很长的论文不撑破 ──
  await page.setViewportSize({ width: 1280, height: 860 })
  await meta({ stage: 'converting' }); await send({ stage: 'cleaning', message: '正在整理 Markdown' })
  await send({ stage: 'cleaning', message: '正在整理 Markdown', current: 12, total: 40, agents: [{ name: '整理 13', doing: '正在整理' }] })
  await heading('正在整理排版'); await page.getByText('12/40 段').waitFor(); await shot('clean')
  await review(busy, { pages: 191, mine: range(1, 191), looked: range(1, 90) }, { reviewOnly: false }); await shot('long')
  assert.equal(await page.locator('[data-convert]').evaluate((e) => e.scrollWidth > e.clientWidth), false)

  // ── 超长论文：明细在框里滚，停在正在做的那一行；四个阶段和按钮都还在屏幕里 ──
  await meta({ stage: 'converting', reviewing: true }); await send({ stage: 'reviewing' })
  const many = range(1, 60).map((n) => part(n))
  const grids = range(1, 40).map((n) => ({ stage: 'table', name: `表格 ${n}`, doing: '完成，无需修改', done: true, page: n * 14 }))
  const whys = range(1, 80).map((n) => ({ page: n * 7, why: '前面改动过' }))
  const huge = (at) => review([...many, { stage: 'copy', name: '重录表格', doing: '完成，录了 40 张', done: true }, ...grids, { stage: 'final', name: '终审', doing: `对照第 ${at} 页`, page: at }],
    { pages: 600, mine: range(1, 600), looked: range(1, 600), copied: grids.map((g) => g.page), again: whys, rechecked: range(1, at / 7).map((n) => n * 7) })
  await huge(350)
  const button = (name) => page.getByRole('button', { name })
  const top = async () => (await button(/逐页对照/).boundingBox()).y
  const y = await top()
  await button(/逐页对照/).click()
  assert.equal(await top(), y, '展开时点的那一行不该跑开')
  const list = (name) => page.getByRole('list', { name: `${name}的明细` })
  const size = await list('逐页对照').evaluate((e) => ({ scroll: e.scrollHeight, box: e.clientHeight }))
  assert.ok(size.box <= 180 && size.scroll > size.box * 3, JSON.stringify(size))
  await shot('huge-parts')
  assert.equal(await page.locator('[data-convert]').evaluate((e) => e.scrollHeight > e.clientHeight), false, '整页不该再滚')
  await button(/终审/).click()
  assert.equal(await list('逐页对照').count(), 0, '一次只展开一个')
  const visible = (name) => list('终审').evaluate((e, name) => { const r = e.querySelector(`[data-name="${name}"]`).getBoundingClientRect(), b = e.getBoundingClientRect(); return r.top >= b.top && r.bottom <= b.bottom }, name)
  assert.ok(await visible('第 350 页')); await shot('huge-final')
  await huge(420)
  let followed = false
  for (let i = 0; i < 25 && !(followed = await visible('第 420 页')); i++) await page.waitForTimeout(200) // 平滑滚动，忙的时候慢一些
  assert.ok(followed, '没在看列表时跟着走')
  await list('终审').hover(); await page.mouse.wheel(0, -4000); await page.waitForTimeout(400)
  await huge(427); await page.waitForTimeout(500)
  assert.equal(await list('终审').evaluate((e) => e.scrollTop), 0, '正在翻列表时不抢')
  await page.emulateMedia({ colorScheme: 'dark' }); await page.waitForTimeout(400); await shot('huge-dark'); await page.emulateMedia({ colorScheme: 'light' })
  await page.setViewportSize({ width: 860, height: 640 }); await page.waitForTimeout(300)
  const cancel = await button('取消复核').boundingBox()
  assert.ok(cancel.y + cancel.height <= 640, '小窗口里按钮也在屏幕里')
  await button(/终审/).click(); await page.locator('[data-convert]').evaluate((e) => e.scrollTo(0, 0)); await button(/终审/).click(); await page.waitForTimeout(300)
  const opened = await list('终审').boundingBox()
  assert.ok(opened.y + opened.height <= cancel.y, '点开的明细不能被按钮盖住'); assert.ok(await visible('第 427 页')); await shot('huge-small')
  assert.equal(await page.locator('[data-convert]').evaluate((e) => e.scrollWidth > e.clientWidth), false)
  assert.deepEqual(errors, [])
  console.log('复核等待页：通过', data)
} catch (e) {
  await shot('failed').catch(() => {})
  console.error('现场：' + data, errors)
  throw e
} finally { await app.close() }
