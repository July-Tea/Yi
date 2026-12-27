// 端到端：在各视图间切换，位置和光标跟着走；没动过就不漂移；PDF 只在稿子动过位置后才跟。
import { launch as launchApp } from './launch.mjs'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import assert from 'node:assert/strict'

const N = 160
const word = (i, k) => ['network', 'signal', 'panel', 'sample', 'growth', 'cohort', 'region', 'policy', 'market', 'survey', 'tie', 'node'][(i * 7 + k * 5) % 12]
const para = (i) => `Paragraph ${i} opens with item${i}x and then ${Array.from({ length: 34 }, (_, k) => word(i, k) + (k % 6 === 0 ? i * 3 + k : '')).join(' ')} end${i}.`
const TABLE = 90
const blocks = Array.from({ length: N }, (_, i) => (i === TABLE ? '| Name | Value |\n|---|---|\n| alpha | 11 |\n| beta<br>zwei | 22 |' : i % 20 === 0 ? `## Section ${i}` : para(i)))
const PER = 8
const pdfPages = Array.from({ length: Math.ceil(N / PER) }, (_, p) => blocks.slice(p * PER, p * PER + PER).filter((b) => !b.startsWith('|')).flatMap((b, n) =>
  b.match(/.{1,84}(?:\s|$)/g).map((l, i) => `BT /F1 9 Tf 60 ${750 - n * 90 - i * 12} Td (${l.trim().replace(/[()\\]/g, '')}) Tj ET`)).join('\n'))
