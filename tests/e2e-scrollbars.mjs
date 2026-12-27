// 端到端：滚动条。系统设成「滚动时」和「始终」各跑一遍；拖、点、贴底的横条、查找命中、标题和对话的位置、文档库的分组。
import { launch } from './launch.mjs'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import assert from 'node:assert/strict'

const ALWAYS = process.env.PART === 'always'
const data = mkdtempSync(join(tmpdir(), 'yi-bars-'))
const shots = process.env.SHOTS ?? data
const lib = join(data, 'lib')
const folder = join(lib, 'doc1')
mkdirSync(folder, { recursive: true })
const words = 'The attention mechanism lets a model look back at the relevant parts of the source sentence, which helps with long inputs and noisy samples alike.'
const filler = (n, k) => Array.from({ length: n }, (_, i) => `Paragraph ${k}.${i + 1}. ${words} ${i % 6 === 2 ? 'Here the zebra appears once.' : ''} ${words}`)
const head = Array.from({ length: 14 }, (_, n) => `LongVariable${n}`)
const WIDE = `| ${head.join(' | ')} |\n|${'---|'.repeat(14)}\n${Array.from({ length: 60 }, (_, r) => `| ${head.map((_, n) => `${r}.${n}123***`).join(' | ')} |`).join('\n')}`
const md = ['# Scroll Paper', ...filler(3, 0), '## Introduction', ...filler(9, 1), '## Data', ...filler(4, 2), WIDE, ...filler(5, 3), '## Results', ...filler(12, 4), '## Conclusion', ...filler(7, 5)].join('\n\n') + '\n'
writeFileSync(join(folder, 'in.md'), md)
writeFileSync(join(folder, 'document.json'), JSON.stringify({ title: 'Scroll Paper', stage: 'ready', updated: new Date().toISOString() }))
mkdirSync(join(lib, 'short'))
writeFileSync(join(lib, 'short', 'in.md'), ['# Short', ...filler(3, 9)].join('\n\n'))
writeFileSync(join(lib, 'short', 'document.json'), JSON.stringify({ title: 'AAA Short', stage: 'ready', updated: '2026-01-02T00:00:00.000Z' }))
for (let i = 0; i < 40; i++) {
  mkdirSync(join(lib, 'x' + i))
  writeFileSync(join(lib, 'x' + i, 'in.md'), '# X\n')
  writeFileSync(join(lib, 'x' + i, 'document.json'), JSON.stringify({ title: `${String.fromCharCode(66 + (i >> 2))} paper ${i}`, stage: 'ready', updated: new Date(2025, i % 12, 3).toISOString() }))
}
const answer = (i) => (i === 1 ? '结果汇总在下面这张表里，一共比较了三种做法在两组样本上的差别，请先看最后一列。\n\n| a | b |\n|---|---|\n| 1 | 2 |\n| 3 | 4 |\n| 5 | 6 |' : `第 ${i} 问的回答。${'这里把方法和样本都交代了一遍，说明为什么要这样估计。'.repeat(8)}`)
writeFileSync(join(folder, 'chat-ask.json'), JSON.stringify(Array.from({ length: 6 }, (_, i) => [{ role: 'user', text: `第 ${i} 个问题：样本是怎么选的？` }, { role: 'agent', text: answer(i) }]).flat()))

const app = await launch(data, { LIBRARY_DIR: lib, ...(ALWAYS && { YI_BARS: 'Always' }) })
const page = await app.firstWindow()
// 有人正在用这台电脑时，真的鼠标扫过窗口会打断拖动：只认测试自己发的
await app.evaluate(({ BrowserWindow }) => { const w = BrowserWindow.getAllWindows()[0]; w.setIgnoreMouseEvents(true); w.setSize(1440, 860) })
page.setDefaultTimeout(6000)
const errors = []
page.on('pageerror', (e) => errors.push(e.message))
page.on('console', (m) => m.type() === 'error' && errors.push(m.text()))
const wait = (n) => page.waitForTimeout(n)
const until = async (what, test) => { for (let i = 0; i < 80; i++) { if (await test()) return; await wait(50) } throw new Error('等不到：' + what) }
const shot = (name) => page.screenshot({ path: join(shots, `bars-${ALWAYS ? 'always' : 'auto'}-${name}.png`) })
process.on('uncaughtException', async (e) => { console.error(e); await shot('failed').catch(() => {}); console.error('现场', shots); await app.close(); process.exit(1) })

