// 端到端：表格版式真的排成那样。局部横线、表头里的横线、表头单独对齐、写了才靠左的分组标题、照内容宽的小表、小数点对齐；没写的和以前一样。
import { launch } from './launch.mjs'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import assert from 'node:assert/strict'

const data = mkdtempSync(join(tmpdir(), 'yi-table-look-'))
const shots = process.env.SHOTS ?? data
const folder = join(data, 'lib', 'doc1')
mkdirSync(folder, { recursive: true })
const parted = '| **Panel A.** | Market level |  |  |\n|---|:---:|:---:|:---:|\n|  | Actual | Adjusted |  |\n|  |  | Full | BG |\n| Average | 6140.45 | 2421.73 | 2761.04 |\n| Median | 5555.56 | 2005.24 | 2386.67 |\n| Share | 0.78 | 0.40 | 0.48 |\n<!-- table: header=3 merge=B1:D1,C2:D2 rules=1,3B-D,5B-C width=fit -->'
const bands = (more) => `| Name | N | Mean |\n|:---:|---|---|\n| *Panel A: Sample Composition* |  |  |\n| Age | 39 | 0.039 (0.040) |\n| Wage | 473 | −10.145*** (0.041) |\n| Hours | 51 | 0.5 (0.002) |\n<!-- table: merge=A2:C2 ${more} -->`
const long = '| Category | Synopsis |\n|---|---|\n| Task division | ' + 'The process of breaking down work into smaller components, sorting, sequencing and structuring tasks. '.repeat(2) + '|\n| Staffing | Recruiting |\n<!-- table: headalign=,center -->'
const label = '| V | a | b |\n|---|---|---|\n| A very long group label that is clearly longer than the whole table around it |  |  |\n| x | 1 | 2 |\n<!-- table: width=fit -->'
const draft = ['# Table look', parted, 'One.', bands('headalign=center,, decimal=C width=fit band=left'), 'Two.', bands(''), 'Three.', long, 'Four.', label, 'End.'].join('\n\n') + '\n'
writeFileSync(join(folder, 'in.md'), process.env.DRAFT ?? draft)
writeFileSync(join(folder, 'document.json'), JSON.stringify({ title: 'Table look', stage: 'ready', updated: new Date().toISOString() }))
const app = await launch(data, { LIBRARY_DIR: join(data, 'lib') })
const page = await app.firstWindow()
page.setDefaultTimeout(6000)
const errors = []
page.on('pageerror', (e) => errors.push(e.message))
page.on('console', (m) => m.type() === 'error' && errors.push(m.text()))

try {
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1300, 1400))
  await page.locator('[data-doc="doc1"] button').click()
  await page.getByRole('tab', { name: '预览' }).click()
  await page.locator('.reading-column .yi-table table').first().waitFor(); await page.waitForTimeout(500)
  await page.screenshot({ path: join(shots, 'table-look.png') })
  const seen = await page.evaluate(() => [...document.querySelectorAll('.reading-column .yi-table')].map((box) => {
    const table = box.querySelector('table')
    const [b, t] = [box.getBoundingClientRect(), table.getBoundingClientRect()]
    /** 这一格的字左右各空多少 */
    const gaps = (cell) => { const r = document.createRange(); r.selectNodeContents(cell); const [i, c] = [r.getBoundingClientRect(), cell.getBoundingClientRect()]; return [i.left - c.left, c.right - i.right] }
    /** 第一个小数点在屏幕上的横向位置 */
    const dot = (cell) => {
      const w = document.createTreeWalker(cell, NodeFilter.SHOW_TEXT)
      for (let n = w.nextNode(); n; n = w.nextNode()) { const k = n.data.indexOf('.'); if (k >= 0) { const r = document.createRange(); r.setStart(n, k); r.setEnd(n, k + 1); return r.getBoundingClientRect().left } }
      return null
    }
    return {
      box: b.width, width: t.width, left: t.left - b.left, right: b.right - t.right, scrolls: box.scrollWidth > box.clientWidth + 1, head: getComputedStyle(table.tHead).borderBottomWidth,
      rows: [...table.rows].map((tr) => ({ line: getComputedStyle(tr).borderBottomWidth, cells: [...tr.cells].map((c) => ({ text: c.textContent, under: getComputedStyle(c).borderBottomWidth, gaps: gaps(c), dot: dot(c) })) }))
    }
  }))
  const near = (a, b, by, what) => assert(Math.abs(a - b) <= by, `${what}：${a} / ${b}`)
  const [p, left, mid, wide, group] = seen
  // 横线
  assert.equal(p.rows[0].line, '1px', '表头里面的横线'); assert.equal(p.head, '0px', '局部横线代替表头下面贯穿的线')
  assert.deepEqual(p.rows[2].cells.map((c) => c.under), ['0px', '1px', '1px', '1px'])
  assert.deepEqual(p.rows[4].cells.map((c) => c.under), ['0px', '1px', '1px', '0px'])
  assert.equal(left.head, '1px')
  // 小表照内容宽、居中；长文字的占满；分组名比表还长的照旧占满，不横滚
  for (const t of [p, left]) { assert(t.width < t.box * 0.8, `小表不拉满：${t.width} / ${t.box}`); near(t.left, t.right, 1.5, '居中') }
  near(wide.width, wide.box, 1.5, '长文字占满'); near(group.width, group.box, 1.5, '分组名长的占满')
  for (const t of seen) assert(!t.scrolls, '不横滚')
  // 什么都没写的表和以前一样：占满一栏，标题居中，不对小数点
  near(mid.width, mid.box, 1.5, '没写就占满'); const loose = mid.rows.slice(2).map((r) => r.cells[2].dot); assert(Math.max(...loose) - Math.min(...loose) > 3, '没写不对小数点')
  // 分组标题
  assert(left.rows[1].cells[0].gaps[0] < 12, '靠左：' + left.rows[1].cells[0].gaps); assert(left.rows[1].cells[0].gaps[1] > 20)
  near(...mid.rows[1].cells[0].gaps, 8, '没写照旧居中')
  // 表头单独对齐
  near(...wide.rows[0].cells[1].gaps, 2, '表头居中'); assert(wide.rows[2].cells[1].gaps[0] < 14 && wide.rows[2].cells[1].gaps[1] > 50, '正文靠左')
  // 小数点：同一列差不到 1.5 像素；整数的格子不动
  const dots = left.rows.slice(2).map((r) => r.cells[2].dot)
  assert(Math.max(...dots) - Math.min(...dots) < 1.5, '小数点对齐：' + dots)
  near(...left.rows[3].cells[1].gaps, 1.5, '整数居中')
  assert.equal(left.rows[3].cells[2].text, '−10.145*** (0.041)', '字不变')
  assert.deepEqual(errors, [])
  console.log('表格版式通过')
} catch (e) {
  await page.screenshot({ path: join(shots, 'table-look-failed.png') }).catch(() => {})
  console.error('截图在', shots); throw e
} finally { await app.close() }