function makePdf(contents) {
  const objs = ['<< /Type /Catalog /Pages 2 0 R >>', `<< /Type /Pages /Count ${contents.length} /Kids [${contents.map((_, i) => `${4 + i * 2} 0 R`).join(' ')}] >>`, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>']
  contents.forEach((c, i) => objs.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents ${5 + i * 2} 0 R >>`, `<< /Length ${c.length} >>\nstream\n${c}\nendstream`))
  let out = '%PDF-1.4\n'
  const at = objs.map((o, i) => { const p = out.length; out += `${i + 1} 0 obj\n${o}\nendobj\n`; return p })
  const xref = out.length
  return out + `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${at.map((p) => String(p).padStart(10, '0') + ' 00000 n \n').join('')}trailer << /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`
}

const data = mkdtempSync(join(tmpdir(), 'yi-place-'))
const folder = join(data, 'lib', 'doc1')
mkdirSync(folder, { recursive: true })
writeFileSync(join(folder, '00_original.pdf'), makePdf(pdfPages), 'latin1')
writeFileSync(join(folder, 'document.json'), JSON.stringify({ title: 'Place probe', stage: 'ready' }))
writeFileSync(join(folder, 'in.md'), blocks.join('\n\n') + '\n')
const other = join(data, 'lib', 'doc2')
mkdirSync(other)
writeFileSync(join(other, 'document.json'), JSON.stringify({ title: 'Other probe', stage: 'ready' }))
writeFileSync(join(other, 'in.md'), 'other\n')
writeFileSync(join(data, '.env'), 'LIBRARY_DIR=' + JSON.stringify(join(data, 'lib')) + '\n')

const app = await launchApp(data)
const page = await app.firstWindow()
page.setDefaultTimeout(6000)
const errors = []
page.on('pageerror', (e) => errors.push(e.message))
const wait = (ms = 750) => page.waitForTimeout(ms)
const READY = { 编辑: '[data-place="src"] [data-src]', 原文: '.yi-inline [data-block]', 预览: '[data-place="line"] .reading > [data-line]' }
const tab = async (name) => { await page.click(`role=tab[name="${name}"]`); await page.waitForSelector(READY[name]); await wait() }
/** 某段文字现在离正文区顶上多高 */
const yOf = (text) => page.evaluate((t) => {
  const box = document.querySelector('[data-place]')
  const w = document.createTreeWalker(box, NodeFilter.SHOW_TEXT)
  for (let n = w.nextNode(); n; n = w.nextNode()) {
    const i = n.data.indexOf(t)
    if (i < 0) continue
    const r = document.createRange(); r.setStart(n, i); r.setEnd(n, i + 1)
    const b = r.getBoundingClientRect()
    return b.top + b.height / 2 - box.getBoundingClientRect().top
  }
  return null
}, text)
const top = () => page.evaluate(() => document.querySelector('[data-place]').scrollTop)
/** 光标前面的文字 */
const before = () => page.evaluate(() => {
  const el = document.activeElement?.closest('.cm-content, .yi-cell')
  if (!el) return null
  const s = getSelection(), r = document.createRange()
  r.selectNodeContents(el); r.setEnd(s.focusNode, s.focusOffset)
  return r.toString()
})
const near = (a, b, tol, why) => assert(a !== null && b !== null && Math.abs(a - b) <= tol, `${why}：${a} ↔ ${b}`)
const scrollTo = async (text, y = 200) => {
  await page.evaluate(async ([t, y]) => {
    const box = document.querySelector('[data-place]')
    const el = [...box.querySelectorAll('[data-src], [data-line], [data-row]')].find((e) => e.textContent.includes(t))
    for (let i = 0; i < 12; i++, await new Promise(requestAnimationFrame)) box.scrollTop += el.getBoundingClientRect().top - box.getBoundingClientRect().top - y
  }, [text, y])
  await wait(500)
}
const clickText = async (text) => {
  const p = await page.evaluate((t) => {
    const w = document.createTreeWalker(document.querySelector('[data-place]'), NodeFilter.SHOW_TEXT)
    for (let n = w.nextNode(); n; n = w.nextNode()) { const i = n.data.indexOf(t); if (i >= 0) { const r = document.createRange(); r.setStart(n, i); r.setEnd(n, i + 1); const b = r.getBoundingClientRect(); return [b.left + 1, b.top + b.height / 2] } }
  }, text)
  await page.mouse.click(...p)
}
const pdfTop = () => page.evaluate(() => document.querySelector('[data-page]').closest('.overflow-auto').scrollTop)
const pdfPage = () => page.evaluate(() => { const box = document.querySelector('[data-page]').closest('.overflow-auto').getBoundingClientRect(); return [...document.querySelectorAll('[data-page]')].filter((p) => { const r = p.getBoundingClientRect(); return r.bottom > box.top + 5 && r.top < box.bottom - 5 }).map((p) => Number(p.dataset.page)) })

// PART=1 几个视图来回切，2 PDF 跟随、源码模式、联动、重开；不设则全跑
const runs = (n) => !process.env.PART || process.env.PART === n
try {
  await page.getByText('Place probe', { exact: true }).click()
  await tab('编辑')

  if (runs('1')) {
  // ── 编辑 → 预览 → 编辑：对应段落同样高度；只对位置，不闪高亮；回来光标在原字上，能直接打字 ──
  await scrollTo('item75x', 260)
  await clickText('item75x'); await page.waitForSelector('.yi-row-cm .cm-content'); await wait(300)
  const at = await yOf('item75x')
  await page.click('role=tab[name="预览"]'); await page.waitForSelector(READY.预览)
  assert.equal(await page.locator('[data-flash]').count(), 0, '换视图不闪高亮')
  await wait()
  near(await yOf('item75x'), at, 6, '预览里同样高度')
  await tab('编辑')
  assert.equal(await before(), 'Paragraph 75 opens with ', '光标回到同一个字，焦点也在')
  near(await yOf('item75x'), at, 6, '回到编辑同样高度')

  // ── 来回切换不漂移 ──
  const start = await top()
  for (const name of ['预览', '原文', '预览', '编辑']) await tab(name)
  near(await top(), start, 3, '来回切换不漂移')
  assert.equal(await before(), 'Paragraph 75 opens with ')

  // ── 光标滚出屏幕：以正在读的为准，不放光标、不亮 ──
  await scrollTo('item130x', 0)
  await tab('预览')
  near(await yOf('item130x'), 25, 40, '按顶上那段对齐')
  assert.equal(await page.locator('[data-flash]').count(), 0)
  await tab('编辑')
  assert.equal(await page.locator('.yi-row-cm').count(), 0, '不自动进入编辑')

  // ── 预览里点一下 → 编辑：光标落在点的字上 ──
  await tab('预览')
  await scrollTo('item41x', 240); await clickText('item41x'); await wait(200)
  assert.equal(await page.locator('[data-flash]').count(), 0)
  await page.keyboard.press('Meta+2'); await wait()
  assert.equal(await before(), 'Paragraph 41 opens with ')

  // ── 表格：预览点一格 → 原文页停在同一格 → 编辑页落在源码同一处 ──
  await tab('预览')
  await scrollTo('alpha', 240); await clickText('zwei'); await wait(200)
  await tab('原文')
  assert.equal(await page.locator('.yi-cell').innerText(), 'beta\nzwei')
  assert.equal(await before(), 'beta\n')
  // PDF 跟到了附近的页（表格本身不在 PDF 里，不强求）；换到普通段落再看
  await tab('编辑')
  assert.equal(await before(), blocks[TABLE].slice(0, blocks[TABLE].indexOf('zwei')).replaceAll('\n', ''))

  }
  if (runs('2')) {
  // ── PDF 跟随：稿子动过才跟，没动过停在原处，不弹提示 ──
  await scrollTo('item121x', 240); await clickText('item121x'); await wait(200)
  await tab('原文')
  await wait(900)
  assert.equal(await page.locator('[data-pdf-location-highlight]').count(), 0, 'PDF 跟过去也不标黄')
  assert((await pdfPage()).includes(Math.floor(121 / PER) + 1), 'PDF 应跟到对应页：' + await pdfPage())
  assert.equal(await before(), 'Paragraph 121 opens with ')
  await page.evaluate(() => { document.querySelector('[data-page]').closest('.overflow-auto').scrollTop = 300 }); await wait(500)
  await tab('预览'); await tab('原文'); await wait(900)
  near(await pdfTop(), 300, 30, '稿子没动过，PDF 停在原处')
  assert.equal(await page.locator('[data-sonner-toast]').count(), 0, '跟随时不弹提示')
  // 边改边跟：PDF 正在跟过去时打字，光标不丢
  await page.keyboard.type('ZZ'); assert.equal(await before(), 'Paragraph 121 opens with ZZ')
  await page.keyboard.press('Meta+z'); await wait(300)

  // ── 源码模式 ──
  await page.keyboard.press('Meta+e'); await page.waitForSelector('.yi-editor:not(.yi-row-cm) .cm-content'); await wait()
  assert((await page.evaluate(() => { const s = getSelection(); return s.focusNode.textContent })).includes('item121x'), '源码模式光标在同一段')
  await page.keyboard.press('Meta+e'); await wait()
  assert.equal(await before(), 'Paragraph 121 opens with ', '回到阅读版式光标仍在')

  // ── 联动开关：版面变了也停在原处 ──
  await tab('编辑')
  const y = await yOf('item121x')
  await page.locator('button[aria-label="联动滚动"]').click(); await wait()
  near(await yOf('item121x'), y, 6, '切换联动')
  await page.locator('button[aria-label="联动滚动"]').click(); await wait()

  // ── 换一篇再回来：回到上次读的地方，不放光标 ──
  await scrollTo('item62x', 0); await wait(600)
  await page.getByText('Other probe', { exact: true }).click(); await wait(400)
  await page.getByText('Place probe', { exact: true }).click(); await page.waitForSelector(READY.编辑); await wait()
  near(await yOf('item62x'), 25, 30, '重新打开回到上次的位置')
  assert.equal(await page.locator('.yi-row-cm').count(), 0)
  // ── 停在最开头：换视图也在最开头，顶上的留白不被吃掉 ──
  await page.evaluate(() => { document.querySelector('[data-place]').scrollTop = 0 }); await wait(300)
  await tab('预览'); await wait(700)
  assert.equal(await page.evaluate(() => document.querySelector('[data-place]').scrollTop), 0, '最开头换过去仍是最开头')
  }
  assert.deepEqual(errors, [])
  console.log('位置跟随通过', data)
} catch (e) {
  await page.screenshot({ path: join(data, 'failed.png') }).catch(() => {})
  console.error('现场', data)
  throw e
} finally {
  await app.close()
}
