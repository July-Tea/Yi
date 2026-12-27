// 端到端：阅读体验——偏好设置、双指放大、悬停预览、目录、阅读位置、图片放大。不需要任何模型服务。
import { launch as launchApp } from './launch.mjs'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, writeFileSync, copyFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import assert from 'node:assert/strict'

const data = mkdtempSync(join(tmpdir(), 'yi-read-'))
const lib = join(data, 'lib')
const folder = join(lib, 'doc1')
mkdirSync(join(folder, 'assets'), { recursive: true })
copyFileSync(new URL('../logo/logo.svg', import.meta.url), join(folder, 'assets', 'f.svg'))
const filler = (n) => Array.from({ length: n }, (_, i) => `Paragraph ${i + 1} of this section. The attention mechanism lets a model look back at the “relevant” parts of the source sentence, which helps with long inputs.`)
const svg = '<div>\n<svg viewBox="0 0 160 60" aria-label="内嵌实验图">\n<defs><style>.series{stroke:#2875ad;fill:none}</style></defs>\n\n<path class="series" d="M5 10 L80 45 L155 25"/><text x="5" y="58">实验图标签</text>\n</svg>\n</div>'
const B = [
  '# Reading Test Paper', '## Introduction', 'Prior work[^1] established the baseline [1, 2]. See Figure 1 and Table 1 for details. Energy scales as m<sup>2</sup> here.',
  '[^1]: This is the footnote body with $E=mc^2$.', ...filler(12), '## Method', 'Our method follows [2] closely, as Fig. 1 shows.', 'Earlier studies (Roe, 2019) and Poe *et al.* (2018) disagree, but in 2019 nobody checked.',
  '![flow](assets/f.svg)', 'Figure 1. The overall flow of the method.', 'Table 1. Main results.', '| model | score |\n|---|---|\n| ours | 0.9 |', ...filler(14), '## Conclusion', ...filler(8),
  '## References', '[1] Smith, A. (2020). A first paper.\n[2] Doe, B. (2021). A second paper.', '- Roe, C. (2019). The Roe study.', '- Poe, D., & Low, E. (2018). The Poe study.', svg
]
const zh = (t) => t.startsWith('![') || t.startsWith('[1]') || t.startsWith('- ') ? t : t.startsWith('Earlier') ? '早期研究（Roe，2019）与 Poe 等人（2018）意见不一。' : t.startsWith('## References') ? '## 参考文献' : t.startsWith('#') ? t.replace(/^(#+ )/, '$1译·') : t.startsWith('[^1]') ? '[^1]: 这是脚注的中文内容。' : t.startsWith('Figure 1') ? '图 1：方法的整体流程。' : t.startsWith('Prior') ? '已有工作[^1]确立了基线 [1, 2]。细节见图 1 和表 1。' : `这是中文译文段落，用于检查中英文混排 mixed text 123 的效果。${t.length}`
const hash = (s) => createHash('sha256').update(s).digest('hex').slice(0, 16)
writeFileSync(join(folder, 'in.md'), B.join('\n\n') + '\n')
writeFileSync(join(folder, 'document.json'), JSON.stringify({ title: 'Probe', stage: 'ready', updated: new Date().toISOString() }))
writeFileSync(join(folder, 'in.yi.json'), JSON.stringify({ language: '简体中文', model: 'm', total: B.length, entries: B.map((b) => ({ hash: hash(b), text: zh(b), manual: true })) }))
// 第二篇：没有标题，也没有译文
mkdirSync(join(lib, 'doc2'))
const rawTable = '<table><caption>原始 HTML 表格</caption><tbody><tr><td>一</td><td>二</td></tr></tbody></table>'
const htmlFence = String.fromCharCode(96).repeat(3)
const fencedTable = [htmlFence + 'html', rawTable.replace('原始 HTML 表格', '围栏 HTML 表格'), htmlFence].join('\n')
const plainFence = [htmlFence + 'text', '普通代码示例', htmlFence].join('\n')
writeFileSync(join(lib, 'doc2', 'in.md'), [...filler(3), rawTable, fencedTable, plainFence, ...filler(600)].join('\n\n') + '\n')
writeFileSync(join(lib, 'doc2', 'document.json'), JSON.stringify({ title: 'Plain', stage: 'ready', updated: new Date(0).toISOString() }))
writeFileSync(join(data, '.env'), `LIBRARY_DIR="${lib}"\n`)

const app = await launchApp(data)
const page = await app.firstWindow()
const errors = []
page.on('pageerror', (e) => errors.push(e.message))
page.on('console', (m) => m.type() === 'error' && errors.push(m.text()))
const wait = (n = 300) => page.waitForTimeout(n)
const shot = async (name) => page.screenshot({ path: join(data, name + '.png') })
const open = async () => { await page.click('[data-sidebar="menu-button"]:has-text("Probe")'); await page.waitForSelector('role=tab[name="编辑"]') }
const tab = async (name) => { await page.click(`role=tab[name="${name}"]`); await wait(700) }
const card = page.locator('[data-hover-card]')
process.on('uncaughtException', async (e) => { console.error(e); await page.screenshot({ path: join(data, 'failed.png') }).catch(() => {}); console.error('现场', join(data, 'failed.png')); await app.close(); process.exit(1) })
/** 把指针移到某段文字上（在给定范围内找第一处）。 */
async function hoverText(scope, needle) {
  await page.mouse.move(5, 5); await wait(350)
  const found = await page.evaluate(([scope, needle]) => {
    for (const root of document.querySelectorAll(scope)) {
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
      for (let n = walker.nextNode(); n; n = walker.nextNode()) {
        const at = n.data.indexOf(needle)
        if (at < 0) continue
        n.parentElement.scrollIntoView({ block: 'center' })
        const r = document.createRange(); r.setStart(n, at); r.setEnd(n, at + needle.length)
        window.__hover = r
        return true
      }
    }
    return false
  }, [scope, needle])
  assert(found, `页面上找不到「${needle}」`)
  await wait(200)
  // 屏外的段落滚到了才排版，停稳后再量位置
  const p = await page.evaluate(() => { const b = window.__hover.getClientRects()[0]; return { x: b.x + b.width / 2, y: b.y + b.height / 2 } })
  await page.mouse.move(p.x, p.y, { steps: 3 })
  await wait(450)
}
const cardText = async () => ((await card.count()) ? card.innerText() : '')
const pinch = (selector, delta, times = 8) => page.evaluate(([selector, delta, times]) => {
  const el = document.querySelector(selector)
  const r = el.getBoundingClientRect()
  for (let i = 0; i < times; i++) el.dispatchEvent(new WheelEvent('wheel', { deltaY: delta, ctrlKey: true, clientX: r.x + r.width / 2, clientY: r.y + r.height / 3, bubbles: true, cancelable: true }))
}, [selector, delta, times])
const PREVIEW = '.yi-paper .overflow-auto'
const PAIR = '.yi-paper .overflow-auto'
const toc = page.locator('nav[aria-label="目录"]')
const smart = () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.send('gesture:smartzoom'))
const metrics = (selector) => page.evaluate((s) => { const el = document.querySelector(s); const p = el.querySelector('.reading p'); return { top: el.scrollTop, sw: el.scrollWidth, cw: el.clientWidth, lines: Math.round(p.offsetHeight / parseFloat(getComputedStyle(p).lineHeight)), font: parseFloat(getComputedStyle(p).fontSize), seen: p.getBoundingClientRect().width } }, selector)

await open()
await tab('预览')
await shot('01-preview')

// 五段互不依赖，PART=1 到 6 只跑其中一段（run-e2e.mjs 用它并行），不设则全跑
const part = process.env.PART
const runs = (n) => !part || part === n
if (part && part !== '1' && part !== '6') { await page.click('button[aria-label="目录"]'); await wait(500) } // 第 1 段结束时目录是固定展开的，第 5 段末尾取消
if (runs('1')) {
// ── 悬停预览 ──
await page.hover('a[data-footnote-ref]'); await wait(450)
assert.match(await cardText(), /footnote body/)
assert.equal(await card.getByText('注释 1').count(), 0, '浮窗没有标题行')
assert.equal(await card.locator('.katex').count() > 0, true, '注释里的公式应渲染')
await shot('02-footnote')
// 能移进浮窗
await card.hover(); await wait(500)
assert.equal(await card.count(), 1, '指针移进浮窗不应消失')
await page.mouse.move(5, 5); await wait(500)
assert.equal(await card.count(), 0, '移开后应关闭')
await hoverText('.reading', '[1, 2]')
assert.match(await cardText(), /Smith[\s\S]*Doe/)
await shot('03-citation')
await hoverText('.reading', 'Figure 1')
assert.match(await cardText(), /overall flow/)
assert.equal(await card.locator('img').count(), 1, '图的预览应带图片')
await shot('04-figure')
await hoverText('.reading', 'Table 1')
await card.locator('table').waitFor({ timeout: 3000 })
// 单位的乘方不是引用；题注、条目自己不弹
await page.mouse.move(5, 5); await wait(400)
await page.evaluate(() => document.querySelector('.reading sup:not([data-footnote]):not(:has(a))').scrollIntoView({ block: 'center' }))
await page.hover('.reading sup:not(:has(a))'); await wait(450)
assert.equal(await card.count(), 0, 'm² 不应弹出预览')
await hoverText('.reading', 'Figure 1. The')
assert.equal(await card.count(), 0, '题注自己不弹')
// 作者–年份引用（含斜体 et al.）
await hoverText('.reading', 'Roe, 2019')
assert.match(await cardText(), /The Roe study/)
assert(!(await cardText()).includes('Poe'))
await hoverText('.reading', '(2018)')
assert.match(await cardText(), /The Poe study/)
await hoverText('.reading', 'in 2019 nobody')
assert.equal(await card.count(), 0, '正文里单纯的年份不弹')
// 跳到原处
await hoverText('.reading', '[1, 2]')
const before = (await metrics(PREVIEW)).top
await page.mouse.down(); await page.mouse.up(); await wait(400)
assert((await metrics(PREVIEW)).top > before + 500, '点引用应跳到参考文献')
assert.match(await page.locator('[data-flash]').innerText(), /Smith/, '到达处应点亮')
await wait(1800)
assert.equal(await page.locator('[data-flash]').count(), 0, '点亮是短暂的')
// 图号、脚注同样能跳
await hoverText('.reading', 'Figure 1'); await page.mouse.down(); await page.mouse.up(); await wait(400)
assert.equal(await page.locator('img[data-flash]').count(), 1, '点图号跳到图')
await page.evaluate((s) => (document.querySelector(s).scrollTop = 0), PREVIEW); await wait(2000)
await page.click('a[data-footnote-ref]'); await wait(400)
assert.match(await page.locator('[data-flash]').innerText(), /footnote body/, '点脚注跳到注释并点亮')

// ── 目录 ──
await page.evaluate((s) => (document.querySelector(s).scrollTop = 0), PREVIEW)
const current = () => toc.locator('[aria-current]').innerText().then((t) => t.trim())
// 默认不占版面：左缘一排短横线，指上去展开
assert.equal(await toc.getByRole('button', { name: /^(?!打开目录$).+/ }).count(), 0)
await shot('05-rail')
const rail = await toc.locator('[aria-hidden]').boundingBox()
assert(Math.abs(rail.x - (await page.locator('.yi-paper').boundingBox()).x) < 12, '目录应在左侧')
await page.mouse.move(rail.x + rail.width / 2, rail.y + rail.height / 2); await wait(400)
assert.deepEqual((await toc.getByRole('button', { name: /^(?!打开目录$).+/ }).allInnerTexts()).map((t) => t.trim()), ['Reading Test Paper', 'Introduction', 'Method', 'Conclusion', 'References', '注释'])
// 浮层不画滚动条：窗口压矮让它滚得起来，再滚一下
await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1280, 600))
await wait(300)
await toc.locator('[data-no-scrollbar]').evaluate((el) => { el.style.maxHeight = '60px'; el.dispatchEvent(new PointerEvent('pointerover', { bubbles: true })); el.scrollTop = 20 })
await wait(300)
assert.equal(await toc.locator('[data-no-scrollbar]').evaluate((el) => { const r = el.getBoundingClientRect(); return [...document.querySelectorAll('.yi-scrollbar:not([hidden])')].filter((z) => { const b = z.getBoundingClientRect(); return b.left < r.right && b.right > r.left && b.top < r.bottom && b.bottom > r.top }).length }), 0, '目录浮层不应有滚动条')
await toc.locator('[data-no-scrollbar]').evaluate((el) => { el.style.maxHeight = ''; el.scrollTop = 0 })
await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1280, 820))
await wait(300)
await page.mouse.move(rail.x + rail.width / 2, rail.y + rail.height / 2); await wait(400)
await toc.getByText('Method').click(); await wait(600)
assert.equal(await page.locator('h2[data-flash]').innerText(), 'Method', '点目录后标题点亮')
// 点过条目后点浮层空白处、指针稍微出界、挪到左边侧栏一点点，都不该收起
const pop = await toc.getByRole('button', { name: /^(?!打开目录$).+/ }).first().boundingBox()
await page.mouse.click(pop.x + pop.width / 2, pop.y - 3); await wait(700)
assert.equal(await toc.getByRole('button', { name: /^(?!打开目录$).+/ }).count(), 6, '点空白处不应收起')
await page.mouse.move(pop.x + pop.width + 30, pop.y + 20); await wait(700)
assert.equal(await toc.getByRole('button', { name: /^(?!打开目录$).+/ }).count(), 6, '稍微出界不应收起')
await page.mouse.move(pop.x - 30, pop.y + 40); await wait(700)
assert.equal(await toc.getByRole('button', { name: /^(?!打开目录$).+/ }).count(), 6, '稍微挪到左边不应收起')
assert.equal(await current(), 'Method', '当前章节应高亮')
await shot('05-rail-open')
await page.mouse.move(1000, 400) // 停留 400ms 后开始收，再滑 200ms
await toc.getByRole('button', { name: /^(?!打开目录$).+/ }).first().waitFor({ state: 'detached', timeout: 1500 })
assert.equal(await toc.getByRole('button', { name: /^(?!打开目录$).+/ }).count(), 0, '移开后收起')
// 顶栏最右的按钮把目录固定在左侧
const toggle = page.locator('button[aria-label="目录"]')
assert((await toggle.boundingBox()).x > (await page.locator('button[aria-label="导出"]').boundingBox()).x, '目录按钮应在最右')
await toggle.click(); await wait(500)
assert.equal(await toc.getByRole('button', { name: /^(?!打开目录$).+/ }).count(), 6)
const [panel, text] = [await toc.boundingBox(), await page.locator('.yi-paper').boundingBox()]
assert(panel.x + panel.width <= text.x + 1, '固定后正文让位')
await shot('05-outline')
// 再点是不显示，再点回到短横线，再点又是常驻；开着哪一种都记得住
const modes = () => toggle.evaluate((b) => [b.dataset.mode, b.getAttribute('aria-description'), localStorage.getItem('yi.outline')])
assert.deepEqual(await modes(), ['pinned', '常驻', 'pinned'])
await toggle.click(); await wait(500)
assert.deepEqual(await modes(), ['off', '不显示', 'off']); assert.equal(await toc.count(), 0, '不显示时短横线也没有')
assert((await page.locator('.yi-paper').boundingBox()).x <= panel.x + 1, '收起后正文占回来'); await shot('05-outline-off')
await tab('编辑'); assert.equal(await toc.count(), 0, '换页签也不出来'); await tab('预览')
await toggle.click(); await wait(400)
assert.deepEqual(await modes(), ['rail', '正常', 'rail'])
assert.equal(await toc.locator('[aria-hidden]').count(), 1); assert.equal(await toc.getByRole('button', { name: /^(?!打开目录$).+/ }).count(), 0, '回到短横线，不自己展开')
await toggle.click(); await wait(500)
assert.equal(await toc.getByRole('button', { name: /^(?!打开目录$).+/ }).count(), 6)

}

