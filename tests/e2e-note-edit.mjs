// 端到端：笔记里的图片、公式、表格照预览的样子显示，就地改；源码只动改到的那几个字。插入、粘贴、右键菜单、复制与导出。
import { launch } from './launch.mjs'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import assert from 'node:assert/strict'

const data = mkdtempSync(join(tmpdir(), 'yi-note-edit-'))
const shots = process.env.SHOTS ?? data
const folder = join(data, 'lib', 'doc1')
mkdirSync(join(folder, 'assets'), { recursive: true })
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='
const svg = (c) => `<svg xmlns="http://www.w3.org/2000/svg" width="400" height="200"><rect width="400" height="200" fill="${c}"/></svg>`
writeFileSync(join(folder, 'assets', 'a.svg'), svg('#8ab'))
writeFileSync(join(folder, 'assets', 'b.svg'), svg('#ba8'))
writeFileSync(join(folder, 'in.md'), '# Probe\n\nSome text.\n')
writeFileSync(join(folder, 'document.json'), JSON.stringify({ title: 'Probe', stage: 'ready', updated: new Date().toISOString() }))
const TABLE = '| 变量 | N |  系数 |\n|:---|--:|---|\n| $x_1$ | 12 | a\\|b |\n| 年龄 |  34 | 0.5 |\n<!-- table: lines=grid -->'
const START = ['## 图', '![图一](assets/a.svg)\n<!-- image: width=50% -->', '文字里的 ![小图](assets/b.svg) 和 $E=mc^2$。', '$$\na_1\n+ b\n\n= c\n$$', TABLE, '<!-- columns: 1 1 -->\n\n![](assets/a.svg)\n\n<!-- column -->\n\n![](assets/b.svg)\n\n<!-- /columns -->', '图 1：说明文字\n<!-- caption: align=center -->', '结尾*一句*。'].join('\n\n') + '\n'
mkdirSync(join(data, 'lib', 'doc2'))
writeFileSync(join(data, 'lib', 'doc2', 'in.md'), '# Second\n\nWords here.\n')
writeFileSync(join(data, 'lib', 'doc2', 'document.json'), JSON.stringify({ title: 'Second', stage: 'ready', updated: '2026-01-01T00:00:00.000Z' }))
writeFileSync(join(data, 'lib', 'doc2', 'annotations.json'), JSON.stringify([{ id: 'm', side: 'source', color: 'green', quote: 'Words', prefix: '', suffix: ' here', pos: 0.5, by: 'me', at: new Date().toISOString(), comments: [] }]))
const file = join(folder, 'yi-notes.md')
writeFileSync(file, START)

