// 端到端：Agent 对话、偏好、复核疑问、对话记录落盘、从手改学习。
// 第一部分不需要模型服务；设置环境变量 LIVE_CHAT=1 时再用项目 .env 里的模型实测（只发送下面自造的文稿）。
import { launch as launchApp } from './launch.mjs'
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

// 第三篇：带图片，测图片工具
const folder3 = join(lib, 'doc3')
mkdirSync(join(folder3, 'assets'), { recursive: true })
writeFileSync(join(folder3, 'in.md'), '# Images Probe\n\n![pic](assets/pic.png)\n\nFigure 1. Stripes.\n')
writeFileSync(join(folder3, 'document.json'), JSON.stringify({ title: 'Images', stage: 'ready', updated: new Date(1).toISOString() }))

const env = { LIBRARY_DIR: lib }
if (live) {
  const mine = parse(readFileSync(new URL('../.env', import.meta.url), 'utf8'))
  Object.assign(env, { LLM_BASE_URL: mine.AGENT_BASE_URL || mine.LLM_BASE_URL, LLM_MODEL: mine.AGENT_MODEL || mine.LLM_MODEL, LLM_API_KEY: mine.AGENT_API_KEY || mine.LLM_API_KEY })
}
writeFileSync(join(data, '.env'), Object.entries(env).map(([k, v]) => `${k}="${v}"`).join('\n'))