if (runs('4')) {
// ── 记住阅读位置 ──
await page.mouse.move(700, 400); await page.mouse.wheel(0, 300); await wait(700)
const at = (await metrics(PREVIEW)).top
await tab('编辑'); await tab('预览'); await wait(500)
assert(Math.abs((await metrics(PREVIEW)).top - at) < 40, `切页签回来应停在原处：${at} → ${(await metrics(PREVIEW)).top}`)
await page.reload(); await open(); await wait(1200)
assert(Math.abs((await metrics(PREVIEW)).top - at) < 40, `重新打开应停在原处：${at} → ${(await metrics(PREVIEW)).top}`)
assert.equal(await toc.getByRole('button', { name: /^(?!打开目录$).+/ }).count(), 6, '目录固定状态应被记住')
await page.evaluate((s) => (document.querySelector(s).scrollTop = 0), PREVIEW); await wait(500)

// ── 双指放大：整体放大、不重新换行、可横移，⌘0 复位 ──
const m0 = await metrics(PREVIEW)
await pinch(PREVIEW, -10); await wait(500)
const m1 = await metrics(PREVIEW)
assert(m1.seen > m0.seen * 1.5, '应放大'); assert.equal(m1.lines, m0.lines, '不应重新换行'); assert(m1.sw > m1.cw + 100, '应能左右平移')
assert.match(await page.locator('button[aria-label="恢复原大小"]').innerText(), /%/)
await shot('06-zoom')
await hoverText('.reading', '[1, 2]')
assert.match(await cardText(), /Smith/, '放大后悬停仍有效')
await page.mouse.move(5, 5); await wait(400)
await page.keyboard.press('Meta+0'); await wait(400)
assert.equal((await metrics(PREVIEW)).sw, m0.sw, '⌘0 应复位')
await pinch(PREVIEW, 30, 20); await wait(400)
assert.equal(await page.locator('button[aria-label="恢复原大小"]').count(), 0, '不能缩到比原大小还小')

// ── 快捷键 ──
const size = () => page.evaluate(() => parseFloat(getComputedStyle(document.querySelector('.yi-paper .reading p')).fontSize))
await page.keyboard.press('Meta+Equal'); await page.keyboard.press('Meta+Equal'); await wait(300)
assert.equal(await size(), 18, '⌘+ 增大字号')
await page.keyboard.press('Meta+Minus'); await wait(200)
assert.equal(await size(), 17, '⌘- 减小字号')
await page.keyboard.press('Meta+0'); await wait(200)
assert.equal(await size(), 16, '⌘0 回到默认字号')
await page.keyboard.press('Meta+Equal'); await pinch(PREVIEW, -10); await wait(500)
await page.keyboard.press('Meta+0'); await wait(300)
assert.equal(await size(), 17, '放大时 ⌘0 只复位放大')
await page.keyboard.press('Meta+0'); await wait(200)
await page.keyboard.press('Meta+Comma'); await wait(500)
assert.equal(await page.locator('role=dialog').count(), 1, '⌘, 打开设置')
await page.keyboard.press('Escape'); await wait(400)

// ── 经真实输入链路的捏合：只放大阅读区，窗口不缩放 ──
const cdp = await page.context().newCDPSession(page)
const at2 = await page.locator(PREVIEW).boundingBox()
await cdp.send('Input.synthesizePinchGesture', { x: at2.x + 200, y: at2.y + 200, scaleFactor: 2, gestureSourceType: 'mouse' }); await wait(600)
assert.equal(await page.locator('button[aria-label="恢复原大小"]').count(), 1)
assert.equal(await page.evaluate(() => visualViewport.scale), 1)
await page.keyboard.press('Meta+0'); await wait(300)
await cdp.send('Input.synthesizePinchGesture', { x: 100, y: 500, scaleFactor: 2, gestureSourceType: 'mouse' }); await wait(600)
assert.equal(await page.evaluate(() => visualViewport.scale), 1, '在侧栏上捏合，窗口不应缩放')

// ── 双指轻点两下（智能缩放）：放大指针下的段落，再来一次复原 ──
const para = page.locator(PREVIEW + ' .reading p').first()
await para.scrollIntoViewIfNeeded(); await para.hover()
const s0 = await metrics(PREVIEW)
await smart(); await wait(700)
const s1 = await metrics(PREVIEW)
assert(s1.seen > s0.seen * 1.1 && s1.seen >= s1.cw - 40, '应放大到铺满'); assert.equal(s1.lines, s0.lines)
const [pane, shown] = [await page.locator(PREVIEW).boundingBox(), await para.boundingBox()]
assert(shown.x >= pane.x - 1 && shown.x + shown.width <= pane.x + pane.width + 1, '放大后整段应看得见')
await shot('21-smart-zoom')
await smart(); await wait(700)
assert.equal((await metrics(PREVIEW)).sw, s0.sw, '再点两下复原')
// 系统事件和后备滚轮属于同一次手势，即使主线程忙、两者迟到也只切换一次。
await wait(500)
await para.hover()
await smart()
await wait(450)
await pinch(PREVIEW, 0, 1)
await wait(450)
assert.equal(await page.locator('button[aria-label="恢复原大小"]').count(), 1, '迟到的后备事件不能复原刚放大的页面')
await page.keyboard.press('Meta+0'); await wait(300)
// 后备路径：页面里只收到位移为零的 ctrl 滚轮事件
await wait(500); await pinch(PREVIEW, 0, 1); await wait(900)
assert.equal(await page.locator('button[aria-label="恢复原大小"]').count(), 1)
await page.keyboard.press('Meta+0'); await wait(300)

// ── 图片放大 ──
await page.locator('.reading img').first().scrollIntoViewIfNeeded()
await page.locator('.reading img').first().click(); await wait(500)
assert.equal(await page.getByRole('dialog', { name: '查看图片' }).locator('img').count(), 1)
await shot('07-lightbox')
await page.keyboard.press('Escape'); await wait(400)
assert.equal(await page.locator('role=dialog').count(), 0)

}

