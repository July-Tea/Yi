// 端到端：需要确认的地方一次看一处；照原页改、保持原样、撤销；已经解决的不再问。内容都是自造的。
import { launch } from './launch.mjs'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import assert from 'node:assert/strict'

const data = mkdtempSync(join(tmpdir(), 'yi-questions-'))
const folder = join(data, 'lib', 'doc1')
mkdirSync(folder, { recursive: true })
const file = join(folder, 'in_cleaned.md')
const text = '# Probe\n\nWe model growth over ten years.\n\n> Table 1: Main results\n\n| Outcome | Low vs. Never | High vs. Never |\n|---|---|---|\n| Total headcount | 0.075****<br>(0.021) | 0.118***<br>(0.015) |\n|  | 0.043 | 0.109 |\n\nLast words.\n'
writeFileSync(file, text)
const ask = (where, draft, seen, page) => ({ where, question: `稿子里是「${draft}」，原页上像是「${seen}」，请对照原页确认`, page })
const saved = join(folder, 'review-questions.json')
writeFileSync(saved, JSON.stringify([
  ask('0.075****<br>(0.021)', '0.075****<br>(0.021)', '0.075***; (0.021)', 25),
  { where: '0.043', question: '这一行的 A 列是空的，原页上像是「Entry-level headcount」，请对照原页确认', page: 25 },
  { where: 'We model growth', question: '这句在原页上紧跟着摘要，看不出是摘要的最后一句，还是引言的第一句，先按引言放着。' },
  ask('9.99', '9.99', '9.98', 32) // 稿子里早没有了
]))
writeFileSync(join(folder, 'document.json'), JSON.stringify({ title: 'Probe', stage: 'ready', updated: new Date().toISOString(), reviewQuestions: 4 }))
const app = await launch(data, { LIBRARY_DIR: join(data, 'lib'), LLM_API_KEY: '', AGENT_API_KEY: '', DATALAB_API_KEY: '' })
try {
  const page = await app.firstWindow()
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  await page.click('[data-sidebar="menu-button"]:has-text("Probe")')
  await page.waitForSelector('role=tab[name="编辑"]')
  const panel = page.locator('aside[aria-label="右侧面板"]')
  if (!(await panel.waitFor({ timeout: 2500 }).then(() => true, () => false))) await page.locator('button[aria-label="右侧面板"]').click()
  await panel.getByRole('tab', { name: '修改' }).click()
  const card = panel.getByRole('region', { name: '需要确认的地方' })
  const button = (name) => card.getByRole('button', { name, exact: true })
  const count = (n) => card.getByText(`有 ${n} 处需要你确认`).waitFor()
  const shot = (name) => page.screenshot({ path: join(data, name + '.png') })
  const read = () => readFileSync(file, 'utf8')
  const until = async (test, what) => { for (let i = 0; i < 100; i++) { if (test()) return; await page.waitForTimeout(50) } assert.fail(what) }

  await count(3) // 第四条已经解决，不再问，记录里也去掉
  await until(() => JSON.parse(readFileSync(saved, 'utf8')).length === 3, '解决了的没从记录里去掉')
  assert.deepEqual(await card.locator('mark').allTextContents(), ['*'], '只标出不同的那一个星号')
  await page.waitForTimeout(400); await shot('cell')
  const top = (await button('稿子没错').boundingBox()).y

  // ── 前后翻，按钮不跳 ──
  await button('下一处').click(); await card.getByText('Entry-level headcount').waitFor(); await card.getByText('空着').waitFor(); await shot('empty')
  assert.equal((await button('稿子没错').boundingBox()).y, top, '换一处按钮不该挪位置')
  await page.keyboard.press('ArrowRight'); await card.getByText('这句在原页上紧跟着摘要').waitFor(); await shot('words')
  assert.equal(await button('改成原页的').count(), 0)
  await page.keyboard.press('ArrowRight'); await card.getByText('1/3').waitFor()

  // ── 照原页改，撤销，再改 ──
  await button('改成原页的').click(); await count(2)
  await until(() => read().includes('| 0.075***<br>(0.021) |'), '没写进稿子')
  await page.getByRole('button', { name: '撤销' }).click(); await count(3)
  await until(() => read().includes('0.075****'), '没撤回来')
  await button('改成原页的').click(); await count(2)
  await button('改成原页的').click(); await count(1)
  await until(() => read().includes('| Entry-level headcount | 0.043 |'), '空格没补上')
  await card.getByText('这句在原页上紧跟着摘要').waitFor()

  // ── 折起来；交给 Agent；保持原样 ──
  await card.getByRole('button', { name: /处需要你确认/ }).click(); assert.equal(await button('不用改').count(), 0); await shot('folded')
  await card.getByRole('button', { name: /处需要你确认/ }).click()
  await button('让 Agent 改').click()
  assert.match(await panel.locator('textarea').inputValue(), /^关于「We model growth」/)
  await page.emulateMedia({ colorScheme: 'dark' }); await page.waitForTimeout(300); await shot('dark')
  await button('不用改').click(); await card.waitFor({ state: 'detached' })
  await until(() => !existsSync(saved), '都定下来后记录要删掉')
  assert.deepEqual(errors, [])
  console.log('截图', data)
} catch (e) { console.error('现场', data); throw e } finally { await app.close() }