// 开发模式会读项目根目录的 .env；不实测模型时显式清空密钥，模拟「没配模型」
const launch = () => launchApp(data, { ...(live ? {} : { LLM_API_KEY: '', AGENT_API_KEY: '' }) })
let app = await launch()
let page = await app.firstWindow()
const errors = []
const watch = () => { page.on('pageerror', (e) => errors.push(e.message)); page.on('console', (m) => m.type() === 'error' && errors.push(m.text())) }
watch()
const wait = (n = 300) => page.waitForTimeout(n)
process.on('uncaughtException', async (e) => { console.error(e); await page.screenshot({ path: join(data, 'failed.png') }).catch(() => {}); console.error('现场', join(data, 'failed.png')); await app.close(); process.exit(1) })
const read = () => page.evaluate(() => window.yi.library.read('doc1', 'in.md'))
const panel = () => page.locator('aside[aria-label="右侧面板"]')
const prefs = () => JSON.parse(readFileSync(join(data, 'preferences.json'), 'utf8'))
const openDoc = async (name) => { await page.click(`[data-sidebar="menu-button"]:has-text("${name}")`); await page.waitForSelector('role=tab[name="编辑"]'); await page.click('role=tab[name="编辑"]') }
// 面板是懒加载的，打开文档后先等一会儿；确实没开（上次是收起的）才点按钮
const ensurePanel = async () => {
  const shown = await panel().waitFor({ timeout: 2500 }).then(() => true, () => false)
  if (!shown) await page.locator('button[aria-label="右侧面板"]').click()
  await panel().waitFor()
  await panel().getByRole('tab', { name: '修改' }).click()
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
await panel().getByText('有 2 处需要你确认').waitFor()
await panel().getByText('这句是摘要还是引言？').waitFor()
await panel().getByRole('button', { name: '让 Agent 改' }).click()
assert.match(await panel().locator('textarea').inputValue(), /^关于「We model growth」（这句是摘要还是引言？）：/, '点疑问把它带进输入框')
await panel().getByRole('button', { name: '不用改' }).click(); await wait(300)
await panel().getByText('有 1 处需要你确认').waitFor()
assert.equal(JSON.parse(readFileSync(join(folder, 'review-questions.json'), 'utf8')).length, 1)
await page.getByRole('button', { name: '撤销' }).click(); await panel().getByText('有 2 处需要你确认').waitFor()
await panel().getByText('全部忽略').click(); await wait(300)
assert.equal(existsSync(join(folder, 'review-questions.json')), false, '全部忽略后文件删掉')
assert.equal(JSON.parse(readFileSync(join(folder, 'document.json'), 'utf8')).reviewQuestions, undefined)
assert.equal(await panel().getByText(/手改了/).count(), 0, '没手改过，不显示学习提示')

// ── 新对话：清掉记录文件 ──
assert.equal(existsSync(join(folder, 'chat.json')), true)
const bubble = page.getByRole('dialog', { name: '开始新对话？' })
const fresh = panel().getByRole('button', { name: '新对话' })
await fresh.click(); await bubble.waitFor(); await wait(300)
if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT })
const [ask, from] = [await bubble.boundingBox(), await fresh.boundingBox()]
assert.ok(ask.y >= from.y + from.height && ask.x + ask.width <= await page.evaluate(() => innerWidth), '气泡从按钮下面冒出来，不出窗口')
assert.ok(await bubble.locator('svg').evaluate((el) => { const r = el.getBoundingClientRect(); return r.width > 10 && getComputedStyle(el).visibility === 'visible' }), '尾巴看得见')
await page.keyboard.press('Enter'); await bubble.waitFor({ state: 'detached' })
assert.equal(existsSync(join(folder, 'chat.json')), true, '默认停在「留着」，按回车不删')
await fresh.click(); await bubble.waitFor(); await page.keyboard.press('Escape'); await bubble.waitFor({ state: 'detached' })
assert.equal(existsSync(join(folder, 'chat.json')), true, '按 Esc 不删')
await fresh.click(); await bubble.getByRole('button', { name: '删掉并新开' }).click(); await wait(500)
assert.equal(existsSync(join(folder, 'chat.json')), false, '新对话清掉落盘的记录')
await panel().getByText('上次：把作者行补全').waitFor({ state: 'detached' })
// ── 布局：按钮在右上角的顶部栏；面板是顶部栏下面独立的一整列，和阅读区（含大纲）并排、不重叠；空状态只有一句话 ──
await panel().getByText('告诉我怎么改这篇稿子', { exact: true }).waitFor()
assert.equal(await panel().getByText(/以后都|回车发送|选中一段/).count(), 0, '空状态只留一句话')
assert.equal(await panel().locator('textarea').getAttribute('placeholder'), null, '输入框没有提示行')
await page.click('role=tab[name="预览"]')
const pin = page.locator('button[aria-label="目录"]')
if ((await pin.getAttribute('aria-pressed')) !== 'true') await pin.click() // 把大纲固定出来：它最容易和右侧面板挤在一起
await wait(400)
const geo = await page.evaluate(() => {
  const box = (el) => { const r = el.getBoundingClientRect(); return { l: r.left, t: r.top, r: r.right, b: r.bottom } }
  return { win: { w: innerWidth, h: innerHeight }, btn: box(document.querySelector('button[aria-label="右侧面板"]')), panel: box(document.querySelector('aside[aria-label="右侧面板"]')), header: box(document.querySelector('header')), paper: box(document.querySelector('.yi-paper')), outline: [...document.querySelectorAll('nav, [data-outline]')].map(box) }
})
assert.ok(geo.btn.t >= geo.header.t && geo.btn.b <= geo.header.b, '按钮在顶部栏里')
assert.ok(geo.win.w - geo.btn.r < 24, `按钮在右上角：距右边 ${geo.win.w - geo.btn.r}px`)
assert.ok(Math.abs(geo.panel.t - geo.header.b) <= 1 && Math.abs(geo.panel.b - geo.win.h) <= 1, '面板从顶部栏下沿到窗口底部')
assert.ok(Math.abs(geo.panel.r - geo.win.w) <= 1, '面板贴着窗口右边')
assert.ok(geo.paper.r <= geo.panel.l + 1, `阅读区在面板左边，不重叠：阅读区右 ${geo.paper.r}，面板左 ${geo.panel.l}`)
for (const o of geo.outline) assert.ok(o.r <= geo.panel.l + 1, '大纲不压到面板上')
await page.screenshot({ path: join(data, 'layout.png') })
await pin.click() // 还原
await page.click('role=tab[name="编辑"]')
await page.screenshot({ path: join(data, 'chat-empty.png') })

