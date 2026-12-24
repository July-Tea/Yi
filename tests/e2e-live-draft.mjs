// 端到端：复核时读现在的稿子。内容由测试换：上面增删段落、眼前那段被改、正选着文字，读到的地方都不能动。
import { launch } from './launch.mjs'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import assert from 'node:assert/strict'

const data = mkdtempSync(join(tmpdir(), 'yi-live-'))
const dir = join(data, 'lib', 'd1')
mkdirSync(dir, { recursive: true })
writeFileSync(join(data, '.env'), `APP_VERSION="9.9.9"\nLIBRARY_DIR="${join(data, 'lib')}"\n`)
writeFileSync(join(dir, 'document.json'), JSON.stringify({ id: 'd1', title: '长稿子', stage: 'ready' }))
const table = (k) => `| Row ${k} | A | B |\n|---|---|---|\n| x | ${k} | 2 |\n| y | 3 | ${k} |`
let blocks = Array.from({ length: 600 }, (_, k) => (k % 12 === 5 ? table(k) : k % 9 === 0 ? `## Section ${k}` : `Block ${k}. ` + `This sentence belongs to block ${k} and pads it out with $x_${k}$ words. `.repeat(2 + (k % 5))))
const text = () => blocks.join('\n\n') + '\n'
writeFileSync(join(dir, 'a_cleaned.md'), text())
const app = await launch(data)
const page = await app.firstWindow()
await page.setViewportSize({ width: 1280, height: 860 })
await app.evaluate(({ ipcMain }) => {
  ipcMain.removeHandler('library:list'); ipcMain.removeHandler('convert:draft')
  ipcMain.handle('library:list', () => ({ docs: [{ id: 'd1', title: '长稿子', updated: '2026-01-01T00:00:00.000Z', files: ['a_cleaned.md'], primary: 'a_cleaned.md', hasPdf: true, stage: 'converting', reviewing: true }], folders: [], order: [] }))
  ipcMain.handle('convert:draft', () => globalThis.draft ?? null)
})
const errors = []
page.on('pageerror', (e) => errors.push(e.message))
const put = (t) => app.evaluate((_e, x) => { globalThis.draft = x }, t)
const top = (word) => page.evaluate((w) => { const el = [...document.querySelectorAll('[data-draft] .reading > *')].find((x) => x.textContent.trim().split(/\.|A/)[0] === w); return el ? el.getBoundingClientRect().top : null }, word)
const shows = (word) => page.waitForFunction((w) => document.querySelector('[data-draft] .reading')?.textContent.includes(w), word, { timeout: 12_000 })
const settle = () => page.waitForTimeout(800)
/** 压着顶边的那一段的下一段：眼前第一段完整的 */
const first = () => page.evaluate(() => { const top = document.querySelector('[data-draft]').getBoundingClientRect().top; const list = [...document.querySelectorAll('[data-draft] .reading > *')].filter((x) => x.hasAttribute('data-line')); return list[list.findIndex((x) => x.getBoundingClientRect().bottom > top + 1) + 1].textContent.trim().split(/\.|A/)[0] })
try {
  await page.reload()
  await page.click('text=长稿子')
  await put(text())
  await page.getByRole('button', { name: '先读现在的稿子' }).click()
  await shows('Block 1.')
  await page.evaluate(() => { const b = document.querySelector('[data-draft]'); b.scrollTop = b.scrollHeight * 0.5 }); await settle()
  await page.evaluate(() => { document.querySelector('[data-draft]').scrollTop += 137 }); await settle()
  // 每一帧都盯着眼前那一段的高度：不光最后要对，中间也不能闪
  const watch = (word) => page.evaluate((w) => {
    const el = () => [...document.querySelectorAll('[data-draft] .reading > *')].find((x) => x.textContent.trim().split(/\.|A/)[0] === w)
    window.seen = []; window.gaps = []; let last = performance.now()
    const step = () => { const t = performance.now(); window.gaps.push(t - last); last = t; const x = el(); if (x) window.seen.push(x.getBoundingClientRect().top); window.raf = requestAnimationFrame(step) }
    cancelAnimationFrame(window.raf); step()
  }, word)
  const still = async (what, y) => {
    await settle()
    const { seen, gap } = await page.evaluate(() => ({ seen: window.seen, gap: Math.max(...window.gaps.slice(2)) }))
    const worst = Math.max(...seen.map((v) => Math.abs(v - y)))
    console.log(`${what}：最多动了 ${worst.toFixed(1)}px，最长一帧 ${gap.toFixed(0)}ms`)
    assert.ok(worst <= 2, `${what}：眼前那段动了 ${worst}px`)
  }

  let word = await first(); let y = await top(word); await watch(word)
  blocks.splice(20, 0, 'INSERTED-1 ' + 'a long new paragraph restored from the page. '.repeat(30), '### New heading', table(9999)); blocks.splice(60, 5)
  await put(text()); await shows('INSERTED-1'); await still('上面增删几段', y)

  word = await first(); y = await top(word); await watch(word)
  const at = blocks.findIndex((b) => b.replace(/^(\| |## )/, '').startsWith(word.trim() + (word.startsWith('Block') ? '.' : '')))
  assert.ok(at > 0)
  blocks[at - 1] = 'EDITED-ABOVE ' + 'rewritten and much longer than before. '.repeat(25)
  await put(text()); await shows('EDITED-ABOVE'); await still('顶上正好那段被改长', y)

  // 选着文字时先不换，放开才换
  await page.evaluate((w) => { const el = [...document.querySelectorAll('[data-draft] .reading > *')].find((x) => x.textContent.trim().split(/\.|A/)[0] === w); getSelection().selectAllChildren(el) }, word)
  blocks.splice(10, 0, 'WAITING-1 ' + 'appears only after the selection is gone. '.repeat(20))
  await put(text()); await page.waitForTimeout(4500)
  assert.equal(await page.evaluate(() => document.querySelector('[data-draft]').textContent.includes('WAITING-1')), false, '选着文字时不换')
  y = await top(word); await watch(word)
  await page.evaluate(() => getSelection().removeAllRanges())
  await shows('WAITING-1'); await still('放开选区后换上', y)

  // 复核快结束时取不到了：留着最后看到的，不退回旧稿子
  await put(null); await page.waitForTimeout(3500)
  assert.ok(await page.evaluate(() => document.querySelector('[data-draft]').textContent.includes('WAITING-1')))
  // 回到进度再进来，还在原处
  await page.getByRole('button', { name: '回到进度' }).click()
  await put(text()); await page.getByRole('button', { name: '先读现在的稿子' }).click(); await shows('WAITING-1'); await settle()
  assert.ok(Math.abs((await top(word)) - y) <= 40, '再进来还在原处')
  await page.screenshot({ path: join(data, 'live.png') })
  assert.deepEqual(errors, [])
  console.log('全部通过', data)
} finally { await app.close() }