if (runs('2')) {
// ── 译文预览与翻译页 ──
await page.click('button[aria-label="显示译文"]'); await wait(600)
await page.evaluate((s) => (document.querySelector(s).scrollTop = 0), PREVIEW); await wait(300)
await page.hover('a[data-footnote-ref]'); await wait(450)
assert.match(await cardText(), /中文内容/)
await hoverText('.reading', '图 1')
assert.match(await cardText(), /整体流程/)
await page.mouse.move(5, 5); await wait(400)
await page.evaluate((s) => (document.querySelector(s).scrollTop = 0), PREVIEW)
await shot('08-preview-zh')
await tab('翻译')
await hoverText('[data-col="b"]', 'Roe，2019')
assert.match(await cardText(), /The Roe study/, '译文里的引用按原文参考文献查')
await hoverText('[data-col="b"]', '[1, 2]')
assert.match(await cardText(), /Smith/)
await page.mouse.move(5, 5); await wait(400)
await page.locator('[data-col="a"] sup[data-footnote]').first().scrollIntoViewIfNeeded()
await page.locator('[data-col="a"] sup[data-footnote]').first().hover(); await wait(450)
assert.match(await cardText(), /footnote body/, '原文栏显示原文注释')
await page.mouse.move(5, 5); await wait(400)
await page.locator('[data-col="b"] sup[data-footnote]').first().hover(); await wait(450)
assert.match(await cardText(), /中文内容/, '译文栏显示译文注释')
await shot('09-pair-footnote')
await page.mouse.move(5, 5); await wait(400)
assert((await toc.getByRole('button', { name: /^(?!打开目录$).+/ }).first().innerText()).includes('译·'), '翻译页目录用译文标题')
await page.evaluate((s) => (document.querySelector(s).scrollTop = 0), PAIR); await wait(300)
const p0 = await metrics(PAIR)
await pinch(PAIR, -8); await wait(500)
const p1 = await metrics(PAIR)
assert(p1.seen > p0.seen * 1.3); assert.equal(p1.lines, p0.lines)
await shot('10-pair-zoom')
await page.keyboard.press('Meta+0'); await wait(400)
await page.click('button[aria-label="联动滚动"]'); await wait(600)
await pinch('[data-col="b"].overflow-auto', -8); await wait(500)
const [colA, colB, view] = [await metrics('[data-col="a"].overflow-auto'), await metrics('[data-col="b"].overflow-auto'), await page.locator('.yi-paper').boundingBox()]
assert.equal(colA.font, p0.font)
assert(colB.cw >= view.width - 2, '独立滚动时点到的那一栏铺满整页')
assert(colB.seen > colA.seen * 1.3, '另一栏保持原样')
await page.keyboard.press('Meta+0'); await page.click('button[aria-label="联动滚动"]'); await wait(400)

// ── 设置 → 阅读 ──
await tab('预览')
await page.click('button[aria-label="显示译文"]'); await wait(400)
await page.getByText('设置', { exact: true }).first().click(); await wait(500)
await page.click('role=tab[name="阅读"]'); await wait(500)
await shot('11-settings')
for (let i = 0; i < 3; i++) await page.click('button[aria-label="增大字号"]')
await page.click('role=radio[name="宽松"]'); await page.click('role=radio[name="米黄"]'); await page.click('role=radio[name="无衬线"]')
await wait(300)
await shot('12-settings-changed')
assert.equal(await page.getByRole('button', { name: '保存' }).count(), 0, '阅读页没有保存按钮')
await page.keyboard.press('Escape'); await wait(500)
const style = await page.evaluate(() => { const p = document.querySelector('.yi-paper .reading p'); const c = getComputedStyle(p); return { size: parseFloat(c.fontSize), lh: parseFloat(c.lineHeight), font: c.fontFamily, bg: getComputedStyle(document.querySelector('.yi-paper')).backgroundColor } })
assert.equal(style.size, 19); assert(Math.abs(style.lh / style.size - 2.1) < 0.02); assert.match(style.font, /PingFang/); assert.notEqual(style.bg, 'rgba(0, 0, 0, 0)')
await shot('13-warm')
await page.reload(); await open(); await wait(800)
assert.equal(await page.evaluate(() => parseFloat(getComputedStyle(document.querySelector('.yi-paper .reading p')).fontSize)), 19, '偏好应被记住')
await page.evaluate(() => { document.documentElement.classList.add('dark') })
await wait(300)
await shot('14-dark')
await page.evaluate(() => { document.documentElement.classList.remove('dark'); localStorage.removeItem('yi.reading') })

}