const resizeHandle = page.getByRole('separator', { name: '调整 Agent 侧栏宽度' })
const originalWidth = (await panel().boundingBox()).width
const handleBox = await resizeHandle.boundingBox()
await page.mouse.move(handleBox.x + handleBox.width / 2, handleBox.y + 100)
await page.mouse.down()
await page.mouse.move(handleBox.x - 64, handleBox.y + 100, { steps: 8 })
await page.mouse.up()
await page.waitForFunction((width) => Number(localStorage.getItem('yi.chat.width')) > width + 40, originalWidth)
const resizedWidth = (await panel().boundingBox()).width
assert.ok(resizedWidth > originalWidth + 40, '拖动分隔线会加宽 Agent 侧栏')
const chatToggle = page.getByRole('button', { name: '右侧面板' })
await chatToggle.click()
await panel().waitFor({ state: 'hidden' })
await chatToggle.click()
await panel().waitFor()
assert.ok(Math.abs((await panel().boundingBox()).width - resizedWidth) <= 1, '重新打开侧栏会恢复已记住的宽度')
// 完全收起、卸载之后再打开，宽度也要回来
await chatToggle.click()
await panel().waitFor({ state: 'detached' })
await chatToggle.click()
await panel().waitFor(); await wait(400)
assert.ok(Math.abs((await panel().boundingBox()).width - resizedWidth) <= 1, '收起停稳后再打开会恢复宽度')
// 开合时正文宽度连续变化（文字跟着换行），不是一步跳到最终排版；停稳后不留痕迹
for (const name of ['右侧面板', '目录', '收起侧边栏（⌘B）', '展开侧边栏（⌘B）', '右侧面板', '目录']) {
  const widths = await page.evaluate(async (label) => {
    const body = document.querySelector('[data-doc-body]'), out = [body.getBoundingClientRect().width]
    document.querySelector(`button[aria-label="${label}"]:not([inert] *)`).click()
    for (const end = performance.now() + 700; performance.now() < end; ) { await new Promise(requestAnimationFrame); out.push(body.getBoundingClientRect().width) }
    return out
  }, name)
  const total = Math.abs(widths.at(-1) - widths[0]), steps = widths.slice(1).map((w, i) => Math.abs(w - widths[i]))
  assert(total > 100, `${name}：正文宽度应改变`)
  assert(steps.filter((s) => s > 0.5).length >= 8 && Math.max(...steps) < total * 0.4, `${name}：应逐步变化，最大一步 ${Math.max(...steps)} / ${total}`)
  assert.equal(await page.evaluate(() => [...document.documentElement.attributes].some((a) => a.name.startsWith('data-slide')) || !!document.querySelector('[style*="content-visibility: hidden"]')), false, `${name}：停稳后应还原`)
}
// 滑到一半反复点：最后停在开着，宽度不变
for (let i = 0; i < 4; i++) { await chatToggle.click(); await wait(60) }
await wait(400)
assert.ok(Math.abs((await panel().boundingBox()).width - resizedWidth) <= 1, '连点之后宽度不变')
assert.ok(Math.abs((await panel().boundingBox()).x + resizedWidth - (await page.evaluate(() => innerWidth))) <= 1, '连点之后贴着窗口右边')
await chatToggle.hover()
assert.equal(await page.getByRole('tooltip').count(), 0)
const sendButton = panel().getByRole('button', { name: '新对话' })
assert.equal(await sendButton.getAttribute('title'), null)

