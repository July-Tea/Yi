// 端到端：原文页点进一段编辑时，字体、字号、行距与渲染后一致，版面不跳；表格、公式、整段 HTML 显示源码但字号不突变。
import { launch as launchApp } from './launch.mjs'
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import assert from 'node:assert/strict'

const B = [
  '# A paper about networks',
  'Plain paragraph with enough words to wrap over several lines in the narrow column beside the page, so any change of font, size or line height would show up as a different height here.',
  '## 第二节 方法与数据',
  '这一段是中文正文，夹着 English words 和 2024 这样的数字，需要足够长才能折成好几行，用来确认点击进入编辑以后字体、字号和行距都没有变化。',
  'Mixed **bold words**, *italic*, `code` and $x_1 + y_{2}$ with $5 and $6 prices.',
  'Authors<sup>1</sup> wrote H<sub>2</sub>O and a <a href="https://example.org">link</a> here.',
  '- first item\n- second item\n- third item',
  '> A quoted sentence that is long enough to wrap onto the second line of this rather narrow column.',
  '| Name | Value |\n|---|---|\n| a<br>b | 1 |',
  '$$\nE = mc^2\n$$',
  '<div><p>Block html</p></div>',
  '### Third level heading',
  '[^1]: A small footnote at the end.'
]
const PROSE = [0, 1, 2, 3, 11, 12]
const RAW = [9, 10]
const data = mkdtempSync(join(tmpdir(), 'yi-inline-'))
const folder = join(data, 'lib', 'doc1')
mkdirSync(folder, { recursive: true })
copyFileSync(new URL('./fixtures/sample.pdf', import.meta.url), join(folder, '00_original.pdf'))
writeFileSync(join(folder, 'document.json'), JSON.stringify({ title: 'Inline probe', stage: 'ready' }))
const text = B.join('\n\n') + '\n'
writeFileSync(join(folder, 'in.md'), text)
writeFileSync(join(data, '.env'), 'LIBRARY_DIR=' + JSON.stringify(join(data, 'lib')) + '\n')

// PART=1 衬线、2 无衬线放大、3 表格；不给就全跑。一份跑得太久会被系统收掉
const part = process.env.PART
const runs = (n) => !part || part === n