if (runs('3')) {
// ── 原文页右侧（阅读版式）与编辑页、窄窗口 ──
await page.reload(); await open()
await tab('编辑')
await page.locator('section[data-row] [data-col="b"] sup[data-footnote]').first().hover(); await wait(450)
assert.match(await cardText(), /footnote body/, '编辑页右侧也能预览')
await page.mouse.move(5, 5); await wait(400)
await toc.getByRole('button', { name: 'Method', exact: true }).click()
await page.locator('[data-col="b"] h2[data-flash]').filter({ hasText: 'Method' }).waitFor()
await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(900, 700))
await tab('预览'); await shot('15-narrow-outline')
await tab('翻译'); await shot('16-narrow-pair')

// ── 原文页：放大后跨段拖选、点段编辑仍然对得上 ──
await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1280, 820))
copyFileSync(new URL('./fixtures/sample.pdf', import.meta.url), join(folder, '00_original.pdf'))
await page.reload(); await open()
await tab('原文'); await page.waitForSelector('.yi-inline [data-block]')
await toc.getByRole('button', { name: 'Method', exact: true }).click()
await page.locator('.yi-inline h2[data-flash]').filter({ hasText: 'Method' }).waitFor()
await page.getByRole('button', { name: '切换到源码模式' }).click()
await toc.getByRole('button', { name: 'References', exact: true }).click()
await page.waitForFunction(() => {
  const editor = document.querySelector('.cm-scroller')
  const heading = [...(editor?.querySelectorAll('.cm-line') ?? [])].find((line) => line.textContent === '## References')
  return heading && heading.getBoundingClientRect().bottom > editor.getBoundingClientRect().top && heading.getBoundingClientRect().top < editor.getBoundingClientRect().bottom
})
await page.getByRole('button', { name: '切换到阅读版式' }).click()
await page.waitForSelector('.yi-inline [data-block]')
await page.evaluate(() => (document.querySelector('.yi-inline').scrollTop = 0)); await wait(400)
await pinch('.yi-inline', -5); await wait(600)
assert.equal(await page.locator('button[aria-label="恢复原大小"]').count(), 1, '原文页右侧可放大')
await page.evaluate(() => (document.querySelector('.yi-inline').scrollLeft = 0))
await hoverText('.yi-inline', '[1, 2]')
assert.match(await cardText(), /Smith/)
await page.mouse.move(5, 5); await wait(400)
await page.evaluate(() => { const el = document.querySelector('.yi-inline'); el.scrollTop = 0; el.scrollLeft = 0 }); await wait(300)
const block = (n) => page.locator(`.yi-inline [data-block="${n}"]`)
await block(1).click(); await page.waitForSelector('.yi-inline .yi-row-cm')
assert.equal(await page.locator('.yi-inline .yi-row-cm .cm-content').innerText(), '## Introduction')
await page.keyboard.press('Escape'); await page.waitForSelector('.yi-inline .yi-row-cm', { state: 'detached' })
const [a, b] = [await block(1).boundingBox(), await block(2).boundingBox()]
await page.mouse.move(a.x + 30, a.y + a.height / 2); await page.mouse.down()
await page.mouse.move(b.x + 120, b.y + 30, { steps: 12 }); await page.mouse.up(); await wait(500)
const picked = await page.evaluate(() => document.querySelector('textarea[data-selection]')?.value ?? '')
assert.match(picked, /ntroduction\n\nPrior/, '放大后跨段拖选: ' + JSON.stringify(picked))
await shot('17-source-zoom-select')
await page.keyboard.press('Escape'); await page.keyboard.press('Meta+0'); await wait(400)
assert.equal(await page.locator('button[aria-label="恢复原大小"]').count(), 0)
// 放大状态下切页签：新页面从原大小开始，版面正常
await tab('预览'); await pinch(PREVIEW, -10); await wait(500); await tab('翻译')
assert.equal(await page.locator('button[aria-label="恢复原大小"]').count(), 0)
assert((await metrics(PAIR)).seen > 200)