const app = await launch(data, { LIBRARY_DIR: join(data, 'lib') })
const page = await app.firstWindow()
// 有人正在用这台电脑时，真的鼠标扫过窗口会打断拖动：只认测试自己发的
await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setIgnoreMouseEvents(true))
page.setDefaultTimeout(6000)
const errors = []
page.on('pageerror', (e) => errors.push(e.message))
page.on('console', (m) => m.type() === 'error' && errors.push(m.text()))
const wait = (n) => page.waitForTimeout(n)
const read = () => readFileSync(file, 'utf8')
const until = async (what, test) => { for (let i = 0; i < 100; i++) { if (await test()) return; await wait(50) } throw new Error('等不到：' + what + '\n' + read()) }
const same = (what, want) => until(what, () => read() === want).catch((e) => { console.error('应为：\n' + want); throw e })
const shot = (name) => page.screenshot({ path: join(shots, `note-${name}.png`) })
const notes = page.locator('[data-note-page]')
const block = notes.locator('.yi-note-block')
const cell = notes.locator('.yi-cell')
const td = (n) => notes.locator(`.yi-table [data-cell="${n}"]`)
const menu = async (target, name) => { await target.click({ button: 'right' }); if (name) await page.getByRole('menuitem', { name, exact: true }).click(); await wait(120) }
let now = START
const edit = async (what, from, to) => { assert(now.includes(from), what); now = now.replace(from, () => to); await same(what, now) }
try {
  await page.locator('[data-doc="doc1"] button').first().click()
  await page.keyboard.press('Meta+Shift+KeyN')
  await block.first().waitFor(); await wait(600)
  await page.evaluate(() => { navigator.clipboard.writeText = async (t) => { window.copied = t } })

  // ── 照预览的样子显示 ──
  assert.equal(await block.count(), 5, '图、公式、表格、并排、题注')
  const sized = await block.first().locator('img').evaluate((i) => i.getBoundingClientRect().width / i.closest('.reading').getBoundingClientRect().width)
  assert(Math.abs(sized - 0.5) < 0.02, '图片大小照写的来：' + sized)
  assert.equal(await notes.locator('.yi-note-pic').count(), 1, '文字里的图')
  assert.equal(await notes.locator('.katex-display').count(), 1, '里面像列表、有空行的公式也是一整个')
  assert.equal(await notes.locator('.yi-columns img').count(), 2, '并排的图')
  assert(!(await notes.locator('.cm-content').innerText()).includes('<!--'), '注释不露出来')
  assert.deepEqual(await notes.getByRole('button').evaluateAll((l) => l.map((b) => b.getAttribute('aria-label') ?? b.textContent)), ['打开目录', '发给 AI'])
  for (const name of ['历史版本', '导出笔记', '铺满', '笔记目录']) assert.equal(await page.getByRole('button', { name, exact: true }).count(), 1, '页签那一排有' + name)
  await shot('shown')

  // ── 表格：点哪格改哪格 ──
  await td(4).click(); await cell.waitFor()
  assert.equal(await cell.innerText(), '12')
  await page.keyboard.press('Meta+ArrowRight'); await page.keyboard.type('00', { delay: 30 })
  await edit('只改这一格', '| 12 |', '| 1200 |')
  assert.equal(await cell.innerText(), '1200', '改的时候不丢焦点'); await shot('cell')
  await page.keyboard.press('Tab'); await page.keyboard.press('Meta+a'); await page.keyboard.type('c|d')
  await edit('竖线自动转义', 'a\\|b', 'c\\|d')
  await page.keyboard.press('Enter'); await until('回车到下一行', async () => (await cell.innerText()) === '0.5')
  await page.keyboard.press('Tab'); await until('加了一行', () => read().includes('| 0.5 |\n|  |  |  |\n<!-- table'))
  await cell.waitFor(); await page.keyboard.type('新行')
  await edit('末格按 Tab 加一行，接着写', '| 0.5 |\n', '| 0.5 |\n| 新行 |  |  |\n')
  // 撤销：和笔记共用一份
  await page.keyboard.press('Meta+z'); await until('撤掉打的字', () => !read().includes('新行'))
  await page.keyboard.press('Meta+z'); now = now.replace('| 新行 |  |  |\n', ''); await same('撤掉那一行', now)
  await page.keyboard.press('Escape'); await cell.waitFor({ state: 'detached' })
  // 右键：加列、合并
  await menu(td(1), '在右边加一列')
  now = now.replace(TABLE.replace('12', '1200').replace('a\\|b', 'c\\|d'), '| 变量 | N |  | 系数 |\n| :--- | --: | --- | --- |\n| $x_1$ | 1200 |  | c\\|d |\n| 年龄 | 34 |  | 0.5 |\n<!-- table: lines=grid -->'); await same('加一列，别处不动', now)
  await menu(td(1)); await shot('menu'); await page.getByRole('menuitem', { name: '与右边的格子合并' }).click()
  await edit('合并只写在注释里', '<!-- table: lines=grid -->', '<!-- table: merge=B1:C1 lines=grid -->')
  assert.equal(await notes.locator('.yi-table th[colspan="2"]').count(), 1)

  // ── 图片：拖边改大小，点开放大 ──
  const pic = block.first().locator('img')
  await pic.scrollIntoViewIfNeeded(); await pic.hover()
  const handle = await block.first().locator('[data-edge="1"]').boundingBox()
  await page.mouse.move(handle.x + 6, handle.y + 10); await page.mouse.down(); await page.mouse.move(handle.x + 40, handle.y + 10, { steps: 4 }); await shot('resize'); await page.mouse.up()
  await until('写进大小', () => /!\[图一\]\(assets\/a\.svg\)\n<!-- image: width=(?:5[5-9]|6\d|7\d)% -->/.test(read()))
  now = now.replace('width=50%', /width=\d+%/.exec(read())[0]); await same('只改了那个数', now)
  await menu(pic, '恢复图片大小'); await edit('去掉大小', /\n<!-- image: width=\d+% -->/.exec(now)[0], '')
  await pic.click(); await page.getByRole('dialog', { name: '查看图片' }).waitFor(); await page.keyboard.press('Escape'); await wait(250)

  // ── 公式：点一下改源码，底下跟着变 ──
  await notes.locator('.yi-note-block .katex-display').click()
  await notes.locator('.yi-note-peek .katex-display').waitFor()
  await page.keyboard.type('z+'); await edit('从 $$ 后面开始改', '$$\na_1', '$$\nz+a_1')
  assert((await notes.locator('.yi-note-peek annotation').textContent()).includes('z+a_1')); await shot('math')
  await notes.locator('.cm-line .katex-html .mord').first().click(); await notes.locator('.yi-note-tip .katex').waitFor(); await shot('inline-math')
  const opened = read()

  // ── 插入：放在光标那段后面 ──
  await notes.locator('.cm-line', { hasText: '结尾' }).click()
  const insert = (name, on) => menu(notes.locator('.cm-line', { hasText: on }).last(), name)
  await insert('插入表格', '结尾'); await cell.waitFor(); await page.keyboard.type('甲'); await page.keyboard.press('Tab'); await page.keyboard.type('乙')
  const added = '| 甲 | 乙 |  |\n| --- | --- | --- |\n|  |  |  |\n|  |  |  |'
  await until('插入表格', () => read() === opened.trimEnd() + '\n\n' + added + '\n')
  assert((await notes.locator('.yi-table').last().locator('tr').last().boundingBox()).height > 20, '空的一行也有正常的高度')
  // 点表格下面的空白：另起一行接着写
  const sheet = await notes.locator('[data-note-sheet]').boundingBox()
  await notes.locator('.overflow-auto').first().evaluate((e) => { e.scrollTop = e.scrollHeight }); await wait(150)
  const last = await block.last().boundingBox()
  await page.mouse.click(sheet.x + sheet.width / 2, last.y + last.height + 25); await page.keyboard.type('后话')
  await until('表格下面接着写', () => read().trimEnd().endsWith(added + '\n\n后话'))
  await insert('插入公式', '后话'); await page.getByRole('menu').waitFor({ state: 'detached' }); await until('光标在公式里', () => page.evaluate(() => document.activeElement.classList.contains('cm-content')))
  await page.keyboard.type('\\frac{a}{b}')
  await until('插入公式', () => read().trimEnd().endsWith('后话\n\n$$\n\\frac{a}{b}\n$$'))

  // ── 贴图：存成新文件，只写相对路径；从预览复制来的指回原图；路径、表格也认 ──
  const paste = (items, png) => page.evaluate(([items, png]) => {
    const d = new DataTransfer()
    for (const [type, text] of Object.entries(items)) d.setData(type, text)
    if (png) d.items.add(new File([Uint8Array.from(atob(png), (c) => c.charCodeAt(0))], 'x.png', { type: 'image/png' }))
    document.querySelector('[data-note-page] .cm-content').dispatchEvent(new ClipboardEvent('paste', { clipboardData: d, bubbles: true, cancelable: true }))
  }, [items, png])
  await page.keyboard.press('Meta+ArrowDown')
  await paste({}, PNG); await until('存成新图', () => read().includes('![](assets/note-1.png)') && existsSync(join(folder, 'assets', 'note-1.png')))
  assert.equal(readFileSync(join(folder, 'assets', 'note-1.png')).toString('base64'), PNG)
  await paste({}, PNG); await until('不覆盖已有的', () => read().includes('![](assets/note-1.png)\n\n![](assets/note-2.png)'))
  await paste({ 'text/html': '<img src="yi-asset://doc/doc1/assets/b.svg?v=1">' }, PNG); await until('指回原图', () => read().trimEnd().endsWith('![](assets/b.svg)'))
  assert(!existsSync(join(folder, 'assets', 'note-3.png')))
  await paste({ 'text/plain': 'a\tb\n1\t2', 'text/html': '<table><tr><td>a</td><td>b</td></tr><tr><td>1</td><td>2</td></tr></table>' }); await until('贴表格', () => read().includes('| a | b |\n| --- | --- |\n| 1 | 2 |'))
  await paste({}, btoa('not an image')); await page.getByText('这张图片没放进来').waitFor()
  // 拖进来：字上放在那一段后面，空白处放末尾
  const drop = (selector) => page.evaluate(([selector, png]) => {
    const el = document.querySelector(selector); const r = el.getBoundingClientRect()
    const d = new DataTransfer(); d.items.add(new File([Uint8Array.from(atob(png), (c) => c.charCodeAt(0))], 'x.png', { type: 'image/png' }))
    for (const type of ['dragenter', 'dragover', 'drop']) el.dispatchEvent(new DragEvent(type, { dataTransfer: d, bubbles: true, cancelable: true, clientX: r.left + 20, clientY: r.top + 8 }))
  }, [selector, PNG])
  await drop('[data-note-page] .yi-note-h2'); await until('拖到标题上', () => read().startsWith('## 图\n\n![](assets/note-3.png)\n'))
  await drop('[data-note-page]'); await until('拖到空白处', () => read().trimEnd().endsWith('![](assets/note-4.png)'))
  await wait(300); await shot('inserted')
  assert.deepEqual((await page.locator('[data-sonner-toast]').allInnerTexts()).map((t) => t.split('\n')[0]), ['这张图片没放进来'])

  // 输入法：紧挨着表格的空行里拼字，不能变成表格的一行，也不能断了拼字
  await page.keyboard.press('Meta+ArrowDown')
  await paste({ 'text/plain': '| p | q |\n|---|---|\n| 7 | 8 |\n' }); await until('贴了表格源码', () => read().endsWith('| 7 | 8 |\n'))
  const cdp = await page.context().newCDPSession(page)
  await cdp.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'Process', code: 'KeyN', windowsVirtualKeyCode: 229 })
  await cdp.send('Input.imeSetComposition', { text: 'ni', selectionStart: 2, selectionEnd: 2 }); await wait(80)
  await cdp.send('Input.imeSetComposition', { text: 'ni hao', selectionStart: 6, selectionEnd: 6 }); await wait(80)
  await cdp.send('Input.insertText', { text: '你好' })
  await until('拼好的字另起一段', () => read().trimEnd().endsWith('| 7 | 8 |\n\n你好'))

  // ── 复制和导出在同一个按钮里 ──
  assert.equal(await notes.getByRole('button', { name: '复制笔记' }).count(), 0)
  await page.getByRole('button', { name: '导出笔记', exact: true }).click(); await wait(200); await shot('export'); await page.getByRole('menuitem', { name: '复制 Markdown' }).click()
  await until('复制带完整路径', async () => (await page.evaluate(() => window.copied ?? '')).includes(folder + '/assets/note-1.png'))
  await page.getByRole('menu').waitFor({ state: 'detached' })
  const to = join(data, 'out.md')
  await app.evaluate(({ dialog }, to) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath: to }) }, to)
  await page.getByRole('button', { name: '导出笔记', exact: true }).click(); await page.getByRole('menuitem', { name: '导出 Markdown…' }).click()
  await until('写出文件和图片', () => existsSync(to) && existsSync(join(data, 'out.assets', 'note-1.png')) && existsSync(join(data, 'out.assets', 'a.svg')))
  assert(readFileSync(to, 'utf8').includes('![](out.assets/note-1.png)'))
  // ── 空笔记：有批注也没有别的按钮；空白处右键能插入 ──
  await page.locator('[data-doc="doc2"] button').first().click(); await until('空笔记', async () => (await notes.locator('.cm-content').innerText()).trim() === '开始写'); await wait(300)
  assert.deepEqual(await notes.getByRole('button').evaluateAll((l) => l.map((b) => b.getAttribute('aria-label') ?? b.textContent)), ['发给 AI']); assert.equal(await page.getByRole('button', { name: '铺满', exact: true }).count(), 1); await shot('empty')
  const blank = await notes.locator('[data-note-sheet]').boundingBox()
  await page.mouse.click(blank.x + 80, blank.y + 200, { button: 'right' }); await page.getByRole('menuitem', { name: '插入表格' }).click(); await cell.waitFor(); await page.keyboard.type('空')
  await until('插进空笔记', () => existsSync(join(data, 'lib', 'doc2', 'yi-notes.md')) && readFileSync(join(data, 'lib', 'doc2', 'yi-notes.md'), 'utf8').startsWith('| 空 |'))
  assert(!/后话|frac/.test(readFileSync(join(data, 'logs', 'main.log'), 'utf8')), '笔记内容不进日志')
  assert.deepEqual(errors, [])
  console.log('通过')
} catch (e) { await shot('failed').catch(() => {}); console.error('现场 ' + shots, errors); throw e } finally { await app.close().catch(() => {}) }