// ── 偏好设置：加、改、停用、删，没有数量和长度上限 ──
await page.getByText('设置', { exact: true }).first().click(); await wait(400)
await page.getByRole('tab', { name: '偏好' }).click()
await page.getByText('还没有保存的偏好').waitFor()
const add = page.getByRole('textbox', { name: '新增偏好' })
await page.screenshot({ path: join(data, 'prefs-empty.png') })
await page.getByRole('button', { name: '人名保留英文，不翻译' }).click()
assert.equal(await add.inputValue(), '人名保留英文，不翻译', '点例子填进输入框，不直接保存')
await add.fill('目录一律删掉'); await add.press('Enter'); await wait(400)
const rows = page.getByRole('textbox', { name: /第 \d+ 条偏好的内容/ })
await rows.first().waitFor()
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
await page.getByRole('switch', { name: '启用第 1 条偏好' }).click(); await wait(300)
assert.equal(prefs()[0].enabled, false)
await row.fill('不要这次修改'); await row.press('Escape'); await wait(300)
assert.equal(await row.inputValue(), '目录和图目录一律删掉', 'Esc 撤回修改，设置仍开着')
assert.equal(prefs()[0].text, '目录和图目录一律删掉')
await page.screenshot({ path: join(data, 'prefs-list.png') })
await page.getByRole('button', { name: '删除' }).first().click(); await wait(300)
assert.equal(prefs().length, 1)
await page.getByRole('button', { name: '撤销', exact: true }).click(); await wait(300)
assert.deepEqual(prefs().map((p) => [p.text, p.enabled]), [[long, true], ['目录和图目录一律删掉', false]], '撤销删除后仍是停用状态')
await page.getByRole('button', { name: '删除' }).first().click(); await wait(300)
await page.getByRole('button', { name: '删除' }).first().click(); await wait(300)
assert.equal(prefs().length, 0)
await page.keyboard.press('Escape'); await wait(300)

// ── 没配模型时发消息：给出看得懂的原因，面板不卡住 ──
if (!live) {
  await panel().locator('textarea').fill('把标题改一下')
  await panel().getByRole('button', { name: '发送' }).click()
  await panel().getByText('请先在设置中配置 Agent 模型').waitFor()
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
  await panel().getByText('请先在设置中配置 Agent 模型').waitFor()
  assert.equal(readFileSync(join(lib, 'doc2', 'review-baseline.txt'), 'utf8').includes('Fig. 1.'), true, '学习失败时基线不动，下次还能学')
}

// ── 图片工具：不用模型，直接调用，验证真实画布引擎 ──
const paint = (w, h, rects, mime = 'image/png') => page.evaluate(([w, h, rects, mime]) => {
  const c = document.createElement('canvas'); c.width = w; c.height = h
  const g = c.getContext('2d')
  for (const [color, x, y, rw, rh] of rects) { g.fillStyle = color; g.fillRect(x, y, rw, rh) }
  return c.toDataURL(mime, 0.95).split(',')[1]
}, [w, h, rects, mime])
/** 在界面里解码这个文件，返回尺寸和几个点的颜色（用 data URL，不涉及跨域） */
const probe = (path, points = [], mime = 'image/png') => page.evaluate(async ([b64, mime, points]) => {
  const img = new Image(); img.src = `data:${mime};base64,${b64}`; await img.decode()
  const c = document.createElement('canvas'); c.width = img.naturalWidth; c.height = img.naturalHeight
  const g = c.getContext('2d', { willReadFrequently: true }); g.drawImage(img, 0, 0)
  return { w: c.width, h: c.height, px: points.map(([x, y]) => [...g.getImageData(x, y, 1, 1).data]) }
}, [readFileSync(path).toString('base64'), mime, points])
const near = (px, want, tol = 16) => assert.ok(px.slice(0, 3).every((v, i) => Math.abs(v - want[i]) <= tol), `颜色应接近 ${want}，实际 ${px}`)
const RED = [255, 0, 0], GREEN = [0, 255, 0], BLUE = [0, 0, 255], BLACK = [0, 0, 0]
const asset = (n) => join(folder3, 'assets', n)
const stripes = () => paint(300, 100, [['#f00', 0, 0, 100, 100], ['#0f0', 100, 0, 100, 100], ['#00f', 200, 0, 100, 100]])
const writeStripes = async () => writeFileSync(asset('pic.png'), Buffer.from(await stripes(), 'base64'))
const edit = (file, op) => page.evaluate(([f, o]) => window.yi.images.edit('doc3', f, o), [file, op])
await writeStripes()
const original = readFileSync(asset('pic.png'))
assert.deepEqual((await probe(asset('pic.png'), [[10, 50], [150, 50], [290, 50]])).px.map((p) => p.slice(0, 3)), [RED, GREEN, BLUE], '测试图：红绿蓝三条')