// ── 各页分别记住位置：翻译页、原文页两侧 ──
async function remembers(selector, name) {
  const set = await page.evaluate((s) => { const el = document.querySelector(s); el.scrollTop = Math.min(600, el.scrollHeight - el.clientHeight); return el.scrollTop }, selector)
  assert(set > 50, `${name}应能滚动`)
  await wait(700)
  await tab('编辑'); await tab(name); await wait(900)
  const now = await page.evaluate((s) => document.querySelector(s).scrollTop, selector)
  assert(Math.abs(now - set) < 40, `${name}应停在原处：${set} → ${now}`)
}
await remembers(PAIR, '翻译')
await tab('原文'); await page.waitForSelector('.yi-inline [data-block]')
await remembers('.yi-inline', '原文')

}

if (runs('5')) {
// ── 放大状态下查找：计数正确，能滚到匹配处 ──
await tab('预览')
await pinch(PREVIEW, -10); await wait(500)
await page.keyboard.press('Meta+f')
await page.getByRole('textbox', { name: '在文档中查找' }).fill('Doe, B.')
await wait(700)
const inView = () => page.evaluate((s) => {
  const el = document.querySelector(s).getBoundingClientRect()
  const li = [...document.querySelectorAll(s + ' .reading p')].find((p) => p.textContent.includes('Doe, B.')).getBoundingClientRect()
  return li.bottom > el.top && li.top < el.bottom
}, PREVIEW)
assert(await inView(), '放大后查找应滚到匹配处')
await shot('18-find-zoomed')
await page.keyboard.press('Escape'); await page.keyboard.press('Meta+0'); await wait(400)

// ── 翻译页的图片放大：适应窗口 ↔ 原始大小 ──
await tab('翻译')
await page.locator('[data-col="b"] img').first().scrollIntoViewIfNeeded()
await page.locator('[data-col="b"] img').first().click(); await wait(500)
const big = page.getByRole('dialog', { name: '查看图片' }).locator('img')
assert.match(await big.getAttribute('class'), /zoom-in/)
await big.click(); await wait(200)
assert.match(await big.getAttribute('class'), /zoom-out/)
await page.keyboard.press('Escape'); await wait(400)

// ── 窄窗口：目录短横线不压正文 ──
await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(900, 700))
await tab('预览')
await page.click('button[aria-label="目录"]'); await wait(500); await page.click('button[aria-label="目录"]'); await wait(400) // 不显示，再到短横线
await page.mouse.move(5, 5); await wait(400)
const gap = await page.evaluate((s) => {
  const tick = document.querySelector('nav[aria-label="目录"] [aria-hidden]').getBoundingClientRect()
  const p = document.querySelector(s + ' .reading p').getBoundingClientRect()
  return p.left - (tick.right - 12) // 短横线右缘（去掉内边距）到正文左缘
}, PREVIEW)
assert(gap >= 4, `短横线压到正文：${gap}`)
await shot('19-narrow-rail')
await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1280, 820))

}