/** 某个滚动区的条：看位置认出是谁的 */
const bar = (sel, axis = 'y') => page.evaluate(([sel, axis]) => {
  const el = document.querySelector(sel)
  const r = el.getBoundingClientRect()
  const zone = [...document.querySelectorAll(`.yi-scrollbar[data-axis="${axis}"]:not([hidden])`)].find((z) => { const b = z.getBoundingClientRect(); return axis === 'y' ? Math.abs(b.right - r.right) < 3 && b.top >= r.top - 3 && b.bottom <= r.bottom + 3 : b.left >= r.left - 3 && b.right <= r.right + 3 && b.bottom <= r.bottom + 16 })
  if (!zone) return null
  const thumb = zone.querySelector('.yi-scroll-thumb')
  const [z, t] = [zone, thumb].map((e) => { const b = e.getBoundingClientRect(); return { x: b.x, y: b.y, w: b.width, h: b.height } })
  return { zone: z, thumb: t, opacity: Number(getComputedStyle(thumb).opacity), color: getComputedStyle(thumb).backgroundColor, pinned: zone.hasAttribute('data-pinned'), hits: zone.querySelectorAll('.yi-scroll-hits > i').length, ticks: zone.querySelectorAll('.yi-scroll-ticks > i').length }
}, [sel, axis])
const PREVIEW = '[data-place="line"]'
const top = (sel = PREVIEW) => page.locator(sel).first().evaluate((el) => el.scrollTop)
const card = page.locator('.yi-scroll-card')
const away = () => page.mouse.move(700, 400)

await page.click('[data-sidebar="menu-button"]:has-text("Scroll Paper")')
await page.click('role=tab[name="预览"]')
await page.waitForSelector(PREVIEW + ' .yi-table', { state: 'attached' })
await away(); await wait(1300)

// ── 显不显示跟着系统设置，都不占宽度 ──
let b = await bar(PREVIEW)
assert(b, '正文应有滚动条')
assert.equal(b.opacity, ALWAYS ? 1 : 0, '停着时的显隐')
assert.equal(await page.locator(PREVIEW).evaluate((el) => el.offsetWidth - el.clientWidth), 0, '不占宽度')
assert.deepEqual([b.zone.w, b.thumb.w], [16, 4])
await page.mouse.wheel(0, 300)
await until('滚动时露出来', async () => (await bar(PREVIEW)).opacity === 1)
await shot('preview')
if (!ALWAYS) await until('停下后淡出', async () => (await bar(PREVIEW)).opacity === 0)
assert.equal(await page.evaluate(() => [...document.querySelectorAll('*')].filter((e) => getComputedStyle(e).scrollbarWidth !== 'none').length), 0, '不留原生的条')

// ── 只超出一点的页面，滑块不超过四成 ──
await page.locator(PREVIEW).evaluate((el) => (el.scrollTop = 0))
await page.click('[data-sidebar="menu-button"]:has-text("AAA Short")')
await page.click('role=tab[name="预览"]')
await page.waitForFunction(() => document.querySelector('.reading h1')?.textContent === 'Short')
await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1440, 420)); await wait(500)
b = await bar(PREVIEW)
assert(b && b.thumb.h <= (b.zone.h - 6) * 0.4 + 1 && b.thumb.h >= 32, '滑块封顶：' + JSON.stringify(b))
await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1440, 860))
await page.click('[data-sidebar="menu-button"]:has-text("Scroll Paper")')
await page.waitForSelector(PREVIEW + ' .yi-table', { state: 'attached' }); await wait(700)

