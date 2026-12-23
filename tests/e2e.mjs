// 端到端：模拟 Datalab 与 OpenAI 兼容服务，驱动真实 Electron 窗口完成 PDF→Markdown→编辑。
import { launch as launchApp } from './launch.mjs'
import http from 'node:http'
import { copyFileSync, mkdtempSync, writeFileSync, readFileSync, readdirSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import assert from 'node:assert/strict'

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64')
const raw = '# Test Paper\n\nDOI: 10.1/x\n\n# Abstract\n\nHello $x^2$.\n\n![f](_p1.png)\n\n> **Figure 1.** A figure.\n\nClosing words.\n'
const json = (res, body, code = 200) => (res.writeHead(code, { 'content-type': 'application/json' }), res.end(JSON.stringify(body)))
let polls = 0, llmCalls = 0, translateCalls = 0, agentCalls = 0, agentTools = [], titleCalls = 0, visionImages = 0, filingCalls = 0
// 复核 Agent 的固定剧本：看页面并校验 → 立计划 → 记证据 → 完成任务 → 完成目标
const REVIEW = [
  [['view_page', { n: 1 }], ['check', {}]],
  [['task_plan', { title: '复核', objective: '核对稿件', acceptance_criteria: ['校验通过'], initial_steps: ['校验候选稿'] }]],
  [['task_evidence', { task_id: 'T1', type: 'review', level: 'static_read', summary: 'check 返回通过', passed: 'true', references: ['check'], criterion_ids: ['T1-AC1'], step_ids: ['T1-S1'], quality: { source: 'check', reproducible: true, verifier: 'tool', command: 'check', artifactRefs: ['check'], observedOutput: '通过' } }]],
  [['task_update', { task_id: 'T1', step_id: 'T1-S1', step_status: 'done', step_evidence_ids: ['E1'] }]],
  [['task_complete', { task_id: 'T1', summary: '复核完成', evidence_ids: ['E1'], criterion_results: [{ criterionId: 'T1-AC1', status: 'satisfied', evidenceIds: ['E1'] }] }]],
  [['update_goal', { status: 'complete' }]]
]
const sure = (value) => ({ value, confidence: 1 })
const JUDGMENTS = {
  submit_plan_semantic_assessment: { steps: [{ index: 0, specific: sure(true), actionCount: sure('one'), outputCount: sure('one'), verificationCount: sure('one'), hiddenSubtasks: sure(false) }] },
  submit_evidence_semantic_assessment: { decision: 'supported', confidence: 1, issues: [] }
}
const server = http.createServer((req, res) => {
  let body = ''
  req.on('data', (c) => (body += c))
  req.on('end', () => {
    if (req.url.endsWith('/run')) return json(res, { execution_id: 'pex_1' })
    if (req.url.endsWith('/steps/0/result')) return json(res, { markdown: raw, images: { '_p1.png': png.toString('base64') } })
    if (req.url.includes('/executions/')) return json(res, { execution_id: 'pex_1', status: ++polls < 2 ? 'running' : 'completed', steps: [] })
    if (req.url.endsWith('/chat/completions')) {
      const msgs = JSON.parse(body).messages
      // 复核 Agent（流式 + 工具）：按 REVIEW 一轮一步，走完就收尾。
      if (JSON.parse(body).tools) {
        const tools = JSON.parse(body).tools.map((t) => t.function.name)
        const judging = tools.find((n) => n.startsWith('submit_')) // Pi Tasks 另发的语义评估请求
        if (!judging) { agentCalls++; agentTools = [...new Set([...agentTools, ...tools])] }
        const called = msgs.flatMap((m) => m.tool_calls ?? []).map((c) => c.function.name)
        visionImages += msgs.flatMap((m) => (Array.isArray(m.content) ? m.content : [])).filter((p) => p.type === 'image_url' && /^data:image\/jpeg;base64,/.test(p.image_url.url)).length
        const call = (i, name, args) => ({ index: i, id: 'call_' + name, type: 'function', function: { name, arguments: JSON.stringify(args) } })
        const next = judging ? [call(0, judging, JUDGMENTS[judging])] : REVIEW.find((turn) => !called.includes(turn[0][0]))?.map(([name, args], i) => call(i, name, args))
        const delta = next ? { tool_calls: next } : { content: '复核完成' }
        res.writeHead(200, { 'content-type': 'text/event-stream' })
        const send = (choice) => res.write(`data: ${JSON.stringify({ id: 'x', object: 'chat.completion.chunk', created: 0, model: 'm', choices: [{ index: 0, ...choice }] })}\n\n`)
        send({ delta: { role: 'assistant', ...delta }, finish_reason: null })
        send({ delta: {}, finish_reason: next ? 'tool_calls' : 'stop' })
        return res.end('data: [DONE]\n\n')
      }
      if (msgs[0].content.startsWith('将用户提供')) {
        translateCalls++
        const src = JSON.parse(msgs[1].content).source_markdown
        return json(res, { id: 'x', object: 'chat.completion', created: 0, model: 'm', choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: src.replace(/\$([^$\n]+)\$/g, '\\($1\\)') + ' 〔译〕' } }] })
      }
      const reply = (content) => json(res, { id: 'x', object: 'chat.completion', created: 0, model: 'm', choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content } }] })
      if (msgs[0].content.startsWith('你从学术文档')) { titleCalls++; return reply('```json\n{"title":"Test Paper","authors":[],"year":null,"venue":"","doi":""}\n```') }
      if (msgs[0].content.startsWith('你是文献管理员')) { filingCalls++; return reply(JSON.stringify({ folder: /^(\S+)\t/m.exec(msgs[1].content)?.[1] ?? null })) }
      llmCalls++
      const chunk = JSON.parse(body).messages[1].content.split('CURRENT CHUNK (output this only):\n')[1]
      return json(res, { id: 'x', object: 'chat.completion', created: 0, model: 'm', choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: chunk } }] })
    }
    json(res, { detail: 'nope' }, 404)
  })
})
await new Promise((r) => server.listen(0, r))
const base = `http://127.0.0.1:${server.address().port}`

const data = mkdtempSync(join(tmpdir(), 'yi-e2e-'))
const lib = join(data, 'lib')
writeFileSync(join(data, '.env'), Object.entries({
  APP_VERSION: '9.9.9', DATALAB_API_KEY: 'dl-secret-abcdef', DATALAB_PIPELINE_ID: 'pl_x', LLM_BASE_URL: base + '/v1', LLM_MODEL: 'm',
  LLM_API_KEY: 'sk-test-secret-123456', TARGET_LANGUAGE: '简体中文', LIBRARY_DIR: lib
}).map(([k, v]) => `${k}="${v}"`).join('\n'))
copyFileSync(new URL('./fixtures/sample.pdf', import.meta.url), join(data, 'in.pdf'))

const app = await launchApp(data, { DATALAB_HOST: base })
const page = await app.firstWindow()
page.on('pageerror', (e) => console.error('PAGE ERROR', e))
await page.waitForSelector('text=把 PDF 拖到这里')