if (runs('6')) {
// ── 没有标题、没有译文的文档 ──
await page.click('[data-sidebar="menu-button"]:has-text("Plain")'); await page.waitForSelector('role=tab[name="编辑"]')
await tab('预览')
assert.equal(await toc.count(), 0, '没有标题就不显示短横线')
assert.equal(await page.locator('button[aria-label="显示译文"]').count(), 0, '没有译文就不显示切换按钮')
assert.equal(await page.locator('button[aria-label="目录"]').count(), 0, '没有标题就没有目录按钮')
await shot('20-no-headings')
const preview = page.locator(PREVIEW)
await preview.locator('table caption').filter({ hasText: '原始 HTML 表格' }).waitFor()
await preview.locator('table caption').filter({ hasText: '围栏 HTML 表格' }).waitFor()
await preview.locator('pre code').filter({ hasText: '普通代码示例' }).waitFor()

// 长文后半段，缩放提交时指针下的同一行应留在原处。
await page.waitForFunction(() => !document.querySelector('[data-sliding]'))
const deepParagraph = preview.locator('.reading p').filter({ hasText: 'Paragraph 500 of this section' })
await deepParagraph.scrollIntoViewIfNeeded()
const lineY = () => deepParagraph.evaluate((p) => {
  const range = document.createRange()
  range.setStart(p.firstChild, 0)
  range.setEnd(p.firstChild, 1)
  const line = range.getBoundingClientRect()
  return line.top + line.height / 2
})
// 屏外段落滚过去才排版：等它在屏内停稳再量，被挤出去了就再滚过去
for (let last = NaN, same = 0; same < 4; ) {
  const y = await lineY()
  if (y < 120 || y > 780) { await deepParagraph.scrollIntoViewIfNeeded(); same = 0 } else same = Math.abs(y - last) < 0.5 ? same + 1 : 0
  last = y; await wait(80)
}
const yBefore = await lineY()
await page.mouse.move((await deepParagraph.boundingBox()).x + 20, yBefore)
await smart()
await page.getByRole('button', { name: '恢复原大小' }).waitFor()
const yAfter = await lineY()
assert.ok(Math.abs(yAfter - yBefore) < 3, '长文智能缩放纵向跳动 ' + (yAfter - yBefore) + 'px')
await page.keyboard.press('Meta+0')

copyFileSync(new URL('./fixtures/sample.pdf', import.meta.url), join(folder, '00_original.pdf'))
await page.reload(); await open()
for (const mode of ['预览', '编辑', '原文', '翻译']) {
  await tab(mode)
  if (mode === '预览' && await page.getByRole('button', { name: '显示译文' }).getAttribute('aria-pressed') === 'true') {
    await page.getByRole('button', { name: '显示译文' }).click()
  }
  const graph = page.locator('.yi-paper img[alt="内嵌实验图"]').first()
  await graph.waitFor({ state: 'attached' })
  await graph.evaluate((img) => img.decode())
  const source = decodeURIComponent((await graph.getAttribute('src')).split(',')[1])
  assert.ok(source.includes('stroke:#2875ad') && source.includes('M5 10 L80 45 L155 25'), mode + ' 保留图形和样式')
  assert.equal(await page.locator('.yi-paper .reading').filter({ hasText: '.series{stroke:' }).count(), 0, mode + ' 没有泄漏样式文字')
  if (mode === '编辑') {
    await graph.scrollIntoViewIfNeeded()
    await graph.hover()
    const before = (await graph.boundingBox()).width
    await smart()
    await page.getByRole('button', { name: '恢复原大小' }).waitFor()
    assert.ok((await graph.boundingBox()).width > before * 1.1, '编辑页的 SVG 图可以智能放大')
    const zoomed = page.locator('.yi-paper [data-stage]').first().locator('..')
    const pan = await zoomed.evaluate((el) => {
      el.scrollLeft = 0
      el.scrollLeft = el.scrollWidth
      return el.scrollLeft
    })
    assert.ok(pan > 20, '放大 SVG 后可以平移到同一栏的更宽内容')
    await wait(450)
    await page.keyboard.press('Meta+0')
    await page.getByRole('button', { name: '恢复原大小' }).waitFor({ state: 'hidden' })
  }
}
}

assert.deepEqual(errors, [])
console.log('E2E 阅读 OK', data)
await app.close()