// 翻转：左右互换
let e = await edit('assets/pic.png', { op: 'flip', axis: 'horizontal' })
assert.deepEqual([e.width, e.height, e.action], [300, 100, '左右翻转'])
let r = await probe(asset('pic.png'), [[10, 50], [290, 50]]); near(r.px[0], BLUE); near(r.px[1], RED)
// 还原：字节与原图完全一致，还原本身也留了备份
const back = await page.evaluate((b) => window.yi.images.restore('doc3', b), e.backup)
assert.ok(readFileSync(asset('pic.png')).equals(original), '还原后与原图字节一致')
assert.equal(back.action, '还原')
assert.ok(readFileSync(join(folder3, back.backup)).length > 0)
// 旋转 90°：宽高互换，左边的红色转到上面
e = await edit('pic.png', { op: 'rotate', degrees: 90 })
assert.deepEqual([e.width, e.height, e.beforeWidth, e.beforeHeight], [100, 300, 300, 100])
r = await probe(asset('pic.png'), [[50, 10], [50, 150], [50, 290]]); near(r.px[0], RED); near(r.px[1], GREEN); near(r.px[2], BLUE)
await writeStripes()
// 按比例裁切右半：150×100，左边是绿色、右边是蓝色
e = await edit('assets/pic.png', { op: 'crop', x: 0.5, y: 0, width: 0.5, height: 1, unit: 'ratio' })
assert.deepEqual([e.width, e.height], [150, 100])
r = await probe(asset('pic.png'), [[5, 50], [145, 50]]); near(r.px[0], GREEN); near(r.px[1], BLUE)
await writeStripes()
// 像素裁切、缩放
e = await edit('pic.png', { op: 'crop', x: 100, y: 0, width: 100, height: 50 })
assert.deepEqual([e.width, e.height], [100, 50]); await writeStripes()
e = await edit('pic.png', { op: 'resize', scale: 2 }); assert.deepEqual([e.width, e.height], [600, 200]); await writeStripes()
e = await edit('pic.png', { op: 'resize', width: 150 }); assert.deepEqual([e.width, e.height], [150, 50], '只给宽时保持宽高比'); await writeStripes()
// 任意角度：画布放大，空出的角是透明的
e = await edit('pic.png', { op: 'rotate', degrees: 45 })
assert.ok(Math.abs(e.width - 283) <= 1 && Math.abs(e.height - 283) <= 1, `45° 旋转后约 283×283，实际 ${e.width}×${e.height}`)
r = await probe(asset('pic.png'), [[2, 2]]); assert.equal(r.px[0][3], 0, 'PNG 空出的角落是透明的'); await writeStripes()
// 裁掉空白边：白底上一块 20×10 的黑色，位置 (40,25)
writeFileSync(asset('white.png'), Buffer.from(await paint(100, 60, [['#fff', 0, 0, 100, 60], ['#000', 40, 25, 20, 10]]), 'base64'))
e = await edit('white.png', { op: 'trim' })
assert.deepEqual([e.width, e.height], [20, 10], '裁掉白边后只剩黑块')
r = await probe(asset('white.png'), [[0, 0], [19, 9]]); near(r.px[0], BLACK); near(r.px[1], BLACK)
writeFileSync(asset('white.png'), Buffer.from(await paint(100, 60, [['#fff', 0, 0, 100, 60], ['#000', 40, 25, 20, 10]]), 'base64'))
e = await edit('white.png', { op: 'trim', padding: 5 }); assert.deepEqual([e.width, e.height], [30, 20], 'padding 在四周保留')
writeFileSync(asset('blank.png'), Buffer.from(await paint(20, 20, [['#fff', 0, 0, 20, 20]]), 'base64'))
await assert.rejects(edit('blank.png', { op: 'trim' }), /整张图都是空白/)
// JPEG：旋转后仍是合法的 JPEG
writeFileSync(asset('photo.jpeg'), Buffer.from(await paint(80, 40, [['#f00', 0, 0, 80, 40]], 'image/jpeg'), 'base64'))
e = await edit('photo.jpeg', { op: 'rotate', degrees: 90 })
assert.deepEqual([e.width, e.height], [40, 80])
assert.deepEqual([...readFileSync(asset('photo.jpeg')).subarray(0, 2)], [0xff, 0xd8], '仍是 JPEG')
r = await probe(asset('photo.jpeg'), [[20, 40]], 'image/jpeg'); near(r.px[0], RED, 40)
// 出错：原图不动；越界、路径、格式、参数
const before = readFileSync(asset('pic.png'))
await assert.rejects(edit('pic.png', { op: 'crop', x: 250, y: 0, width: 100, height: 50 }), /裁切区域超出图片范围（图片是 300×100）/)
await assert.rejects(edit('../in.md', { op: 'flip', axis: 'horizontal' }), /路径不对/)
await assert.rejects(edit('assets/missing.png', { op: 'flip', axis: 'horizontal' }), /找不到图片/)
await assert.rejects(edit('pic.png', { op: 'rotate', degrees: 'abc' }), /degrees 要是一个数字/)
await assert.rejects(page.evaluate(() => window.yi.images.restore('doc3', 'assets/pic.png')), /备份路径不对/)
assert.ok(readFileSync(asset('pic.png')).equals(before), '出错时图片没被改动')
await writeStripes()

