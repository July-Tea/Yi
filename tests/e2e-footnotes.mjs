// 端到端：译文把脚注写成「[^1]：」也照样是脚注；在脚注附近、在文末注释里切页，位置都对得上。
import { launch } from './launch.mjs'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import assert from 'node:assert/strict'

const data = mkdtempSync(join(tmpdir(), 'yi-footnotes-'))
const folder = join(data, 'lib', 'doc1')
mkdirSync(folder, { recursive: true })
const N = 90
const NOTES = { 30: 1, 50: 2, 51: 3, 70: 4 } // 第几段是第几条注释
const source = Array.from({ length: N }, (_, i) => i === 1 ? '[^*]: Thanks en1x to all.' : NOTES[i] ? `[^${NOTES[i]}]: Note ${NOTES[i]} says en${i}x ${'about the survey sample and its weights '.repeat(40)}.` : `Paragraph en${i}x ${'reports how firms adopt tools across regions '.repeat(5)}${{ 0: '[^*]', 29: '[^1]', 49: '[^2][^3]', 69: '[^4]' }[i] ?? ''}.`)
const translation = source.map((_, i) => i === 1 ? '[^*]：致谢 zh1x。' : NOTES[i] ? `[^${NOTES[i]}]${i === 70 ? ': ' : '：'}注释 zh${i}x ${'说明调查样本和权重的来历，'.repeat(70)}完。` : `段落 zh${i}x ${'讲企业在各地区怎样采用工具，'.repeat(9)}完${{ 0: '[^*]', 29: '[^1]', 49: '[^2][^3]', 69: '[^4]' }[i] ?? ''}。`)
writeFileSync(join(folder, 'in.md'), source.join('\n\n') + '\n')
writeFileSync(join(folder, 'in_translated.md'), translation.join('\n\n') + '\n')
writeFileSync(join(folder, 'in.yi.json'), JSON.stringify({ language: '简体中文', model: 'm', total: N, entries: source.map((s, i) => ({ hash: createHash('sha256').update(s).digest('hex').slice(0, 16), text: translation[i] })) }))
writeFileSync(join(folder, 'document.json'), JSON.stringify({ title: 'Notes probe', stage: 'ready', updated: new Date().toISOString() }))

const app = await launch(data, { LIBRARY_DIR: join(data, 'lib') })
const page = await app.firstWindow()
page.setDefaultTimeout(6000)
await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setIgnoreMouseEvents(true))
const errors = []
page.on('pageerror', (e) => errors.push(e.message))
const wait = (n) => page.waitForTimeout(n)
const tab = async (name) => { await page.getByRole('tab', { name, exact: true }).click(); await wait(650) }
/** 第 i 段离正文区顶上多高（取含有编号的那个元素） */
const yOf = (i) => page.evaluate((i) => {
  const box = document.querySelector('[data-place]')
  const el = [...box.querySelectorAll('p, li, [data-src], [data-pair]')].filter((e) => e.textContent.includes(`en${i}x`) || e.textContent.includes(`zh${i}x`)).at(-1)
  return el ? Math.round(el.getBoundingClientRect().top - box.getBoundingClientRect().top) : null
}, i)
const read = async (i, y = -10) => { for (let k = 0; k < 8; k++) { const now = await yOf(i); await page.evaluate((by) => { document.querySelector('[data-place]').scrollTop += by }, now - y); await wait(30) } await wait(500); return yOf(i) }
const close = async (i, what, max = 260) => { const y = await yOf(i); assert(y !== null && Math.abs(y) < max, `${what}：第 ${i} 段在 ${y}`) }
try {
  await page.evaluate(() => localStorage.setItem('yi.previewTranslated', 'true'))
  await page.locator('[data-doc="doc1"] button').first().click()
  await tab('预览')
  // ── 四条都是脚注：角标能点，正文里不露出记号 ──
  assert.equal(await page.locator('.footnotes li').count(), 5)
  assert.equal(await page.locator('.reading-column a[data-footnote-ref]').count(), 5)
  assert(!(await page.locator('.reading-column').innerText()).includes('[^'))
  // ── 号和稿子里写的一样：前面有一条 [^*]，后面的不能都加一 ──
  assert.deepEqual(await page.locator('.reading-column a[data-footnote-ref]').allTextContents(), ['*', '1', '2', '3', '4'])
  assert.deepEqual(await page.locator('.footnotes li').evaluateAll((l) => l.map((e) => e.style.listStyleType || e.value)), ['"* "', 1, 2, 3, 4])
  await page.evaluate(() => { const b = document.querySelector('[data-place]'); b.scrollTop = b.scrollHeight }); await wait(300)
  await page.evaluate(() => document.querySelector('.footnotes').scrollIntoView()); await wait(300)
  if (process.env.SHOTS) await page.screenshot({ path: join(process.env.SHOTS, 'footnotes.png') })
  // ── 脚注前后的正文：到哪一页都在原处 ──
  for (const [i, to] of [[29, '翻译'], [31, '翻译'], [31, '编辑'], [52, '翻译']]) {
    await tab('预览'); await read(i); await tab(to); await close(i, `预览 → ${to}`); await tab('预览'); await close(i, `${to} → 预览`)
  }
  // ── 编辑页里顶上正好是一条注释：换过去停在它旁边的正文，不跳到文末 ──
  await tab('编辑'); await read(30); await tab('翻译'); await close(31, '编辑页的注释 → 翻译'); await tab('编辑'); await close(30, '回编辑页')
  await tab('预览'); await close(31, '编辑页的注释 → 预览')
  // ── 正看着文末的某一条：对准那一条，不是第一条 ──
  await read(51); await close(51, '停在第 3 条', 60); await tab('翻译'); await close(51, '第 3 条 → 翻译', 120)
  await tab('预览'); await close(51, '回来还是第 3 条', 120)
  assert.deepEqual(errors, [])
  console.log('通过')
} catch (e) { await page.screenshot({ path: join(process.env.SHOTS ?? data, 'footnotes-failed.png') }).catch(() => {}); throw e } finally { await app.close().catch(() => {}) }