// ── 指上去变宽，标题的位置露出来；点一下、拖一下 ──
b = await bar(PREVIEW)
const x = b.zone.x + b.zone.w - 6
await page.mouse.move(x, b.zone.y + b.zone.h * 0.6); await wait(900)
let h = await bar(PREVIEW)
assert.deepEqual([h.thumb.w, h.opacity, h.ticks], [8, 1, 5], '指着时：' + JSON.stringify(h))
await shot('ticks')
const ticks = await page.locator('.yi-scroll-ticks > i').evaluateAll((l) => l.map((e) => { const r = e.getBoundingClientRect(); return r.y + r.height / 2 }))
await page.mouse.move(x, ticks[3]); await wait(150)
assert.match(await card.innerText(), /^Results\nParagraph 4\.1\./, '标题的卡片')
await shot('heading-card')
await page.mouse.click(x, ticks[3]); await wait(800)
const gap = await page.evaluate((sel) => { const el = document.querySelector(sel); return [...el.querySelectorAll('h2')].find((n) => n.textContent === 'Results').getBoundingClientRect().top - el.getBoundingClientRect().top }, PREVIEW)
assert(Math.abs(gap - 24) < 6, '标题停在顶上 24px：' + gap)
// 点空的轨道翻九成屏
await page.locator(PREVIEW).evaluate((el) => (el.scrollTop = 0)); await wait(200)
const free = b.zone.y + b.zone.h - 5
await page.mouse.click(x, free); await wait(600)
const view = await page.locator(PREVIEW).evaluate((el) => el.clientHeight)
assert(Math.abs(await top() - view * 0.9) < 12, '翻一页：' + await top())
// 拖到底、拖回顶；滚轮在点击区上照样滚
b = await bar(PREVIEW)
await page.mouse.move(x, b.thumb.y + 10); await page.mouse.down()
await page.mouse.move(x, b.zone.y + b.zone.h + 40, { steps: 6 }); await wait(250)
await shot('drag')
assert(await page.locator(PREVIEW).evaluate((el) => el.scrollHeight - el.clientHeight - el.scrollTop < 3), '拖到底')
await page.mouse.move(x, b.zone.y - 40, { steps: 6 }); await page.mouse.up(); await wait(200)
assert(await top() < 2, '拖回顶')
await page.mouse.move(x, free); await page.mouse.wheel(0, 200); await wait(150)
assert(await top() > 150, '点击区上滚轮照样滚')

// ── 高过一屏的宽表：横条停在视口底下，滚到表尾就回到表下面 ──
await page.locator(PREVIEW + ' .yi-table').evaluate((el) => el.scrollIntoView({ block: 'start' })); await wait(500)
const TABLE = PREVIEW + ' .yi-table'
await away(); await page.mouse.move(705, 405)
await until('横条', async () => (await bar(TABLE, 'x'))?.opacity === 1)
let hx = await bar(TABLE, 'x')
const pane = await page.locator(PREVIEW).boundingBox()
assert(hx.pinned && Math.abs(hx.thumb.y + hx.thumb.h - (pane.y + pane.height)) < 6, '横条贴在视口底：' + JSON.stringify(hx))
assert(!/\/ 0\.|, 0\.\d+\)/.test(hx.color), '贴着时不透明：' + hx.color)
await shot('pinned')
await page.mouse.move(hx.thumb.x + 20, hx.thumb.y + 2); await page.mouse.down(); await page.mouse.move(hx.thumb.x + 160, hx.thumb.y + 2, { steps: 4 }); await page.mouse.up()
assert(await page.locator(TABLE).evaluate((el) => el.scrollLeft) > 60, '拖横条')
await page.locator(TABLE).evaluate((el) => el.scrollIntoView({ block: 'end' })); await page.locator(PREVIEW).evaluate((el) => (el.scrollTop += 120))
await away(); await page.mouse.move(706, 380); await wait(400)
hx = await bar(TABLE, 'x')
const end = await page.locator(TABLE).evaluate((el) => el.getBoundingClientRect().bottom)
assert(!hx.pinned && hx.thumb.y >= end - 1 && hx.thumb.y < end + 12, '到了表尾，横条在表下面：' + JSON.stringify([hx, end]))
await shot('table-end')