const app = await launchApp(data)
const page = await app.firstWindow()
const errors = []
page.on('pageerror', (e) => errors.push(e.message))
try {
  await page.getByText('Inline probe', { exact: true }).click()
  await page.getByRole('tab', { name: '原文' }).click()
  await page.waitForSelector('.yi-inline [data-block]')
  const look = (i) => page.locator(`.yi-inline [data-block="${i}"]`).evaluate((el) => {
    const editor = el.querySelector('.cm-content')
    const text = editor?.querySelector('.cm-line') ?? el.querySelector('.reading :is(h1,h2,h3,p)') ?? el.querySelector('.reading')
    const s = getComputedStyle(text)
    return { editing: !!editor, h: el.getBoundingClientRect().height, font: s.fontFamily, size: parseFloat(s.fontSize), leading: parseFloat(s.lineHeight) }
  })
  const check = async (name) => {
    const rows = []
    for (const i of B.keys()) {
      if (i === 8) { rows.push(null); continue } // 表格只编辑一格，见下
      const block = page.locator(`.yi-inline [data-block="${i}"]`)
      await block.scrollIntoViewIfNeeded()
      const before = await look(i)
      await block.click({ position: { x: 14, y: 14 } })
      await block.locator('.cm-content').waitFor()
      const after = await look(i)
      rows.push({ i, before, after })
      if (name === 'serif' || i === 4) await block.screenshot({ path: join(data, `${name}-${i}.png`) })
      await page.keyboard.press('Escape')
      await block.locator('.cm-content').waitFor({ state: 'detached' })
    }
    console.log(name, rows.filter(Boolean).map(({ i, before, after }) => `${i}: ${before.h.toFixed(1)}→${after.h.toFixed(1)} ${before.size}→${after.size}`).join('\n  '))
    for (const { i, before, after } of rows.filter(Boolean)) {
      if (PROSE.includes(i)) assert.deepEqual([after.font, after.size, after.leading], [before.font, before.size, before.leading], `${name} 第 ${i} 段排版应一致`)
      if ([1, 3, 6, 7].includes(i)) assert(Math.abs(after.h - before.h) < 1, `${name} 第 ${i} 段高度不能变：${before.h}→${after.h}`)
    }
    const body = rows[1].before.size
    for (const i of RAW) assert(rows[i].after.size >= body * 0.85, `源码字号应跟着正文：${rows[i].after.size}`)
  }
  if (runs('1')) {
  await check('serif')
  await page.locator('.yi-inline [data-block="4"]').click({ position: { x: 14, y: 14 } })
  await page.waitForSelector('.yi-inline .cm-content')
  await page.waitForTimeout(300)
  await page.screenshot({ path: join(data, 'page.png') })
  // 公式里的下划线不当成斜体，$ 是次要灰；价格里的 $ 不受影响
  const tint = await page.evaluate(() => {
    const line = document.querySelector('.yi-inline .cm-line')
    const grey = [...line.querySelectorAll('span')].filter((s) => s.textContent === '$').length
    return { grey, italic: [...line.querySelectorAll('span')].filter((s) => getComputedStyle(s).fontStyle === 'italic').map((s) => s.textContent).join('') }
  })
  assert.equal(tint.grey, 2)
  assert.equal(tint.italic, '*italic*')
  await page.keyboard.press('Escape')
  }
  if (runs('2')) {
  // 换字体、放大字号后同样一致
  await page.evaluate(() => localStorage.setItem('yi.reading', JSON.stringify({ font: 'sans', size: 20, leading: 'loose' })))
  await page.reload()
  await page.getByText('Inline probe', { exact: true }).click()
  await page.getByRole('tab', { name: '原文' }).click()
  await page.waitForSelector('.yi-inline [data-block]')
  await check('sans')
  assert.equal(readFileSync(join(folder, 'in.md'), 'utf8'), text, '只是点进点出，内容一个字都不能变')

  }
  if (runs('3')) {
  // ── 表格：只编辑一格，表格保持原样 ──
  const MD = '| Name | Value | Formula |\n|---|--:|---|\n| first<br>line | 1 | $x^2$ |\n| **bold** | 22 |  |'
  const HTML = '<table>\n<tr><th colspan="2">Merged head</th></tr>\n<tr><td>left</td><td>right <b>b</b></td></tr>\n</table>'
  const folder2 = join(data, 'lib', 'doc2')
  mkdirSync(folder2, { recursive: true })
  copyFileSync(new URL('./fixtures/sample.pdf', import.meta.url), join(folder2, '00_original.pdf'))
  writeFileSync(join(folder2, 'document.json'), JSON.stringify({ title: 'Table probe', stage: 'ready' }))
  const doc = ['Before table.', MD, 'Between tables.', HTML, 'After table.']
  writeFileSync(join(folder2, 'in.md'), doc.join('\n\n') + '\n')
  const file = () => readFileSync(join(folder2, 'in.md'), 'utf8')
  const saved = async (parts, why) => {
    const want = parts.join('\n\n') + '\n'
    for (let t = 0; t < 40 && file() !== want; t++) await page.waitForTimeout(100)
    assert.equal(file(), want, why)
  }
  await page.evaluate(() => localStorage.removeItem('yi.reading'))
  await page.reload()
  await page.getByText('Table probe', { exact: true }).click()
  await page.getByRole('tab', { name: '原文' }).click()
  const cells = (b) => page.locator(`.yi-inline [data-block="${b}"] .reading :is(td, th)`)
  const editor = page.locator('.yi-cell')
  const press = async (...keys) => { for (const k of keys) await page.keyboard.press(k); await page.waitForTimeout(80) }
  const boxes = (b) => cells(b).evaluateAll((l) => l.map((c) => { const r = c.getBoundingClientRect(); return [r.x, r.y, r.width, r.height].map(Math.round) }))
  await cells(1).nth(4).waitFor()
  await page.waitForTimeout(500)

  const was = await boxes(1)
  await cells(1).nth(4).click()
  await editor.waitFor()
  await page.waitForTimeout(200)
  assert.equal(await page.locator('.yi-inline .cm-content').count(), 0, '不展开源码')
  const now = await boxes(1)
  was.forEach((r, i) => r.forEach((v, k) => assert(Math.abs(v - now[i][k]) <= 2, `第 ${i} 格不能动：${r} → ${now[i]}`)))
  assert.equal(await page.locator('.yi-inline [data-block="1"] .katex').count(), 1, '其余格子照常渲染')
  await page.screenshot({ path: join(data, 'cell.png') })
  await press('Meta+a'); await page.keyboard.type('4|2')
  const md = (from, to) => MD.replace(from, to)
  await saved([doc[0], md('| 1 |', '| 4\\|2 |'), ...doc.slice(2)], '只改这一格，竖线转义')
  await press('Meta+z'); await saved(doc, '⌘Z 撤销')
  assert.equal(await editor.count(), 1, '撤销后仍停在这一格')
  assert.equal(await editor.innerText(), '1')

  // 换行就是 <br>；Tab、Enter、方向键在格子间走
  await press('Shift+Tab'); assert.equal((await editor.innerText()).trim(), 'first\nline')
  await press('Meta+ArrowDown', 'Shift+Enter'); await page.keyboard.type('more')
  await saved([doc[0], md('first<br>line', 'first<br>line<br>more'), ...doc.slice(2)], '⇧Enter 换行')
  await press('Meta+z', 'Meta+z', 'Meta+z'); await saved(doc, '撤销换行')
  await press('Escape'); assert.equal(await editor.count(), 0)
  await cells(1).nth(6).click(); await editor.waitFor()
  assert.equal(await editor.innerText(), '**bold**', '格内标记可见')
  await press('Tab', 'Tab'); assert.equal((await editor.innerText()).trim(), '')
  await page.keyboard.type('new'); await saved([doc[0], md('22 |  |', '22 | new |'), ...doc.slice(2)], '空格子能填')
  await press('Meta+z'); await saved(doc, '撤销填空')
  await press('ArrowUp'); assert.equal(await editor.innerText(), '$x^2$')
  await press('Enter', 'Enter'); await page.waitForSelector('.yi-inline .cm-content')
  assert.equal(await page.locator('.yi-inline .cm-content').innerText(), 'Between tables.', '走出表格到下一段')
  await press('ArrowDown'); assert.equal(await editor.innerText(), 'Merged head', '方向键走进下一张表')

  // HTML 表格
  await press('Enter'); assert.equal(await editor.innerText(), 'left')
  await press('Meta+a'); await page.keyboard.type('a</td>b')
  await saved([...doc.slice(0, 3), HTML.replace('left', 'a&lt;/td>b'), doc[4]], 'HTML 表格只改这一格')
  await press('Meta+z'); await saved(doc, '撤销 HTML')
  // 中文输入法：打拼音时不写入，选定后才写
  const cdp = await page.context().newCDPSession(page)
  await press('Meta+a')
  await cdp.send('Input.imeSetComposition', { text: 'zhong', selectionStart: 5, selectionEnd: 5 })
  await page.waitForTimeout(700); assert(!file().includes('zhong'), '拼音不能写进稿子')
  await cdp.send('Input.insertText', { text: '中' })
  await saved([...doc.slice(0, 3), HTML.replace('left', '中'), doc[4]], '输入法')
  await press('Meta+z'); await saved(doc, '撤销输入法')

  // 右键：仍能改整张表的源码
  await press('Escape')
  await cells(1).nth(0).click({ button: 'right' })
  await page.getByRole('menuitem', { name: '编辑表格源码' }).click()
  await page.waitForSelector('.yi-inline .cm-content')
  assert((await page.locator('.yi-inline .cm-content').innerText()).startsWith('| Name'))
  await press('Escape')
  // 从格子里拖到别的段：照旧跨段选择
  await cells(1).nth(0).click(); await editor.waitFor()
  const a = await editor.boundingBox(), z = await page.locator('.yi-inline [data-block="4"]').boundingBox()
  await page.mouse.move(a.x + 4, a.y + 6); await page.mouse.down(); await page.mouse.move(z.x + 60, z.y + z.height / 2, { steps: 8 }); await page.mouse.up()
  await page.waitForTimeout(200)
  assert((await page.locator('textarea[data-selection]').inputValue()).includes('Between tables.'))
  assert.equal(await editor.count(), 0)
  await press('Escape'); await saved(doc, '全程没有误改')
  }
  assert.deepEqual(errors, [])
  console.log('原文页就地编辑通过', data)
} catch (e) {
  await page.screenshot({ path: join(data, 'failed.png') }).catch(() => {})
  console.error('现场', data)
  throw e
} finally {
  await app.close()
}
