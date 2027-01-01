// 端到端：预览页的书签——右键和 ⌘D 添加、插在目录里、改名、删除与撤销、重开后还在。不需要任何模型服务。
import { launch } from './launch.mjs'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import assert from 'node:assert/strict'

const data = mkdtempSync(join(tmpdir(), 'yi-mark-'))
const folder = join(data, 'lib', 'doc1')
mkdirSync(folder, { recursive: true })
const para = (n) => `Paragraph ${n} talks about topic number ${n} and nothing else at all.`
const body = ['# Bookmark Paper', '## First', ...[1, 2, 3, 4, 5].map(para), '## Second', ...[6, 7, 8].map(para)]
writeFileSync(join(folder, 'in.md'), body.join('\n\n') + '\n')
writeFileSync(join(folder, 'document.json'), JSON.stringify({ title: 'Probe', stage: 'ready', updated: new Date().toISOString() }))
// 译文：第 2 段拆成了两块、句数也和原文不一样，它后面的段号不能跟着错
const zh = (b) => (b.startsWith('#') ? b.replace(/^(#+ )/, '$1译·') : b === para(2) ? '第二段译文的前一半。\n\n第二段译文的后一半。还多一句。' : `这是第 ${/\d/.exec(b)[0]} 段的译文。`)
const hash = (t) => createHash('sha256').update(t).digest('hex').slice(0, 16)
writeFileSync(join(folder, 'in.yi.json'), JSON.stringify({ language: '简体中文', model: 'm', total: body.length, entries: body.map((b) => ({ hash: hash(b), text: zh(b), manual: true })) }))
writeFileSync(join(data, '.env'), `LIBRARY_DIR="${join(data, 'lib')}"\n`)

const saved = () => (existsSync(join(folder, 'bookmarks.json')) ? JSON.parse(readFileSync(join(folder, 'bookmarks.json'), 'utf8')) : [])
const errors = []
let app, page
const wait = (n = 300) => page.waitForTimeout(n)
async function start() {
  app = await launch(data)
  page = await app.firstWindow()
  page.on('pageerror', (e) => errors.push(e.message))
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()))
  await page.click('[data-sidebar="menu-button"]:has-text("Probe")')
  toc = page.locator('nav[aria-label="目录"]')
  await page.click('role=tab[name="预览"]')
  await wait(700)
}
process.on('uncaughtException', async (e) => { console.error(e); await page?.screenshot({ path: join(data, 'failed.png') }).catch(() => {}); console.error('现场', join(data, 'failed.png')); await app?.close(); process.exit(1) })

const text = (n) => page.locator('.reading p', { hasText: para(n) })
let toc
const rows = () => toc.locator('[data-toc-item], [data-toc-bookmark] > button[title="双击改名"]').allInnerTexts()
const openToc = async () => { if (!(await toc.locator('[data-toc-item]').count())) await toc.locator('div[aria-hidden="true"]').first().hover(); await wait(400) }

await start()
// 右键添加
await text(3).click({ button: 'right' })
await page.click('[role="menuitem"]:has-text("添加书签")')
await wait()
// ⌘D 添加
await text(7).hover()
await page.keyboard.press('Meta+d')
await wait()
assert.equal(saved().length, 2)
assert.equal(await page.locator('[data-bookmark]').count(), 2, '正文左缘各有一条书签带')
// 书签带和移动把手在同一个位置：指上去时把手盖住它
const center = (b) => [b.x + b.width / 2, b.y + b.height / 2]
await text(3).hover()
await wait()
const [grip, ribbon] = [center(await page.locator('[data-grip]').boundingBox()), center(await page.locator('[data-bookmark]').first().boundingBox())]
assert(Math.abs(grip[0] - ribbon[0]) < 1 && Math.abs(grip[1] - ribbon[1]) < 1, `把手和书签带同一个中心：${grip} / ${ribbon}`)
await page.screenshot({ path: join(data, 'grip.png') })
await text(7).hover()
await wait()
await page.screenshot({ path: join(data, 'ribbon.png') })
await openToc()
assert.deepEqual(await rows(), ['Bookmark Paper', 'First', para(3), 'Second', para(7)], '书签按位置插在标题之间')
await page.screenshot({ path: join(data, 'toc.png') })

// 双击改名
await toc.locator('[data-toc-bookmark] > button[title="双击改名"]').first().dblclick()
await page.fill('input[aria-label="书签名字"]', '重点')
await page.keyboard.press('Enter')
await wait()
assert.equal(saved()[0].name, '重点')

// 删除，再撤销
await openToc()
await toc.locator('[data-toc-bookmark]').first().hover()
await toc.locator('[data-toc-bookmark] button[aria-label="删除书签"]').first().click()
await wait()
assert.equal(saved().length, 1)
await page.click('[data-sonner-toast] button:has-text("撤销")')
await wait()
assert.equal(saved().length, 2)

// 右键删除
await text(7).click({ button: 'right' })
await page.click('[role="menuitem"]:has-text("删除书签")')
await wait()
assert.equal(saved().length, 1)

// 重开后还在
await app.close()
await start()
await openToc()
assert.deepEqual(await rows(), ['Bookmark Paper', 'First', '重点', 'Second'])
assert.equal(await page.locator('[data-bookmark]').count(), 1)

// 换到译文：同一个书签落在同一段上，改过的名字不变
const zhText = (t) => page.locator('.reading p', { hasText: t })
/** 书签带和哪一段齐平 */
const beside = async (locator) => {
  await wait(500)
  const [p, tops] = [await locator.boundingBox(), await page.locator('[data-bookmark]').evaluateAll((els) => els.map((e) => e.getBoundingClientRect().top))]
  return tops.some((t) => Math.abs(t - p.y) < 14)
}
const swap = async (label) => { await page.mouse.move(900, 500); await page.locator('.reading h1').click({ button: 'right' }); await page.click(`[role="menuitem"]:has-text("${label}")`); await wait(900) }
await swap('显示译文')
assert(await beside(zhText('这是第 3 段的译文')), '原文上加的书签，译文里在同一段')
// 在译文上加：没改过名的跟着眼前的语言显示
await zhText('这是第 6 段的译文').click({ button: 'right' })
await page.click('[role="menuitem"]:has-text("添加书签")')
await wait()
await openToc()
assert.deepEqual(await rows(), ['译·Bookmark Paper', '译·First', '重点', '译·Second', '这是第 6 段的译文。'])
// 拆成两块的那一段：点后一半，书签记在整段上
await zhText('后一半').click({ button: 'right' })
await page.click('[role="menuitem"]:has-text("添加书签")')
await wait()
await zhText('前一半').click({ button: 'right' })
assert.equal(await page.locator('[role="menuitem"]:has-text("删除书签")').count(), 1, '同一段的两块认作一个书签')
await page.keyboard.press('Escape')
await swap('显示原文')
assert(await beside(text(6)), '译文上加的书签，原文里在同一段')
assert(await beside(text(2)))
await openToc()
assert.deepEqual(await rows(), ['Bookmark Paper', 'First', para(2), '重点', 'Second', para(6)])
assert.deepEqual(errors, [])
console.log('书签通过，截图在', data)
await app.close()
