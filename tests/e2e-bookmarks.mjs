// 端到端：预览页的书签——右键和 ⌘D 添加、插在目录里、改名、删除与撤销、重开后还在。不需要任何模型服务。
import { launch } from './launch.mjs'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import assert from 'node:assert/strict'

const data = mkdtempSync(join(tmpdir(), 'yi-mark-'))
const folder = join(data, 'lib', 'doc1')
mkdirSync(folder, { recursive: true })
const para = (n) => `Paragraph ${n} talks about topic number ${n} and nothing else at all.`
const body = ['# Bookmark Paper', '## First', ...[1, 2, 3, 4, 5].map(para), '## Second', ...[6, 7, 8].map(para)]
writeFileSync(join(folder, 'in.md'), body.join('\n\n') + '\n')
writeFileSync(join(folder, 'document.json'), JSON.stringify({ title: 'Probe', stage: 'ready', updated: new Date().toISOString() }))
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
assert.deepEqual(errors, [])
console.log('书签通过，截图在', data)
await app.close()