// ── 真实模型 ──
if (live) {
  await learnBtn.click()
  await panel().getByText(/看了你手改的 3 处/).waitFor({ timeout: 180_000 })
  await panel().getByText(/你相对复核结果手改了/).waitFor({ state: 'detached' })
  assert.equal(readFileSync(join(lib, 'doc2', 'review-baseline.txt'), 'utf8'), caps('Figure'), '学完后基线更新为当前稿子')
  console.log('学到的偏好：', JSON.stringify(prefs().map((p) => p.text)))
  await page.evaluate(async () => { for (const p of await window.yi.memory.list()) await window.yi.memory.remove(p.id) })

  // Agent 用自然语言处理图片：顺时针转 90° 再裁掉最上面三分之一；文档预览里的图要自动刷新
  await openDoc('Images')
  await page.click('role=tab[name="预览"]')
  await ensurePanel()
  await page.waitForFunction(() => document.querySelector('.reading img')?.naturalWidth === 300)
  await panel().locator('textarea').fill('assets/pic.png 是红绿蓝三条竖条。请先把它顺时针旋转 90 度，再把最上面的三分之一裁掉。改完看一眼确认。')
  await panel().getByRole('button', { name: '发送' }).click()
  await panel().getByText('assets/pic.png', { exact: true }).first().waitFor({ timeout: 240_000 })
  await panel().getByRole('button', { name: '发送' }).waitFor({ timeout: 240_000 }) // 这一轮结束
  r = await probe(asset('pic.png'), [[50, 10], [50, 190]])
  assert.deepEqual([r.w, r.h], [100, 200], `最终应是 100×200，实际 ${r.w}×${r.h}`)
  near(r.px[0], GREEN, 40); near(r.px[1], BLUE, 40)
  await page.waitForFunction(() => document.querySelector('.reading img')?.naturalWidth === 100, null, { timeout: 15_000 }) // 预览里的图自动刷新了
  await page.screenshot({ path: join(data, 'chat-images.png') })
  // 点第一张卡片的「还原」：界面里的图也跟着变
  await panel().getByRole('button', { name: '还原', exact: true }).first().click()
  await panel().getByText(/已还原：/).first().waitFor()
  await page.waitForFunction(() => document.querySelector('.reading img')?.naturalWidth !== 100, null, { timeout: 15_000 })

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

// 固定回复和提议，覆盖真实侧栏渲染，不依赖模型输出。
const markdownTable = '| 样本 | 数量 |\n| --- | --- |\n| 对照组 | 12 |'
const htmlTable = '<table><tbody><tr><th>样本</th><th>数量</th></tr><tr><td>实验组</td><td>18</td></tr></tbody></table>'
const wideTable = '| ' + Array.from({ length: 10 }, (_, i) => '指标 ' + i).join(' | ') + ' |\n| ' + Array(10).fill('---').join(' | ') + ' |'
const fence = String.fromCharCode(96).repeat(3)
const chart = '<svg viewBox="0 0 40 20" aria-label="样本图"><path stroke="blue" d="M1 1L39 19"/></svg>'
const reply = ['**表格预览**', markdownTable, htmlTable, fence + 'html\n' + htmlTable.replace('实验组', '围栏预览') + '\n' + fence, wideTable, '$x^2$', fence + 'text\n表格源码示例\n' + fence, fence + 'svg\n' + chart + '\n' + fence].join('\n\n')
await app.evaluate(({ ipcMain }, fixture) => {
  ipcMain.removeHandler('chat:send')
  ipcMain.handle('chat:send', (event, id, request) => {
    event.sender.send('chat:event', { id, type: 'text', delta: fixture.reply })
    return { reply: fixture.reply, proposal: request.text + '\n\n' + fixture.proposal }
  })
}, { reply, proposal: [markdownTable, htmlTable, chart].join('\n\n') })
await openDoc('Probe')
await ensurePanel()
await panel().getByRole('button', { name: '发送' }).waitFor()
await panel().locator('textarea').fill('展示表格并加入稿子')
await panel().getByRole('button', { name: '发送' }).click()
await panel().locator('strong').filter({ hasText: '表格预览' }).waitFor()
await panel().locator('td').filter({ hasText: '围栏预览' }).waitFor()
await panel().locator('.katex').waitFor()
await panel().locator('pre code').filter({ hasText: '表格源码示例' }).waitFor()
assert.equal(await panel().locator('table').count(), 4, '回复渲染 Markdown、HTML、围栏 HTML 和宽表格')
const wide = panel().locator('table').filter({ hasText: '指标 9' })
assert.ok(await wide.evaluate((table) => { const box = table.closest('.yi-table'); return box.scrollWidth > box.clientWidth }), '宽表格在自身容器中横滚')
assert.ok(await panel().evaluate((el) => el.scrollWidth <= el.clientWidth), '宽表格不会撑宽侧栏')
const proposal = panel().getByRole('region', { name: '建议改动' }).last()
await proposal.getByRole('button', { name: /查看改动/ }).click()
assert.equal(await proposal.locator('table').count(), 2, '展开的 Diff 渲染 Markdown 和 HTML 表格')
assert.equal(await proposal.getByText('+新增', { exact: true }).count(), 3, '两张表和一张图都标为新增')
const graphs = panel().getByRole('img', { name: '样本图', exact: true })
assert.equal(await graphs.count(), 2, '回复和 Diff 都显示 SVG')
for (const graph of await graphs.all()) await graph.evaluate((img) => img.decode())

const real = errors.filter((e) => !/Autofill|DevTools/.test(e))
assert.deepEqual(real, [], '界面没有报错')
console.log('通过', live ? '（含真实模型）' : '', '截图：', data)
await app.close()