// 通过预加载 API 触发转换（原生文件对话框无法自动化）。
const id = await page.evaluate((p) => window.yi.convert.start(p), join(data, 'in.pdf'))
await page.waitForSelector('[data-sidebar="menu-button"]:has-text("Test Paper")', { timeout: 30000 })
await page.click('[data-sidebar="menu-button"]:has-text("Test Paper")')
const folder = join(lib, id)
// PART=1 转换、翻译、文件夹、批量、日志；PART=2 长文档编辑、配色、查找替换。run-e2e.mjs 用它并行，不设则全跑
const part = process.env.PART
if (part === '2') {
  await page.evaluate((i) => window.yi.library.rename(i, '改名后'), id)
  await page.reload()
  await page.waitForSelector('[data-sidebar="menu-button"]:has-text("改名后")')
}
if (part !== '2') {
// 右键菜单：文档行弹出文档菜单，且只弹一个（不连带空白处菜单）
await page.click('[data-sidebar="menu-button"]:has-text("Test Paper")', { button: 'right' })
await page.waitForSelector('[data-slot="context-menu-content"]')
assert.equal(await page.locator('[data-slot="context-menu-content"]').count(), 1, '右键只应弹出一个菜单')
const ctxText = await page.locator('[data-slot="context-menu-content"]').innerText()
assert.ok(ctxText.includes('重命名') && ctxText.includes('在访达中显示') && ctxText.includes('移到废纸篓'), '文档右键菜单项')
await page.keyboard.press('Escape')
await page.waitForSelector('[data-slot="context-menu-content"]', { state: 'detached' })
await page.waitForSelector('role=tab[name="编辑"]')
// ── 原文页（PDF 转来的文档）：页签在最左；左 PDF、右文本；无翻译/联动按钮；⌘E 在编辑与阅读间切换 ──
assert.equal(await page.locator('role=tab').first().textContent(), '原文')
await page.click('role=tab[name="原文"]')
await page.waitForSelector('canvas', { timeout: 15000 })
// 双指捏合缩放（触控板捏合以 ctrlKey 滚轮事件到达）：手势中即时放大，停手后按新倍率重绘
const cw = () => page.evaluate(() => document.querySelector('canvas').getBoundingClientRect().width)
const w0 = await cw()
await page.evaluate(() => {
  const box = document.querySelector('canvas').closest('.overflow-auto')
  for (let i = 0; i < 12; i++) box.dispatchEvent(new WheelEvent('wheel', { deltaY: -25, ctrlKey: true, clientX: 300, clientY: 300, bubbles: true, cancelable: true }))
})
assert((await cw()) > w0 * 1.5, '捏合手势中页面应立即放大')
await page.waitForTimeout(600)
const zoomed = await page.locator('button[aria-label="适合宽度"]').first().innerText()
assert(parseInt(zoomed) > 150, '停手后倍率应提交：' + zoomed)
assert((await cw()) > w0 * 1.5, '提交后页面保持放大')
await page.click('button[aria-label="适合宽度"] >> nth=0'); await page.waitForTimeout(300)
assert(Math.abs((await cw()) - w0) < 4, '点百分比应回到适合宽度')
await page.waitForSelector('.yi-inline [data-block]')
assert.equal(await page.locator('button[aria-label="联动滚动"]').count(), 0)
assert.equal(await page.locator('button[aria-label="翻译全文"]').count(), 0)
await page.waitForTimeout(1500)
await page.screenshot({ path: join(data, 'source.png') })
// 阅读版式：与预览同一套渲染（公式、图片都渲染出来）；点一段才显示源码，Esc 返回；⌘E 切到纯源码
await page.waitForSelector('.yi-inline .katex')
assert(!(await page.locator('.yi-inline').innerText()).includes('$x^2$'), '公式应被渲染')
await page.waitForFunction(() => { const i = document.querySelector('.yi-inline img'); return i && i.complete && i.naturalWidth > 0 })
await page.locator('.yi-inline [data-block]').filter({ hasText: 'Hello' }).click()
await page.waitForSelector('.yi-inline .yi-row-cm .cm-content')
assert((await page.locator('.yi-inline .yi-row-cm .cm-content').innerText()).includes('$x^2$'), '编辑中的段落显示源码')
await page.keyboard.press('Escape')
await page.waitForSelector('.yi-inline .yi-row-cm', { state: 'detached' })
await page.keyboard.press('Meta+e')
await page.waitForSelector('button[aria-label="切换到阅读版式"]')
assert.equal(await page.locator('.yi-inline').count(), 0)
assert((await page.locator('.cm-content').innerText()).includes('$x^2$'), '源码模式应显示 $x^2$')
await page.screenshot({ path: join(data, 'source-raw.png') })
await page.keyboard.press('Meta+e')
await page.waitForSelector('.yi-inline')
await page.click('role=tab[name="编辑"]')
await page.waitForSelector('.yi-row-src')
const files = readdirSync(folder)
console.log('files:', files.join(', '))
for (const f of ['00_original.pdf', '01_datalab_raw.md', '01_images.json', 'in_source.md', 'in_cleaned.md', 'document.json', 'assets']) assert(files.includes(f), 'missing ' + f)
assert(!files.some((f) => f.endsWith('.partial.md')))
assert(existsSync(join(folder, 'assets/_p1.png')))
assert.match(readFileSync(join(folder, 'in_source.md'), 'utf8'), /\(assets\/_p1\.png\)/)
const cleaned = readFileSync(join(folder, 'in_cleaned.md'), 'utf8')
assert.match(cleaned, /^# Test Paper/)
assert.match(cleaned, /> DOI: 10\.1\/x/) // 前置元信息引用化（finalize_layout）
assert(llmCalls >= 1)
// Agent：视觉复核真的用隐藏窗口把页面渲染成图片发给了模型，命名走了模型，过程报告不含正文
assert(agentCalls >= 4 && visionImages >= 1, `复核 Agent 应看过页面图片：calls=${agentCalls} images=${visionImages}`)
assert.deepEqual(agentTools.filter((n) => !n.startsWith('task_')).sort(), ['read', 'edit', 'find_page', 'view_page', 'uncertain', 'check', 'arrange', 'dispatch', 'get_goal', 'hand_over', 'set_image_width', 'unarrange', 'update_goal', 'view_render', 'yi_blocked', 'zoom_page'].sort(), 'Agent 只应有这几个工具（没有 bash；uncertain 只是记下疑问，goal / task 只管进度；排版的三个只写版面标记）')
assert(titleCalls >= 1, '应调用模型命名')
assert(files.includes('review.json'))
const review = JSON.parse(readFileSync(join(folder, 'review.json'), 'utf8'))
assert(review.review.length === 2 && review.review.every((a) => a.accepted && a.toolCalls.view_page === 1 && a.toolCalls.check === 1) && review.final.ok === true && review.cleaner.fallback === 0, JSON.stringify(review))
assert(!existsSync(join(folder, '.agent')), '复核工作目录应清掉')
assert(!JSON.stringify(review).includes('Hello'), 'review.json 不应含文档正文')
assert.equal(app.windows().length, 1, '复核用的隐藏窗口应在完成后关闭')

// 预览：公式渲染 + 本地图片经 yi-asset 协议加载。
await page.waitForSelector('.katex')
const loaded = await page.evaluate(() => { const i = document.querySelector('.reading img'); return i && i.complete && i.naturalWidth > 0 })
assert(loaded, '本地图片未加载')

// 编辑并自动保存。
await page.locator('.yi-row-src').last().click()
await page.waitForSelector('.yi-row-cm .cm-content')
await page.keyboard.press('Meta+ArrowDown')
await page.keyboard.type('\n\nEDITED-LINE <sup>SUPTEST</sup><script>window.__xss=1</script>')
await page.waitForSelector('text=已保存', { timeout: 5000 })
await page.waitForTimeout(1200)
assert.match(readFileSync(join(folder, 'in_cleaned.md'), 'utf8'), /EDITED-LINE/)

// 预览支持行内 HTML，且脚本被过滤
await page.waitForSelector('.reading sup:has-text("SUPTEST")')
assert.equal(await page.evaluate(() => window.__xss), undefined)
// 编辑页（逐段）：左源码右预览，点哪段就地编辑；同段左右同一行
const rowsInfo = await page.evaluate(() => [...document.querySelectorAll('section[data-row]')].map((sec) => { const l = sec.querySelector('[data-src]').getBoundingClientRect(), r = sec.lastElementChild.getBoundingClientRect(); return { dl: Math.abs(l.top - sec.getBoundingClientRect().top), same: l.height > 0 && r.height > 0 } }))
assert(rowsInfo.length >= 3 && rowsInfo.every((r) => r.same), '逐段行应有左右两栏')
assert.equal(await page.locator('.yi-row-cm .cm-content').count(), 1, '同一时刻只有一段处于编辑状态')
const abg = await page.evaluate(() => getComputedStyle(document.querySelector('.yi-row-cm .cm-editor')).backgroundColor)
assert.equal(abg, 'rgba(0, 0, 0, 0)', '编辑中的段落底色应透明')
await page.locator('.yi-row-src').first().click(); await page.waitForTimeout(300)
assert.equal(await page.locator('.yi-row-cm .cm-content').count(), 1)
assert.match(await page.locator('.yi-row-cm .cm-content').innerText(), /Test Paper/, '点击第一段应进入第一段的编辑')
// ── ⌘Z：段内输入、跨段删除都能撤回与重做 ──
const rowTexts = () => page.evaluate(() => [...document.querySelectorAll('[data-src]')].map((el) => el.querySelector('.cm-content')?.innerText ?? el.querySelector('pre').textContent).join('\n\n').trim())
const original = await rowTexts()
await page.locator('.yi-row-cm .cm-content').click()
await page.keyboard.press('End'); await page.keyboard.type(' UNDOME')
assert.match(await rowTexts(), /UNDOME/)
await page.keyboard.press('Meta+z'); await page.waitForTimeout(200)
assert.equal(await rowTexts(), original, '⌘Z 应撤销输入')
await page.keyboard.press('Meta+Shift+z'); await page.waitForTimeout(200)
assert.match(await rowTexts(), /UNDOME/, '⇧⌘Z 应重做')
await page.keyboard.press('Meta+z'); await page.waitForTimeout(200)
await page.keyboard.press('Meta+a'); await page.keyboard.press('Meta+a'); await page.waitForTimeout(200) // 编辑中：先本段，再全文
await page.keyboard.press('Backspace'); await page.waitForTimeout(200)
assert.equal(await page.locator('section[data-row]').count(), 1, '清空后留一个空段接着写')
await page.keyboard.press('Meta+z'); await page.waitForTimeout(300)
assert.equal(await rowTexts(), original, '全选删除后 ⌘Z 应恢复')
// 没翻译过：没有「翻译」页签
assert.equal(await page.locator('role=tab[name="翻译"]').count(), 0)
// 重命名 → 标题持久化；越权路径被拒绝。
await page.evaluate((i) => window.yi.library.rename(i, '改名后'), id)
const docs = (await page.evaluate(() => window.yi.library.list())).docs
assert.equal(docs[0].title, '改名后')
await assert.rejects(page.evaluate((i) => window.yi.library.read(i, '../../settings.json'), id))
// ── 翻译 + 对照 ──
await page.click('button[aria-label="翻译全文"]')
await page.click('button:has-text("开始翻译")')
await page.waitForSelector('role=tab[name="翻译"][selected]')
await page.waitForSelector('text=/\\d+\\/\\d+ ·/', { timeout: 20000 })
await page.waitForFunction(() => document.body.innerText.includes('〔译〕'))
await page.waitForSelector('button[aria-label="已全部翻译"]', { timeout: 30000 })
await page.waitForTimeout(500)
const translated = readFileSync(join(folder, 'in_translated.md'), 'utf8')
assert.match(translated, /^# Test Paper 〔译〕/m)
assert.match(translated, /\$x\^2\$/, '模型改成 \\( \\) 的公式应换回 $')
assert.doesNotMatch(translated, /\\\(/)
assert.match(translated, /!\[f\]\(assets\/_p1\.png\)/) // 图片段原样保留
const rec = JSON.parse(readFileSync(join(folder, 'in.yi.json'), 'utf8'))
assert(rec.entries.filter(Boolean).length >= 3)
const callsBefore = translateCalls
console.log('translate calls:', translateCalls)
await page.screenshot({ path: join(data, 'pair.png') })
// 重新进入：已译段落不再重复请求
await page.click('role=tab[name="预览"]'); await page.click('role=tab[name="翻译"]')
assert.equal(await page.locator('button[aria-label="已全部翻译"]').isDisabled(), true)
assert.equal(translateCalls, callsBefore)
// 预览页可在原文与译文之间切换
await page.click('role=tab[name="预览"]')
const toggle = page.locator('button[aria-label="显示译文"]')
assert(!(await page.locator('body').innerText()).includes('〔译〕'), '预览默认显示原文')
await toggle.click()
await page.waitForFunction(() => document.body.innerText.includes('〔译〕'))
await page.screenshot({ path: join(data, 'preview-translated.png') })
console.log('preview screenshot:', join(data, 'preview-translated.png'))
await toggle.click()
await page.waitForFunction(() => !document.body.innerText.includes('〔译〕'))
await page.click('role=tab[name="翻译"]')
// ── 双栏：拖选不串栏、中缝可拖动并记忆、无聚焦框与滚动条 ──
const dragAcross = async () => {
  const cells = await page.evaluate(() => [...document.querySelectorAll('section.grid')].slice(0, 3).map((x) => { const b = x.children[1].querySelector('p,h1,h2,h3,li')?.getBoundingClientRect() ?? x.children[1].getBoundingClientRect(); return { x: b.x, y: b.y, w: b.width, h: b.height } }))
  await page.mouse.move(cells[0].x + 5, cells[0].y + 8); await page.mouse.down()
  await page.mouse.move(cells[2].x + 60, cells[2].y + 8, { steps: 10 }); await page.mouse.up()
  return page.evaluate(() => getSelection().toString())
}
const picked = await dragAcross()
assert(picked.length > 10 && !picked.includes('〔译〕'), '拖选原文栏不应带上译文栏: ' + JSON.stringify(picked.slice(0, 200)))
const colWidth = () => page.evaluate(() => Math.round(document.querySelector('section.grid').children[1].getBoundingClientRect().width))
const col0 = await colWidth()
const bar = await page.locator('[role="separator"][aria-label^="拖动调整两栏"]').boundingBox()
await page.mouse.move(bar.x + bar.width / 2, bar.y + 200); await page.mouse.down(); await page.mouse.move(bar.x + 120, bar.y + 200, { steps: 8 }); await page.mouse.up()
assert((await colWidth()) > col0 + 80, '拖动中缝应改变栏宽')
const col1 = await colWidth()
await page.click('role=tab[name="预览"]'); await page.click('role=tab[name="翻译"]'); await page.waitForTimeout(500)
assert(Math.abs((await colWidth()) - col1) <= 2, '栏宽应被记住')
await page.locator('[role="separator"][aria-label^="拖动调整两栏"]').dblclick()
await page.keyboard.press('Tab'); await page.keyboard.press('Tab')
const focus = await page.evaluate(() => { const c = getComputedStyle(document.activeElement); return { outline: c.outlineStyle, shadow: c.boxShadow, tag: document.activeElement.tagName } })
assert(focus.outline === 'none' && !/ [1-9]px\)?$| 0px 0px 0px [1-9]/.test(focus.shadow), '不应出现聚焦框: ' + JSON.stringify(focus))
assert.deepEqual(await page.evaluate(() => [...document.querySelectorAll('*')].filter((e) => getComputedStyle(e).scrollbarWidth !== 'none').map((e) => e.tagName + '.' + e.className).slice(0, 5)), [], '所有元素都不应显示原生滚动条')
// ── 翻译后再改正文：对照必须跟着当前内容走 ──
assert.deepEqual((await page.locator('[role=tab]').allInnerTexts()).map((t) => t.trim()), ['原文', '编辑', '翻译', '预览'], '页签顺序')
const pairSources = () => page.evaluate(() => [...document.querySelectorAll('section.grid')].map((x) => x.children[1].innerText.trim()))
const before = await pairSources()
await page.click('role=tab[name="编辑"]'); await page.waitForTimeout(300)
const n = await page.locator('section[data-row]').count()
await page.locator('.yi-row-src').last().click(); await page.waitForTimeout(200)
await page.keyboard.press('Meta+ArrowDown'); await page.keyboard.press('End'); await page.keyboard.press('Enter'); await page.keyboard.press('Enter'); await page.keyboard.type('Freshly added paragraph.')
await page.click('role=tab[name="翻译"]'); await page.waitForTimeout(600)
let now = await pairSources()
assert.equal(now.length, before.length + 1, '新增段落应出现在对照里')
assert.match(now.at(-1), /Freshly added/)
await page.click('role=tab[name="编辑"]'); await page.waitForTimeout(300)
await page.keyboard.press('Meta+z'); await page.waitForTimeout(300)
await page.click('role=tab[name="翻译"]'); await page.waitForTimeout(600)
assert.deepEqual(await pairSources(), before, '撤销后（跨页签）对照应复原')
// ── 侧边栏：宽度限定在 240–420；可用按钮、⌘B 或拖到底收起 ──
const width = async () => Math.round((await page.locator('[data-slot="sidebar"]').boundingBox()).width)
const mainLeft = () => page.evaluate(() => Math.round(document.querySelector('header').getBoundingClientRect().left))
assert((await width()) >= 240 && (await width()) <= 420, '默认宽度越界')
const grip = async () => { const b = await page.locator('[data-slot="resizable-handle"]').first().boundingBox(); return [b.x + b.width / 2, b.y + b.height / 2] }
const dragGrip = async (dx) => {
  const [x, y] = await grip()
  await page.mouse.move(x, y); await page.mouse.down(); await page.mouse.move(x + dx, y, { steps: 8 }); await page.mouse.up()
  await page.waitForTimeout(150)
}
for (const [dx, expected] of [[600, 420], [-250, 240], [60, null]]) {
  await dragGrip(dx)
  const w = await width()
  if (expected) assert(Math.abs(w - expected) <= 2, `拖到极限应夹在 ${expected}px，实际 ${w}`)
  else assert(w > 240 && w < 420, '中间值应保持')
}
const savedSidebar = () => page.evaluate(() => Number(localStorage.getItem('yi.sidebar.width')))
const kept = await savedSidebar()
assert(kept > 240 && kept < 420, '宽度应被记住')
const shown = async (open, how) => {
  await page.waitForTimeout(700)
  const left = await mainLeft()
  assert(open ? Math.abs(left - kept) <= 3 : left <= 1, `${how}后正文左边应在 ${open ? kept : 0}，实际 ${left}`)
  assert.equal(await page.locator('[data-sidebar="input"]').isVisible(), open, `${how}后侧边栏的可见状态不对`)
  assert.equal(await page.evaluate(() => localStorage.getItem('yi.sidebar.open')), String(open))
  assert.equal(await savedSidebar(), kept, '收起不该改掉记住的宽度')
}
const spot = await page.locator('role=button[name=/收起侧边栏/]').boundingBox()
assert(Math.abs(spot.x + spot.width + 8 - kept) <= 3, '收起按钮应在侧边栏右上角')
await page.click('role=button[name=/收起侧边栏/]'); await shown(false, '点按钮收起')
await page.click('role=button[name=/展开侧边栏/]'); await shown(true, '点按钮展开')
await page.keyboard.press('Meta+b'); await shown(false, '⌘B 收起')
await page.keyboard.press('Meta+b'); await shown(true, '⌘B 展开')
await dragGrip(-kept); await shown(false, '拖到底收起')
await page.keyboard.press('Meta+b'); await shown(true, '拖拽收起后展开')
// ── 文件夹（嵌套）──
const call = (fn, ...args) => page.evaluate(([f, a]) => window.yi.library[f](...a), [fn, args])
const list = () => page.evaluate(() => window.yi.library.list())
await assert.rejects(call('createFolder', '  '))
const A = await call('createFolder', '论文')
const B = await call('createFolder', '机器学习', A)
const C = await call('createFolder', '综述', B)
await assert.rejects(call('createFolder', '机器学习', A), /同名/)
await call('createFolder', '机器学习') // 不同层级允许同名
await assert.rejects(call('moveFolder', A, C), /子文件夹/) // 不能移入自己的子孙
await assert.rejects(call('moveFolder', A, A))
await call('moveDoc', id, C)
let st = await list()
assert.equal(st.docs[0].folder, C)
assert.equal(st.docs[0].title, '改名后')
assert.equal(st.folders.find((f) => f.id === C).parent, B)
// 界面：嵌套树 + 搜索展开 + 拖拽
await page.reload()
await page.waitForSelector('[data-sidebar="menu-button"]:has-text("综述")')
await page.fill('[data-sidebar="input"]', '改名')
await page.waitForSelector('[data-sidebar="menu-button"]:has-text("改名后")')
await page.fill('[data-sidebar="input"]', '')
await page.screenshot({ path: join(data, 'folder.png') })
const doc = page.locator('[data-sidebar="menu-button"]:has-text("改名后")')
const target = page.locator('[data-sidebar="menu-button"]:has-text("论文")').first()
const d = await doc.boundingBox(), t = await target.boundingBox()
await page.mouse.move(d.x + 20, d.y + 10); await page.mouse.down()
await page.mouse.move(d.x + 20, d.y - 30, { steps: 5 }); await page.mouse.move(t.x + 40, t.y + t.height / 2, { steps: 10 })
await page.mouse.up()
await page.waitForFunction(async (a) => (await window.yi.library.list()).docs[0].folder === a, A)
// 删除中间层：子文件夹与文档上移一级，不丢文档
await call('moveDoc', id, B)
await call('removeFolder', B)
st = await list()
assert.equal(st.folders.find((f) => f.id === C).parent, A)
assert.equal(st.docs[0].folder, A)
assert(existsSync(join(folder, 'in_cleaned.md')))
await call('removeFolder', A)
st = await list()
assert.equal(st.folders.find((f) => f.id === C).parent, undefined)
assert.equal(st.docs[0].folder, undefined)
await page.click('[data-sidebar="menu-button"]:has-text("改名后")')
await page.screenshot({ path: join(data, 'shot.png') })
await page.click('role=tab[name="翻译"]')
await page.waitForSelector('button[aria-label="已全部翻译"]')
await page.screenshot({ path: join(data, 'light.png') })
// 联动滚动开关：关闭后变为两栏独立滚动
const sw = page.locator('button[aria-label="联动滚动"]')
assert.equal(await sw.getAttribute('aria-pressed'), 'true')
await sw.click()
assert.equal(await sw.getAttribute('aria-pressed'), 'false')
assert.equal(await page.locator('.grid.min-h-0.flex-1 .overflow-auto').count(), 2)
await page.waitForTimeout(400)
await page.screenshot({ path: join(data, 'independent.png') })
await sw.click()
assert.equal(await page.locator('.grid.min-h-0.flex-1 .overflow-auto').count(), 0)
await page.emulateMedia({ colorScheme: 'dark' })
await page.waitForTimeout(800)
console.log('system dark matches:', await page.evaluate(() => matchMedia('(prefers-color-scheme: dark)').matches), 'html class:', await page.evaluate(() => document.documentElement.className))
await page.screenshot({ path: join(data, 'dark.png') })
await page.click('role=tab[name="编辑"]'); await page.waitForTimeout(500)
await page.screenshot({ path: join(data, 'edit-dark.png') })
await page.emulateMedia({ colorScheme: 'light' }); await page.waitForTimeout(500)
await page.screenshot({ path: join(data, 'edit-light.png') })
// ── 设置：三个分区、主题即时切换、关于页显示 .env 的版本号 ──
await page.emulateMedia({ colorScheme: 'light' })
await page.click('text=设置')
await page.waitForSelector('role=dialog')
await page.waitForTimeout(500)
await page.screenshot({ path: join(data, 'settings-general.png') })
await page.click('role=radio[name="深色"]')
await page.waitForFunction(() => document.documentElement.classList.contains('dark'))
await page.waitForTimeout(700)
await page.screenshot({ path: join(data, 'settings-dark.png') })
await page.click('role=tab[name="服务"]'); await page.waitForSelector('text=PDF 提取')
await page.screenshot({ path: join(data, 'settings-services.png') })
// 旧配置只写了 LLM_*：搬到 Agent 模型，清洗与翻译留空沿用
assert.equal(await page.locator('#agentKey').inputValue(), 'sk-test-secret-123456')
assert.equal(await page.locator('#apiKey').inputValue(), '')
await page.locator('#apiKey').scrollIntoViewIfNeeded(); await page.waitForTimeout(200)
await page.screenshot({ path: join(data, 'settings-models.png') })
await page.click('role=tab[name="关于"]'); await page.waitForSelector('text=版本 9.9.9')
await page.waitForTimeout(500)
assert.equal(await page.locator('role=tab[name="关于"]').getAttribute('data-state'), 'active')
assert.equal(await page.locator('role=tab[name="服务"]').getAttribute('data-state'), 'inactive')
await page.screenshot({ path: join(data, 'settings-about.png') })
await page.click('role=tab[name="通用"]'); await page.click('role=radio[name="跟随系统"]')
await page.keyboard.press('Escape')
// ── 预览与原文页的版式对照（人工看图用；同时断言引用等块级元素两边都有样式）──
await page.evaluate(([i, t]) => window.yi.library.write(i, 'in_cleaned.md', t), [id, readFileSync(new URL('./fixtures/elements.md', import.meta.url), 'utf8')])
await page.reload()
await page.click('[data-sidebar="menu-button"]:has-text("改名后")')
await page.click('role=tab[name="预览"]'); await page.waitForTimeout(800)
await page.screenshot({ path: join(data, 'cmp-preview.png') })
await page.evaluate(() => { const b = document.querySelector('.reading').parentElement.parentElement; b.scrollTo(0, b.scrollHeight) }); await page.waitForTimeout(400)
await page.screenshot({ path: join(data, 'cmp-preview-bottom.png') })
await page.click('role=tab[name="原文"]'); await page.waitForSelector('.yi-inline [data-block]')
await page.waitForTimeout(800)
await page.screenshot({ path: join(data, 'cmp-inline.png') })
}
if (part !== '1') {
// ── 逐段编辑（长文档）：行对齐、就地编辑、键盘跨段、独立滚动、窄屏 ──
{
  const long = Array.from({ length: 60 }, (_, i) => `## 第 ${i + 1} 节\n\n这是第 ${i + 1} 节的正文，用来撑出滚动高度。这是第 ${i + 1} 节的正文，用来撑出滚动高度。这是第 ${i + 1} 节的正文。\n\n- 要点 ${i + 1}\n- 要点 ${i + 1}b\n`).join('\n')
  await page.evaluate(([i, t]) => window.yi.library.write(i, 'in_cleaned.md', t), [id, long])
  await page.reload()
  await page.click('[data-sidebar="menu-button"]:has-text("改名后")')
  await page.click('role=tab[name="编辑"]'); await page.waitForSelector('.yi-row-src'); await page.waitForTimeout(800)
  assert.equal(await page.locator('section[data-row]').count(), 180, '60 节 × 3 段')
  // 同段左右顶部对齐
  const aligned = await page.evaluate(() => [...document.querySelectorAll('section[data-row]')].slice(0, 12).every((sec) => Math.abs(sec.querySelector('[data-src]').getBoundingClientRect().top - sec.getBoundingClientRect().top) < 40))
  assert(aligned, '同一段左右应从同一行开始')
  // 点第 2 段（正文）→ 就地编辑，输入后自动保存
  await page.locator('.yi-row-src').nth(1).click(); await page.waitForSelector('.yi-row-cm .cm-content')
  await page.keyboard.press('Meta+ArrowDown'); await page.keyboard.type('【改】')
  await page.waitForSelector('text=已保存', { timeout: 5000 }); await page.waitForTimeout(1200)
  const saved = readFileSync(join(folder, 'in_cleaned.md'), 'utf8')
  assert(saved.includes('这是第 1 节的正文。【改】'), '段内编辑应写回文件')
  assert(saved.includes('## 第 60 节') && saved.split('\n').filter((l) => l.startsWith('## ')).length === 60, '其他段落不受影响')
  // 右侧同步显示改动
  assert((await page.locator('section[data-row="1"]').innerText()).includes('【改】'), '右侧预览随输入更新')
  // 键盘：光标在本段最后一行按 ↓，进入下一段
  await page.keyboard.press('ArrowDown'); await page.waitForTimeout(300)
  console.log('AFTER DOWN', JSON.stringify(await page.locator('.yi-row-cm .cm-content').allInnerTexts()), await page.evaluate(() => document.activeElement?.className))
  assert.equal(await page.locator('.yi-row-cm').count(), 1)
  assert.match(await page.locator('.yi-row-cm .cm-content').innerText(), /要点 1/, '↓ 应进入下一段')
  await page.keyboard.press('ArrowUp'); await page.waitForTimeout(300)
  assert.match(await page.locator('.yi-row-cm .cm-content').innerText(), /【改】/, '↑ 应回到上一段')
  // 段内空行 → 离开后拆成两段
  await page.keyboard.press('Meta+ArrowDown'); await page.keyboard.type('\n\n新的一段')
  await page.locator('.yi-row-src').nth(5).click(); await page.waitForTimeout(400)
  assert.equal(await page.locator('section[data-row]').count(), 181, '段内空行应拆成新的一段')
  await page.waitForSelector('text=已保存', { timeout: 5000 })
  // 跨段多选：从第 2 段拖到第 4 段，选中内容含中间段落；退格后三段并成一段；⌘A 选中全部源码
  {
    const pre = (n) => page.locator('.yi-row-src').nth(n)
    const b1 = await pre(1).boundingBox(), b3 = await pre(3).boundingBox()
    await page.mouse.move(b1.x + 2, b1.y + 4); await page.mouse.down()
    await page.mouse.move(b3.x + 40, b3.y + 6, { steps: 12 }); await page.mouse.up()
    const picked = await page.inputValue('textarea[data-selection]')
    console.log('CROSS selection:', JSON.stringify(picked.slice(0, 80)))
    assert(picked.includes('新的一段') && picked.includes('这是第 1 节'), '应能跨段拖选')
    assert.equal(await page.locator('.yi-row-cm').count(), 0, '拖选期间不应进入单段编辑')
    const before = await page.locator('section[data-row]').count()
    await page.keyboard.press('Backspace'); await page.waitForTimeout(500)
    assert.equal(await page.locator('section[data-row]').count(), before - 2, '删除跨段选区后应合并成一段')
    await page.waitForSelector('text=已保存', { timeout: 5000 }); await page.waitForTimeout(1200)
    assert(!readFileSync(join(folder, 'in_cleaned.md'), 'utf8').includes('新的一段'), '跨段删除应写回文件')
    assert.equal(await page.locator('.yi-row-cm').count(), 1, '删除后光标应落在合并后的段落')
    await page.keyboard.press('Meta+a'); await page.keyboard.press('Meta+a'); await page.waitForTimeout(400)
    const all = await page.inputValue('textarea[data-selection]')
    assert(all.includes('第 1 节') && all.includes('第 60 节'), '⌘A 应选中全部段落')
    await page.keyboard.press('Escape')
  }
  // 独立滚动：左右各自滚动，互不影响；点击某段右侧跳到对应位置
  await page.click('button[aria-label="联动滚动"]'); await page.waitForTimeout(300)
  assert.equal(await page.locator('section[data-row]').count(), 0, '独立模式不再按行分节')
  const [left, right] = await page.evaluate(() => { const g = document.querySelector('.grid.h-full'); return [g.children[0], g.children[1]].map((c) => c.scrollTop) })
  await page.evaluate(() => { document.querySelector('.grid.h-full').children[0].scrollTop = 600 }); await page.waitForTimeout(400)
  const right2 = await page.evaluate(() => document.querySelector('.grid.h-full').children[1].scrollTop)
  assert.equal(right2, right, '独立滚动：左侧滚动不带动右侧')
  await page.screenshot({ path: join(data, 'rows-independent.png') })
  await page.click('button[aria-label="联动滚动"]'); await page.waitForTimeout(300)
  // 再窄也是左右双栏
  await page.setViewportSize({ width: 900, height: 900 }); await page.waitForTimeout(500)
  await page.screenshot({ path: join(data, 'rows-narrow.png') })
  const cols = await page.evaluate(() => ['a', 'b'].map((c) => { const r = document.querySelector(`section[data-row] [data-col="${c}"]`).getBoundingClientRect(); return { x: r.x, right: r.right, top: r.top, w: r.width } }))
  assert(cols[1].x >= cols[0].right - 1 && Math.abs(cols[0].top - cols[1].top) < 2 && cols[0].w > 60, `窄窗口仍应左右双栏：${JSON.stringify(cols)}`)
  await page.setViewportSize({ width: 1280, height: 820 }); await page.waitForTimeout(400)
  await page.screenshot({ path: join(data, 'rows.png') })
}
// ── 配色体检：两种主题 × 三种模式，文字/光标/背景对比度 ──
{
  const rgb = (page_) => page_.evaluate(() => {
    const c = document.createElement('canvas').getContext('2d', { willReadFrequently: true })
    const toRgb = (col) => { c.clearRect(0, 0, 1, 1); c.fillStyle = '#000'; c.fillStyle = col; c.fillRect(0, 0, 1, 1); const d = c.getImageData(0, 0, 1, 1).data; return [d[0], d[1], d[2]] }
    const lum = ([r, g, b]) => { const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4 }; return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b) }
    const cr = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((m, n) => n - m); return ((x + 0.05) / (y + 0.05)).toFixed(1) }
    const bgOf = (el) => { for (let e = el; e; e = e.parentElement) { const bg = getComputedStyle(e).backgroundColor; const v = toRgb(bg); if (!/transparent|rgba\(0, 0, 0, 0\)/.test(bg)) return v } return toRgb(getComputedStyle(document.body).backgroundColor) }
    const out = {}
    const probe = (name, sel) => { const el = document.querySelector(sel); if (!el) return; const col = toRgb(getComputedStyle(el).color); out[name] = `text=${col} bg=${bgOf(el)} contrast=${cr(col, bgOf(el))}` }
    probe('reading p', '.reading p'); probe('reading li', '.reading li'); probe('src line', '.cm-content .cm-line')
    const cur = document.querySelector('.cm-cursor'); if (cur) { const col = toRgb(getComputedStyle(cur).borderLeftColor); const host = cur.closest('.cm-editor'); out.cursor = `col=${col} contrast=${cr(col, bgOf(host))} w=${getComputedStyle(cur).borderLeftWidth}` }
    return out
  })
  for (const scheme of ['light', 'dark']) {
    await page.emulateMedia({ colorScheme: scheme }); await page.waitForTimeout(500)
    for (const tab of ['预览', '编辑', '原文']) {
      await page.click(`role=tab[name="${tab}"]`); await page.waitForTimeout(700)
      if (tab === '编辑') { await page.locator('.yi-row-src').nth(1).click(); await page.waitForSelector('.yi-row-cm .cm-content') }
      else if (tab === '原文') { await page.locator('.yi-inline [data-block]').nth(1).click(); await page.waitForSelector('.yi-inline .yi-row-cm') }
      await page.waitForTimeout(300)
      console.log('COLOR', scheme, tab, JSON.stringify(await rgb(page)))
      await page.screenshot({ path: join(data, `chk-${scheme}-${tab}.png`) })
    }
  }
  await page.emulateMedia({ colorScheme: 'light' })
}
// ── 查找与替换 ──
{
  const original = '# Find\n\nalpha beta [link](http://x/alpha)\n\nAlpha **alpha** 2024-03\n\nlast paragraph\n'
  await page.evaluate(([i, t]) => window.yi.library.write(i, 'in_cleaned.md', t), [id, original])
  await page.reload()
  await page.click('[data-sidebar="menu-button"]:has-text("改名后")')
  await page.click('role=tab[name="编辑"]'); await page.waitForSelector('.yi-row-src')
  const file = () => readFileSync(join(folder, 'in_cleaned.md'), 'utf8')
  const settle = () => page.waitForTimeout(1300)
  const status = () => page.locator('[role="search"] [role="status"]').innerText()
  const marked = () => page.evaluate(() => [...(CSS.highlights.get('yi-find-now') ?? [])].map((r) => r.toString()))
  const findBox = page.locator('input[aria-label="在文档中查找"]')
  const replaceBox = page.locator('input[aria-label="替换为"]')

  await page.keyboard.press('Meta+f'); await findBox.fill('alpha'); await page.waitForTimeout(300)
  assert.equal(await status(), '1/4', '编辑页按源码计数，不把左右两栏各算一遍')
  assert.deepEqual(await marked(), ['alpha'])
  await page.keyboard.press('Meta+g'); await page.waitForTimeout(200)
  assert.equal(await status(), '2/4')
  await page.click('button[aria-label="区分大小写"]'); await page.waitForTimeout(200)
  assert((await status()).endsWith('/3'))
  await page.click('button[aria-label="区分大小写"]')
  await findBox.fill('alph'); await page.click('button[aria-label="全字匹配"]'); await page.waitForTimeout(200)
  assert.equal(await status(), '无结果')
  await page.click('button[aria-label="全字匹配"]')
  await findBox.fill('alpha'); await page.waitForTimeout(200)

  // 单个替换 → 跳到下一处；输入框里 ⌘Z 撤销
  await page.keyboard.press('Alt+Meta+f'); await replaceBox.fill('gamma'); await replaceBox.press('Enter'); await settle()
  assert.equal(file(), original.replace('alpha', 'gamma'), '只替换当前一处')
  assert.equal(await status(), '1/3')
  await replaceBox.press('Meta+z'); await settle()
  assert.equal(file(), original, '⌘Z 应撤销替换')
  // 全部替换 → 通知里撤销
  await replaceBox.press('Meta+Enter'); await settle()
  assert.equal(file(), original.replace(/alpha/gi, 'gamma'))
  assert.equal(await status(), '无结果')
  await page.click('button:has-text("撤销")'); await settle()
  assert.equal(file(), original, '撤销应恢复原文')
  // 正则与分组
  await page.click('button[aria-label="正则表达式"]')
  await findBox.fill('(\\d{4})-(\\d\\d)'); await replaceBox.fill('$2/$1'); await page.click('button[aria-label="全部替换"]'); await settle()
  assert(file().includes('03/2024'))
  // 焦点离开输入框后，整篇的 ⌘Z 同样能撤销
  await page.click('button[aria-label="关闭查找"]'); await page.keyboard.press('Meta+z'); await settle()
  assert.equal(file(), original)
  assert.equal(await page.evaluate(() => CSS.highlights.has('yi-find')), false, '关闭后清掉高亮')

  // 预览页展开替换 → 切到编辑
  await page.click('role=tab[name="预览"]'); await page.keyboard.press('Meta+f'); await page.click('button[aria-label="正则表达式"]')
  await findBox.fill('alpha'); await page.click('button[aria-label="展开替换"]')
  await page.waitForSelector('role=tab[name="编辑"][selected]')
  await page.keyboard.press('Escape')

  // 阅读版式：展开替换后，当前一处所在段显示源码（链接地址里的匹配也看得见）
  await page.click('role=tab[name="原文"]'); await page.waitForSelector('.yi-inline [data-block]')
  await page.keyboard.press('Alt+Meta+f'); await findBox.fill('x/alpha'); await page.waitForTimeout(600)
  assert.equal(await status(), '1/1')
  assert.deepEqual(await marked(), ['x/alpha'])
  await replaceBox.fill('y/z'); await replaceBox.press('Enter'); await settle()
  assert(file().includes('(http://y/z)'))
  await replaceBox.press('Meta+z'); await settle()
  assert.equal(file(), original)
  await page.keyboard.press('Escape')

  // 纯源码编辑器
  await page.keyboard.press('Meta+e'); await page.waitForSelector('button[aria-label="切换到阅读版式"]')
  await page.keyboard.press('Alt+Meta+f'); await findBox.fill('alpha'); await replaceBox.fill('delta'); await page.waitForTimeout(400)
  assert((await status()).endsWith('/4'), await status())
  await replaceBox.press('Meta+Enter'); await settle()
  assert.equal(file(), original.replace(/alpha/gi, 'delta'))
  await replaceBox.press('Meta+z'); await settle()
  assert.equal(file(), original)
  await page.keyboard.press('Escape'); await page.keyboard.press('Meta+e')

  // 翻译页：只替换译文
  await page.click('role=tab[name="编辑"]'); await page.click('button[aria-label$="翻译全文"], button[aria-label="继续翻译"]')
  await page.click('button:has-text("开始翻译")'); await page.waitForSelector('button[aria-label="已全部翻译"]', { timeout: 30000 })
  const translation = () => readFileSync(join(folder, 'in_translated.md'), 'utf8')
  const was = translation()
  await page.keyboard.press('Alt+Meta+f'); await findBox.fill('〔译〕'); await replaceBox.fill('〔改〕'); await page.waitForTimeout(600)
  assert.deepEqual(await marked(), ['〔译〕'])
  await replaceBox.press('Enter'); await settle()
  assert.equal(translation(), was.replace('〔译〕', '〔改〕'))
  await replaceBox.press('Meta+Enter'); await settle()
  assert.equal(translation(), was.replaceAll('〔译〕', '〔改〕'))
  assert.equal(await page.locator('pre[data-pre]').count(), 0, '没有匹配时译文回到渲染样式')
  await page.screenshot({ path: join(data, 'replace-pair.png') })
  await page.click('button:has-text("撤销")'); await settle()
  assert.equal(translation(), was.replace('〔译〕', '〔改〕'))
  assert.equal(file(), original, '翻译页替换不动原文')
  await page.keyboard.press('Escape')

  await page.click('role=tab[name="编辑"]'); await page.keyboard.press('Alt+Meta+f'); await findBox.fill('alpha'); await replaceBox.fill('gamma'); await page.waitForTimeout(400)
  await page.screenshot({ path: join(data, 'replace-edit.png') })
  console.log('REPLACE OK', data)
  await page.keyboard.press('Escape')
}

}
if (part !== '2') {
// 外部链接交给系统浏览器，应用窗口不跳转（预加载 API 能读到密钥）
await app.evaluate(({ shell }) => { globalThis.opened = []; shell.openExternal = async (u) => void globalThis.opened.push(u) })
const home = page.url()
await page.evaluate(() => { const a = Object.assign(document.createElement('a'), { href: 'https://example.com/' }); document.body.append(a); a.click(); a.remove() })
await page.waitForTimeout(500)
assert.equal(page.url(), home, '应用窗口不应跳转到外部网页')
assert.deepEqual(await app.evaluate(() => globalThis.opened), ['https://example.com/'])

// 批量：三篇同时入队，并发上限 2，先完成的腾出位置给排队的；一篇失败（坏 PDF 以外无法模拟，这里只验证顺序与并发）
{
  await page.evaluate(() => { window.__ev = []; window.yi.convert.onEvent((e) => window.__ev.push(e)) })
  // 内容不同的三份 PDF（末尾加不同的注释字节，哈希不同）；同一份 PDF 再导入会被识别为重复
  const pdfs = [1, 2, 3].map((n) => { const f = join(data, `batch${n}.pdf`); writeFileSync(f, Buffer.concat([readFileSync(join(data, 'in.pdf')), Buffer.from(`\n% batch ${n}\n`)])); return f })
  const { ids } = await page.evaluate((p) => window.yi.convert.startMany(p), pdfs)
  assert.equal(new Set(ids).size, 3, '同一秒导入的三篇应各有独立文件夹')
  for (let t = 0; ; t++) {
    const l = (await page.evaluate(() => window.yi.library.list())).docs
    const stages = ids.map((i) => l.find((d) => d.id === i)?.stage)
    if (stages.every((x) => x === 'ready')) break
    assert(!stages.includes('failed'), '批量中有文档失败：' + JSON.stringify(l.filter((d) => ids.includes(d.id)).map((d) => d.error)))
    assert(t < 240, '批量超时：' + stages)
    await page.waitForTimeout(250)
  }
  const ev = await page.evaluate(() => window.__ev)
  const at = (id, stage) => ev.findIndex((e) => e.id === id && e.stage === stage)
  if (process.env.DUMP) console.log(JSON.stringify(ev.map((e) => [ids.indexOf(e.id), e.stage])))
  assert(at(ids[2], 'queued') >= 0 && at(ids[2], 'queued') < at(ids[0], 'complete'), '第三篇应先排队')
  // 提取最多同时 2 篇，某篇提取完（进入整理）就让出名额给排队的。整理、复核的并发由 tests/pipeline.test.ts 覆盖：
  // 排队等名额的文档也会发该阶段的事件，事件流区分不了「在跑」和「在等」，所以这里只看提取阶段。
  const peak = (stage) => { const cur = new Map(); let top = 0; for (const e of ev) { cur.set(e.id, e.stage); top = Math.max(top, [...cur.values()].filter((x) => x === stage).length) } return top }
  assert.equal(peak('extracting'), 2, '提取并发上限 2：前两篇同时提取，第三篇不能挤进来')
  const leftExtract = (id) => ev.findIndex((e, i) => i > at(id, 'extracting') && e.id === id && e.stage !== 'extracting')
  assert(at(ids[2], 'extracting') > Math.min(leftExtract(ids[0]), leftExtract(ids[1])), '并发上限 2：第三篇要等前面有一篇提取完（进入整理）才开始提取')
  for (const i of ids) assert(existsSync(join(lib, i, 'review.json')))
  assert(filingCalls >= 3, '库里有文件夹时，转换完成后应请模型挑选已有文件夹归档')
  const filed = (await page.evaluate(() => window.yi.library.list()))
  assert(ids.every((i) => filed.folders.some((f) => f.id === filed.docs.find((d) => d.id === i).folder)), '批量文档应被放进已有文件夹')
  // 查重：同一份 PDF 再导入，复用原文档，不新建
  const again = await page.evaluate((p) => window.yi.convert.startMany(p), [pdfs[0], join(data, 'in.pdf')])
  assert.deepEqual(again.reused.sort(), [ids[0], id].sort(), '已导入过的 PDF 应被识别为重复')
  assert.equal((await page.evaluate(() => window.yi.library.list())).docs.filter((d) => d.stage !== 'imported').length, 4, '重复导入不应新增文档')
}

}
await app.close().catch(() => {})
if (part !== '2') {
// ── 日志：记录完整、密钥不落盘、不含正文 ──
const logText = readFileSync(join(data, 'logs', 'main.log'), 'utf8')
const mine = logText.slice(logText.lastIndexOf('启动 Yi'))
for (const needle of ['启动 Yi', '(ipc)', '(datalab)', '(cleaner)', '模型响应', '执行状态', '开始翻译', '翻译结束', '全部完成', '新建文件夹', '移动文档', '删除文件夹'])
  assert(mine.includes(needle), '日志缺少：' + needle)
for (const secret of ['sk-test-secret-123456', 'dl-secret-abcdef', 'Test Paper', 'Hello $x^2$'])
  assert(!mine.includes(secret), '日志泄露：' + secret)
const docLog = readFileSync(join(folder, 'debug.log'), 'utf8')
assert(docLog.includes('提取完成') && docLog.includes('清洗完成') && docLog.includes('翻译结束'))
}
console.log('E2E OK; screenshot:', join(data, 'shot.png'))
server.close()