// ── 查找：每一处标在轨道上，停上去看前后文，点了滚到三分之一处 ──
await page.locator(PREVIEW).evaluate((el) => (el.scrollTop = 0))
await page.keyboard.press('Meta+f'); await page.keyboard.type('zebra')
await until('命中标在轨道上', async () => (await bar(PREVIEW)).hits >= 5)
await away(); await wait(ALWAYS ? 100 : 1200)
await shot('find')
const hits = await page.locator('.yi-scroll-hits > i').evaluateAll((l) => l.map((e) => { const r = e.getBoundingClientRect(); return r.y + r.height / 2 }))
await page.mouse.move(x, hits[3]); await wait(250)
assert.match(await card.innerText(), /Here the zebra appears once/, '命中的卡片')
await shot('find-card')
await page.mouse.click(x, hits[3]); await wait(800)
const at = await page.evaluate((sel) => { const [r] = CSS.highlights.get('yi-find-now'); const el = document.querySelector(sel); return { y: (r.getBoundingClientRect().top - el.getBoundingClientRect().top) / el.clientHeight, text: String(r) } }, PREVIEW)
assert(at.text === 'zebra' && Math.abs(at.y - 0.35) < 0.05, '点命中：' + JSON.stringify(at))
assert.match(await page.locator('[role="search"] [role="status"]').innerText(), /^4\//, '它成了当前一处')
await page.keyboard.press('Meta+f'); await page.keyboard.press('Escape'); await wait(200)
assert.equal((await bar(PREVIEW)).hits, 0, '关了查找就撤掉')

// ── 文档库：拖的时候报出分组；菜单、列表不被压着 ──
const SIDE = '[data-sidebar="content"]'
await page.click('[aria-label="排序"]'); await page.getByRole('menuitemradio', { name: '标题' }).click(); await wait(500)
b = await bar(SIDE)
const clear = await page.evaluate((sel) => { const el = document.querySelector(sel); return el.getBoundingClientRect().right - Math.max(...[...el.querySelectorAll('[data-doc] [data-sidebar="menu-button"]')].map((n) => n.getBoundingClientRect().right)) }, SIDE)
assert(clear >= 16, '条不压着列表：' + clear)
await page.mouse.move(b.thumb.x + 2, b.thumb.y + 8); await page.mouse.down(); await page.mouse.move(b.thumb.x + 2, b.thumb.y + 90, { steps: 5 }); await wait(250)
assert.match(await page.locator('.yi-scroll-bubble[data-on]').innerText(), /^[B-L]$/, '分组气泡')
await shot('bubble')
await page.mouse.up(); await wait(250)
assert.equal(await page.locator('.yi-scroll-bubble[data-on]').count(), 0)

// ── 对话：每一轮的位置 ──
if (!(await page.locator('[data-chat-scroll]').count())) await page.click('button[aria-label="右侧面板"]')
await page.getByRole('tab', { name: '研究' }).click().catch(() => {})
await page.waitForSelector('[data-turn]'); await wait(900)
b = await bar('[data-chat-scroll]')
await page.mouse.move(b.zone.x + 10, b.zone.y + 3); await wait(500)
const turns = await page.locator('.yi-scroll-ticks > i').evaluateAll((l) => l.map((e) => { const r = e.getBoundingClientRect(); return r.y + r.height / 2 }))
assert.equal(turns.length, 6)
await page.mouse.move(b.zone.x + 10, turns[1]); await wait(300)
assert.match(await card.innerText(), /^3 行的表格\n第 1 个问题：样本是怎么选的？\n结果汇总在下面这张表里.*最后一列。$/, '对话的卡片，不带表格里的数')
await shot('turn-card')

// ── 深色；高对比度换回系统的条；减弱动态没有过渡 ──
await page.evaluate(() => document.documentElement.classList.add('dark')); await wait(200); await shot('dark')
await page.evaluate(() => document.documentElement.classList.remove('dark'))
await page.emulateMedia({ reducedMotion: 'reduce' })
assert.equal(await page.locator('.yi-scroll-thumb').first().evaluate((e) => getComputedStyle(e).transitionProperty), 'none')
await page.emulateMedia({ reducedMotion: null, forcedColors: 'active' })
assert.deepEqual(await page.evaluate((sel) => [getComputedStyle(document.querySelector(sel)).scrollbarWidth, getComputedStyle(document.querySelector('.yi-scrollbars')).display], PREVIEW), ['auto', 'none'])
await page.emulateMedia({ forcedColors: 'none' })

assert.deepEqual(errors, [])
await app.close()
console.log('✓ 滚动条' + (ALWAYS ? '（始终显示）' : '（滚动时显示）'))
