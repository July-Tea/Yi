// 端到端：侧栏开合、拖分隔条、改窗口大小时，原文页的 PDF 停在原来读到的地方。
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { launch } from './launch.mjs'

/** 几页带行号的 PDF，不依赖外部工具 */
function makePdf(pages) {
  const objs = ['<< /Type /Catalog /Pages 2 0 R >>', `<< /Type /Pages /Count ${pages} /Kids [${Array.from({ length: pages }, (_, i) => `${4 + i * 2} 0 R`).join(' ')}] >>`, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>']
  for (let p = 0; p < pages; p++) {
    const text = 'BT /F1 12 Tf 72 740 Td 16 TL ' + Array.from({ length: 42 }, (_, l) => `(Page ${p + 1} line ${l + 1} of the sample text used here) Tj T*`).join(' ') + ' ET'
    objs.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents ${5 + p * 2} 0 R >>`, `<< /Length ${text.length} >>\nstream\n${text}\nendstream`)
  }
  let out = '%PDF-1.4\n'
  const at = objs.map((o, i) => { const n = out.length; out += `${i + 1} 0 obj\n${o}\nendobj\n`; return n })
  const xref = out.length
  return out + `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${at.map((n) => String(n).padStart(10, '0') + ' 00000 n \n').join('')}trailer << /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`
}

const data = mkdtempSync(join(tmpdir(), 'yi-pdf-resize-')), lib = join(data, 'lib'), folder = join(lib, 'd1')
mkdirSync(folder, { recursive: true })
writeFileSync(join(folder, '00_original.pdf'), makePdf(12))
writeFileSync(join(folder, 'document.json'), JSON.stringify({ title: 'Resize probe', stage: 'ready' }))
writeFileSync(join(folder, 'in.md'), '# Title\n\n## Part one\n\n' + Array.from({ length: 40 }, (_, i) => `${i === 12 ? '## Part two\n\n' : ''}Paragraph ${i} with a little text.`).join('\n\n') + '\n')
writeFileSync(join(data, '.env'), `LIBRARY_DIR="${lib}"\n`)

const app = await launch(data)
const page = await app.firstWindow()
page.setDefaultTimeout(8000)
const errors = []
page.on('pageerror', (e) => errors.push(e.message))

/** 视口顶上是第几页的哪个位置（7.5 = 第 7 页正中），页宽和横向中点 */
const read = () => page.evaluate(() => {
  const el = document.querySelector('[data-page]').closest('.overflow-auto'), box = el.getBoundingClientRect()
  for (const p of el.querySelectorAll('[data-page]')) {
    const r = p.getBoundingClientRect()
    if (r.bottom > box.top + 1) return { at: Number(p.dataset.page) + (box.top - r.top) / r.height, w: r.width, h: r.height, x: (box.left + box.width / 2 - r.left) / r.width }
  }
})
/** 做一个动作，期间逐帧记录位置；返回最大偏移（按页高折成像素）和收尾时页宽的跳变 */
const during = async (act, ms = 900) => {
  const before = await read()
  await page.evaluate((ms) => {
    window.__log = []
    const el = document.querySelector('[data-page]').closest('.overflow-auto'), end = performance.now() + ms
    const pages = [...el.querySelectorAll('[data-page]')]
    const tick = () => {
      const top = el.getBoundingClientRect().top
      // 布局和 ResizeObserver 都在 rAF 之后跑，放到消息里读到的才是画出来的样子
      const c = new MessageChannel()
      c.port1.onmessage = () => {
        const p = pages.find((p) => p.getBoundingClientRect().bottom > top + 1), r = p.getBoundingClientRect()
        window.__log.push({ at: Number(p.dataset.page) + (top - r.top) / r.height, w: r.width, h: r.height })
        if (performance.now() < end) requestAnimationFrame(tick)
      }
      c.port2.postMessage(0)
    }
    requestAnimationFrame(tick)
  }, ms)
  await act()
  await page.waitForTimeout(ms + 100)
  const log = await page.evaluate(() => window.__log)
  const after = await read()
  return { before, after, frames: log.length, drift: Math.max(...log.map((l) => Math.abs(l.at - before.at) * l.h)), snap: Math.max(0, ...log.slice(1).map((l, i) => Math.abs(l.w - log[i].w))) }
}
const agent = () => page.locator('button[aria-label="右侧面板"]').click()
const say = (name, r) => console.log(name, `第 ${r.before.at.toFixed(3)} → ${r.after.at.toFixed(3)} 页，页宽 ${Math.round(r.before.w)} → ${Math.round(r.after.w)}，途中最大偏移 ${r.drift.toFixed(1)}px，单帧页宽最多变 ${r.snap.toFixed(1)}px，${r.frames} 帧`)

try {
  await page.locator('[data-doc="d1"] button').click()
  await page.getByRole('tab', { name: '原文' }).click()
  await page.locator('[data-page="1"] .textLayer span').first().waitFor()
  if (await page.locator('aside[aria-label="右侧面板"]').isVisible()) { await agent(); await page.waitForTimeout(800) }
  const scrollTo = (at) => page.evaluate((at) => { const p = document.querySelector(`[data-page="${Math.floor(at)}"]`), el = p.closest('.overflow-auto'); el.scrollTop += p.getBoundingClientRect().top - el.getBoundingClientRect().top + (at % 1) * p.getBoundingClientRect().height }, at)
  await page.mouse.move(700, 500); await page.mouse.wheel(0, 40)
  await scrollTo(8.4); await page.waitForTimeout(500)
  const start = await read()

  const fails = []
  const expect = (name, r) => { say(name, r); if (r.drift > 3) fails.push(name + '途中偏移'); if (Math.abs(r.after.at - r.before.at) * r.after.h > 2) fails.push(name + '停稳后偏移'); if (r.before.w === r.after.w) fails.push(name + '宽度没变，没测到') }
  expect('展开右侧栏', await during(agent))
  expect('收起右侧栏', await during(agent))
  expect('来回快点', await during(async () => { await agent(); await page.waitForTimeout(150); await agent(); await page.waitForTimeout(500); await agent() }, 1500))
  await during(agent)
  if (Math.abs((await read()).at - start.at) * start.h > 1) fails.push('几次开合后没有回到原处')
  await app.evaluate(({ BrowserWindow }) => { const w = BrowserWindow.getAllWindows()[0], [x, y] = w.getSize(); w.setSize(x - 160, y) })
  await page.waitForTimeout(600)
  const resized = await read()
  console.log(`改窗口大小：第 ${start.at.toFixed(4)} → ${resized.at.toFixed(4)} 页，页宽 ${resized.w}，偏移 ${((resized.at - start.at) * resized.h).toFixed(2)}px`)
  if (Math.abs(resized.at - start.at) * start.h > 2) fails.push('改窗口大小后偏移')

  // 放大后横向也停在原处
  for (let i = 0; i < 5; i++) await page.locator('button[aria-label="放大"]').click()
  await scrollTo(5.3); await page.evaluate(() => { const el = document.querySelector('[data-page]').closest('.overflow-auto'); el.scrollLeft = (el.scrollWidth - el.clientWidth) * 0.4 }); await page.waitForTimeout(400)
  const wide = await during(agent); expect('放大后展开', wide)
  if (Math.abs(wide.after.x - wide.before.x) > 0.02) fails.push('放大后横向偏移')
  // 停在最开头时仍在最开头
  await page.evaluate(() => { document.querySelector('[data-page]').closest('.overflow-auto').scrollTop = 0 }); await page.waitForTimeout(300)
  await during(agent)
  if (await page.evaluate(() => document.querySelector('[data-page]').closest('.overflow-auto').scrollTop) > 1) fails.push('开头被推走')
  // 目录在右半边稿子的左侧：短横线、浮层、固定栏都不压 PDF，PDF 也不变宽窄；源码模式一样
  const toc = page.locator('nav[aria-label="目录"]'), button = page.locator('button[aria-label="目录"]')
  const edge = async () => { const b = await page.locator('#text').boundingBox(); return { left: b.x, right: b.x + b.width } }
  const inside = async (box, name) => { const b = await box.boundingBox(), e = await edge(); if (b.x < e.left - 1 || b.x + b.width > e.right + 1) fails.push(name + '跑出稿子那一边') }
  const width = (await read()).w
  for (const kind of ['阅读版式', '源码']) {
    if (kind === '源码') { await page.locator('button[aria-label="切换到源码模式"]').click(); await page.waitForTimeout(500) }
    const rail = toc.locator('[aria-hidden]')
    await rail.waitFor(); await inside(rail, kind + '短横线')
    await rail.hover(); await page.waitForTimeout(400)
    const entry = toc.getByRole('button', { name: 'Part two' })
    await inside(entry, kind + '浮层')
    await page.screenshot({ path: join(data, `toc-${kind}-浮层.png`) })
    await page.mouse.move(300, 500); await entry.waitFor({ state: 'detached' })
    await button.click(); await page.waitForTimeout(700)
    await inside(toc, kind + '固定栏')
    if (Math.abs((await toc.boundingBox()).x - (await edge()).left) > 2) fails.push(kind + '固定栏没贴着稿子左边')
    if ((await read()).w !== width) fails.push(kind + '固定目录时 PDF 变了宽窄')
    await entry.click(); await page.waitForTimeout(700)
    if (!(await entry.getAttribute('aria-current'))) fails.push(kind + '点目录没跳过去')
    await page.screenshot({ path: join(data, `toc-${kind}-固定.png`) })
    await button.click(); await page.waitForTimeout(700) // 不显示
    if (await toc.count()) fails.push(kind + '关掉目录后还在')
    await button.click(); await page.waitForTimeout(400) // 回到短横线
  }
  assert.deepEqual(fails, []); assert.deepEqual(errors, [])
  console.log('PDF 停在原处：通过', data)
} catch (e) {
  await page.screenshot({ path: join(data, 'failed.png') }).catch(() => {})
  console.error('现场：' + data, errors)
  throw e
} finally { await app.close() }
