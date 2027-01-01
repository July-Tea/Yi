// 端到端：跨段选择、全选、键盘与输入法、剪贴板、段首段尾合并，逐页面验证。不需要任何模型服务。
import { launch as launchApp } from './launch.mjs'
import { createHash } from 'node:crypto'
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import assert from 'node:assert/strict'

const data = mkdtempSync(join(tmpdir(), 'yi-sel-'))
const lib = join(data, 'lib')
const folder = join(lib, 'doc1')
mkdirSync(folder, { recursive: true })
const B = ['# Title one', 'Second paragraph has **bold** words.', 'Third paragraph is here.', 'Fourth paragraph ends.', '[^1]: A footnote.', 'Sixth paragraph tail.']
const doc = (...blocks) => blocks.join('\n\n') + '\n'
const ORIGINAL = doc(...B)
const hash = (s) => createHash('sha256').update(s).digest('hex').slice(0, 16)
writeFileSync(join(folder, 'in.md'), ORIGINAL)
writeFileSync(join(folder, 'document.json'), JSON.stringify({ title: 'Probe', stage: 'ready', updated: new Date().toISOString() }))
writeFileSync(join(folder, 'in.yi.json'), JSON.stringify({ language: '简体中文', model: 'm', total: 6, entries: B.map((b, i) => ({ hash: hash(b), text: `译文${i + 1}`, manual: true })) }))
copyFileSync(new URL('./fixtures/sample.pdf', import.meta.url), join(folder, '00_original.pdf'))
writeFileSync(join(data, '.env'), `LIBRARY_DIR="${lib}"\n`)

const app = await launchApp(data)
const page = await app.firstWindow()
const errors = []
page.on('pageerror', (e) => errors.push(e.message))
const cdp = await page.context().newCDPSession(page)

// 记下最后一次操作的时刻：离它够久，自动保存就已落盘，不必再等
let lastInput = Date.now()
for (const [device, names] of [[page.keyboard, ['press', 'type', 'down', 'up', 'insertText']], [page.mouse, ['down', 'up', 'click']]])
  for (const name of names) {
    const original = device[name].bind(device)
    device[name] = async (...args) => { try { return await original(...args) } finally { lastInput = Date.now() } }
  }
const wait = (n = 150) => page.waitForTimeout(n)
const file = () => readFileSync(join(folder, 'in.md'), 'utf8')
const saved = () => wait(1100)
const press = async (...keys) => { for (const k of keys) { await page.keyboard.press(k); await wait(60) } await wait() }
const picked = () => page.evaluate(() => document.querySelector('textarea[data-selection]')?.value ?? '')
const painted = () => page.evaluate(() => [...(CSS.highlights.get('yi-select') ?? [])].map((r) => r.toString()))
const native = () => page.evaluate(() => window.getSelection().toString())
const editors = () => page.locator('.yi-row-cm').count()
const editorText = () => page.locator('.yi-row-cm .cm-content').innerText()
const clipboard = (text) => app.evaluate(({ clipboard }, t) => (t === undefined ? clipboard.readText() : clipboard.writeText(t)), text)
const pre = (n) => page.locator(`pre[data-pre="${n}"]`)

async function open(tab, content = ORIGINAL) {
  await wait(Math.max(0, 900 - (Date.now() - lastInput))) // 上一项的自动保存先落盘，免得盖掉这次写入的内容
  writeFileSync(join(folder, 'in.md'), content)
  await page.reload()
  await page.click('[data-sidebar="menu-button"]:has-text("Probe")')
  await page.click(`role=tab[name="${tab}"]`)
  await page.waitForSelector(tab === '编辑' ? (content ? '[data-src]' : 'text=文档是空的') : tab === '原文' ? '.yi-inline [data-block]' : tab === '预览' ? '.reading' : 'section.grid, [data-col="b"] [data-unit]')
  await wait(500)
}
/** 第 n 段第 off 个字符前的屏幕坐标。 */
const charPoint = (n, off) => page.evaluate(([n, off]) => {
  const node = document.querySelector(`pre[data-pre="${n}"]`).firstChild
  const r = document.createRange()
  const last = off >= node.textContent.length
  r.setStart(node, last ? off - 1 : off)
  r.setEnd(node, last ? off : off + 1)
  const b = r.getBoundingClientRect()
  return { x: last ? b.right - 0.5 : b.left + 0.5, y: b.top + b.height / 2 }
}, [n, off])
async function dragPoints(a, b) {
  await page.mouse.move(a.x, a.y)
  await page.mouse.down()
  await page.mouse.move(b.x, b.y, { steps: 12 })
  await page.mouse.up()
  await wait(250)
}
const drag = async (r1, o1, r2, o2) => dragPoints(await charPoint(r1, o1), await charPoint(r2, o2))
/** 标准选区：第 2 段 "paragraph…" 到第 3 段 "Third"。 */
const SPAN = 'paragraph has **bold** words.\n\nThird'
const makeSpan = async () => { await drag(1, 7, 2, 5); assert.equal(await picked(), SPAN) }
const replaced = (insert) => doc(B[0], `Second ${insert}${B[2].slice(5)}`, ...B.slice(3))
let count = 0
// SHARD=2/3 只跑第 2 片。会读写系统剪贴板的项都归第 1 片，几片同时跑也不会互相覆盖；CLIP=1/4 把第 1 片再切开，这几份要一个接一个跑
const [shard, shards] = (process.env.SHARD ?? '1/1').split('/').map(Number)
const [clip, clips] = (process.env.CLIP ?? '1/1').split('/').map(Number)
let turn = 0
let pasted = 0
const mine = (fn) => shards === 1 || (/clipboard|Meta\+[cxv]'/.test(fn.toString()) ? shard === 1 && (pasted++ % clips) + 1 === clip : (turn++ % (shards - 1)) + 2 === shard)
async function test(name, fn) {
  if (!mine(fn)) return
  try {
    await fn()
    assert.deepEqual(errors, [], '页面报错')
    count++
    console.log('  ✓', name)
  } catch (e) {
    console.log('  ✗', name)
    await page.screenshot({ path: join(data, 'failed.png') })
    console.log('截图', join(data, 'failed.png'))
    await app.close()
    throw e
  }
}

// ───────────────────────── 编辑页 ─────────────────────────
await test('拖选跨段：高亮与取到的文字一致，只在源码栏', async () => {
  await open('编辑')
  await makeSpan()
  assert.deepEqual(await painted(), ['paragraph has **bold** words.', 'Third'])
  assert.equal(await editors(), 0)
})
await test('反向拖选结果相同', async () => {
  await open('编辑')
  await drag(2, 5, 1, 7)
  assert.equal(await picked(), SPAN)
})
await test('拖进右侧预览栏、段号栏、页面下方空白都不出错', async () => {
  await open('编辑')
  const from = await charPoint(1, 0)
  await dragPoints(from, { x: 1200, y: (await charPoint(2, 0)).y })
  assert.equal(await picked(), `${B[1]}\n\n${B[2]}`)
  await page.mouse.click(1200, 760); await wait()
  await dragPoints(await charPoint(1, 0), { x: 700, y: 780 })
  assert.ok((await picked()).endsWith(B[5]), await picked())
})
await test('无关按键不改正文、不丢选区', async () => {
  await open('编辑')
  await makeSpan()
  for (const key of ['Shift', 'CapsLock', 'Tab', 'Shift+Tab', 'PageDown', 'PageUp', 'F5', 'Alt', 'Meta', 'Control+a']) {
    await press(key)
    if (key === 'Control+a') break
    assert.equal(await picked(), SPAN, key)
  }
  await saved()
  assert.equal(file(), ORIGINAL)
})
for (const [key, insert] of [['Backspace', ''], ['Delete', ''], ['x', 'x'], ['Enter', '\n'], ['Alt+Backspace', ''], ['Meta+Backspace', '']]) {
  await test(`选区上按 ${key}：替换选中内容，⌘Z 复原，⇧⌘Z 重做`, async () => {
    await open('编辑')
    await makeSpan()
    await press(key)
    await saved()
    assert.equal(file(), replaced(insert))
    assert.equal(await editors(), 1, '光标应落在合并后的段落')
    await press('Meta+z'); await saved()
    assert.equal(file(), ORIGINAL)
    await press('Meta+Shift+z'); await saved()
    assert.equal(file(), replaced(insert))
  })
}
await test('替换后继续打字接在插入处', async () => {
  await open('编辑')
  await makeSpan()
  await page.keyboard.type('ABC', { delay: 80 }); await saved()
  assert.equal(file(), replaced('ABC'))
})
await test('中文输入法：拼音不会漏进正文，上屏后替换选区', async () => {
  await open('编辑')
  await makeSpan()
  await cdp.send('Input.imeSetComposition', { text: 'zhong', selectionStart: 5, selectionEnd: 5 }); await wait(300)
  assert.equal(file(), ORIGINAL, '组字期间不改正文')
  assert.equal(await page.locator('textarea[data-composing]').count(), 1, '组字时应看得见拼音')
  await cdp.send('Input.insertText', { text: '中' }); await saved()
  assert.equal(file(), replaced('中'))
})
await test('中文输入法中途取消：选区与正文都保留', async () => {
  await open('编辑')
  await makeSpan()
  await cdp.send('Input.imeSetComposition', { text: 'zh', selectionStart: 2, selectionEnd: 2 }); await wait(200)
  await cdp.send('Input.imeSetComposition', { text: '', selectionStart: 0, selectionEnd: 0 }); await wait(400)
  await saved()
  assert.equal(file(), ORIGINAL)
  assert.equal(await picked(), SPAN)
})
await test('复制、剪切、粘贴', async () => {
  await open('编辑')
  await makeSpan()
  await clipboard('')
  await press('Meta+c')
  assert.equal(await clipboard(), SPAN)
  assert.equal(await picked(), SPAN)
  await press('Meta+x'); await saved()
  assert.equal(await clipboard(), SPAN)
  assert.equal(file(), replaced(''))
  await press('Meta+z'); await saved()
  await open('编辑')
  await makeSpan()
  await clipboard('NEW\r\n\r\nBLOCK ')
  await press('Meta+v'); await saved()
  assert.equal(file(), replaced('NEW\n\nBLOCK '))
})
await test('菜单里的剪切 / 粘贴（不经过键盘）同样生效', async () => {
  await open('编辑')
  await makeSpan()
  await clipboard('MENU ')
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.paste()); await saved()
  assert.equal(file(), replaced('MENU '))
})
await test('方向键收起选区到两端，Esc 取消', async () => {
  await open('编辑')
  await makeSpan()
  await press('ArrowLeft'); await page.keyboard.type('<'); await saved()
  assert.ok(file().includes('Second <paragraph'), file())
  await open('编辑')
  await makeSpan()
  await press('ArrowRight'); await page.keyboard.type('>'); await saved()
  assert.ok(file().includes('Third> paragraph'), file())
  await open('编辑')
  await makeSpan()
  await press('Escape')
  assert.equal(await picked(), '')
  assert.deepEqual(await painted(), [])
  await page.keyboard.type('zzz'); await saved()
  assert.equal(file(), ORIGINAL)
})
for (const [name, away] of [
  ['侧边栏文档', () => page.click('[data-sidebar="menu-button"]:has-text("Probe")')],
  ['侧边栏空白', () => page.mouse.click(120, 700)],
  ['工具栏空白', () => page.mouse.click(700, 70)],
  ['正文下方空白', () => page.mouse.click(700, 760)],
  ['页签', () => page.click('role=tab[name="编辑"]')]
]) {
  await test(`选中后点${name}：选区作废，再按键不改正文`, async () => {
    await open('编辑')
    await makeSpan()
    await away(); await wait(300)
    await press('x', 'Backspace', 'Enter'); await saved()
    assert.equal(file(), ORIGINAL)
    assert.deepEqual(await painted(), [])
  })
}
await test('选中后去搜索框打字、⌘A，只作用于搜索框', async () => {
  await open('编辑')
  await makeSpan()
  await page.click('input[placeholder="搜索标题与全文"]')
  await page.keyboard.type('Pro'); await press('Meta+a', 'Backspace'); await saved()
  assert.equal(file(), ORIGINAL)
  assert.equal(await page.inputValue('input[placeholder="搜索标题与全文"]'), '')
})
await test('设置弹窗开着时，⌘A / ⌘Z 不动文档', async () => {
  await open('编辑')
  await page.click('text=设置'); await page.waitForSelector('[role="dialog"]'); await wait(300)
  await press('Meta+a', 'Meta+z')
  assert.equal(await picked(), '')
  await press('Escape')
})

// ⌘A
await test('⌘A 编辑中：第一下本段，第二下全文', async () => {
  await open('编辑')
  await pre(2).click(); await page.waitForSelector('.yi-row-cm'); await wait()
  await press('Meta+a')
  assert.equal(await editors(), 1)
  assert.equal(await native(), B[2])
  await press('Meta+a')
  assert.equal(await editors(), 0)
  assert.equal(await picked(), B.join('\n\n'))
  await press('Meta+a')
  assert.equal(await picked(), B.join('\n\n'))
})
for (const [name, focus] of [['焦点在页面', () => page.evaluate(() => document.activeElement?.blur())], ['焦点在页签', () => page.click('role=tab[name="编辑"]')], ['焦点在侧边栏', () => page.click('[data-sidebar="menu-button"]:has-text("Probe")')]]) {
  await test(`⌘A 未编辑（${name}）：选中全文源码，不带界面文字`, async () => {
    await open('编辑')
    await focus(); await wait(300)
    await press('Meta+a')
    assert.equal(await picked(), B.join('\n\n'))
    assert.equal((await painted()).length, B.length)
  })
}
await test('⌘A 后删除：清空文档但光标还在，可直接打字；⌘Z 复原', async () => {
  await open('编辑')
  await press('Meta+a', 'Backspace'); await saved()
  assert.equal(file(), '')
  assert.equal(await editors(), 1)
  await page.keyboard.type('fresh'); await saved()
  assert.equal(file(), 'fresh\n')
  await press('Meta+z', 'Meta+z'); await saved()
  assert.equal(file(), ORIGINAL)
})
await test('菜单「全选」也只选正文', async () => {
  await open('编辑')
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.selectAll()); await wait(400)
  assert.equal(await picked(), B.join('\n\n'))
})

// 从编辑中的段落扩选
await test('从正在编辑的段往下拖到别的段', async () => {
  await open('编辑')
  await pre(1).click(); await page.waitForSelector('.yi-row-cm'); await wait()
  const line = await page.locator('.yi-row-cm .cm-line').boundingBox()
  const target = await charPoint(3, 6)
  await dragPoints({ x: line.x + 2, y: line.y + line.height / 2 }, target)
  assert.equal(await picked(), `${B[1]}\n\n${B[2]}\n\nFourth`)
  assert.equal(await editors(), 0)
})
await test('段内拖选仍由编辑器处理', async () => {
  await open('编辑')
  await pre(1).click(); await page.waitForSelector('.yi-row-cm'); await wait()
  const line = await page.locator('.yi-row-cm .cm-line').boundingBox()
  await dragPoints({ x: line.x + 2, y: line.y + 8 }, { x: line.x + 80, y: line.y + 8 })
  assert.equal(await editors(), 1)
  assert.ok((await native()).length > 3)
})
await test('Shift 点击：从光标处扩选，再点可改终点', async () => {
  await open('编辑')
  await pre(1).click({ position: { x: 1, y: 8 } }); await page.waitForSelector('.yi-row-cm'); await wait(); await press('Meta+ArrowLeft')
  let p = await charPoint(2, 5)
  await page.keyboard.down('Shift'); await page.mouse.click(p.x, p.y); await page.keyboard.up('Shift'); await wait(300)
  assert.equal(await picked(), `${B[1]}\n\nThird`)
  p = await charPoint(3, 6)
  await page.keyboard.down('Shift'); await page.mouse.click(p.x, p.y); await page.keyboard.up('Shift'); await wait(300)
  assert.equal(await picked(), `${B[1]}\n\n${B[2]}\n\nFourth`)
})
await test('Shift+↓ / Shift+↑ 跨段扩选与回缩', async () => {
  await open('编辑')
  await pre(1).click(); await page.waitForSelector('.yi-row-cm'); await wait()
  await press('Meta+ArrowUp', 'Meta+ArrowLeft', 'Shift+ArrowDown')
  assert.equal(await picked(), `${B[1]}\n\n`, '第一下扩到下一段同一列')
  await press('Shift+ArrowDown')
  assert.equal(await picked(), `${B[1]}\n\n${B[2]}\n\n`)
  await press('Shift+ArrowUp')
  assert.equal(await picked(), `${B[1]}\n\n`)
  await press('Shift+ArrowUp')
  assert.equal(await picked(), '')
  await press('Shift+ArrowUp')
  assert.ok((await picked()).startsWith('# Title one'), await picked())
})
await test('Shift+→ ← 逐字、按词、到行首行尾、到文首文尾', async () => {
  await open('编辑')
  await drag(1, 7, 2, 5)
  await press('Shift+ArrowRight'); assert.equal(await picked(), SPAN + ' ')
  await press('Shift+ArrowLeft', 'Shift+ArrowLeft'); assert.equal(await picked(), SPAN.slice(0, -1))
  await press('Alt+Shift+ArrowRight', 'Alt+Shift+ArrowRight'); assert.equal(await picked(), SPAN + ' paragraph')
  await press('Meta+Shift+ArrowRight'); assert.equal(await picked(), `${B[1].slice(7)}\n\n${B[2]}`)
  await press('Meta+Shift+ArrowLeft'); assert.equal(await picked(), `${B[1].slice(7)}\n\n`)
  await press('Meta+Shift+ArrowDown'); assert.ok((await picked()).endsWith(B[5]))
  await press('Meta+Shift+ArrowUp'); assert.equal(await picked(), `${B[0]}\n\nSecond `)
})
await test('段尾 Shift+→ 进入下一段', async () => {
  await open('编辑')
  await pre(2).click(); await page.waitForSelector('.yi-row-cm'); await wait()
  await press('Meta+ArrowDown', 'Meta+ArrowRight', 'Shift+ArrowRight')
  assert.equal(await picked(), '\n\n')
  await press('Shift+ArrowRight')
  assert.equal(await picked(), '\n\nF')
})

// 段首段尾
const at = async (n, where) => {
  await pre(n).click(); await page.waitForSelector('.yi-row-cm'); await wait()
  await press(where === 'start' ? 'Meta+ArrowUp' : 'Meta+ArrowDown')
  await press(where === 'start' ? 'Meta+ArrowLeft' : 'Meta+ArrowRight')
}
await test('段首 Backspace 并入上一段，光标在接缝，⌘Z 复原', async () => {
  await open('编辑')
  await at(2, 'start')
  await press('Backspace'); await page.keyboard.type('|'); await saved()
  assert.equal(file(), doc(B[0], `${B[1]}|${B[2]}`, ...B.slice(3)))
  await press('Meta+z', 'Meta+z'); await saved()
  assert.equal(file(), ORIGINAL)
})
await test('段尾 Delete 拉上下一段', async () => {
  await open('编辑')
  await at(1, 'end')
  await press('Delete'); await page.keyboard.type('|'); await saved()
  assert.equal(file(), doc(B[0], `${B[1]}|${B[2]}`, ...B.slice(3)))
})
await test('第一段段首、最后一段段尾：什么都不发生', async () => {
  await open('编辑')
  await at(0, 'start'); await press('Backspace')
  await at(5, 'end'); await press('Delete'); await saved()
  assert.equal(file(), ORIGINAL)
})
await test('不把正文粘到代码、公式、注释上', async () => {
  const text = doc('```\ncode\n```', 'after code', '$$\nx\n$$', 'after math', '[^1]: note')
  await open('编辑', text)
  await at(1, 'start'); await press('Backspace'); await saved()
  assert.equal(file(), text)
  assert.match(await editorText(), /code/, '光标应挪到上一段')
  await at(4, 'start'); await press('Backspace'); await saved()
  assert.equal(file(), text)
})
await test('← → 在段落边上换段', async () => {
  await open('编辑')
  await at(2, 'start'); await press('ArrowLeft')
  assert.equal(await editorText(), B[1])
  await press('ArrowRight')
  assert.equal(await editorText(), B[2])
})
await test('编辑中输入空行后直接扩选：先拆段，选区仍对得上', async () => {
  await open('编辑')
  await at(1, 'end')
  await press('Enter', 'Enter'); await page.keyboard.type('new part')
  await press('Shift+ArrowDown'); await saved()
  assert.ok((await picked()).startsWith('\n\n') || (await picked()).includes('Third') === false, await picked())
  assert.ok(file().includes(`${B[1]}\n\nnew part\n\n${B[2]}`), file())
})

// 长文档与其他版面
const LONG = doc(...Array.from({ length: 120 }, (_, i) => `Paragraph ${i + 1} lorem ipsum dolor sit amet, consectetur adipiscing elit.`))
await test('独立滚动：左右互跳时，对应文字与点击高度对齐', async () => {
  const phrase = 'A paragraph with **bold text**, followed by enough words to wrap across several visual lines. '
  await open('编辑', doc(...Array.from({ length: 40 }, (_, i) => `Row ${i}. ${phrase.repeat(5).trim()}`)))
  await page.click('button[aria-label="联动滚动"]')
  const left = page.locator('[data-col="a"]').first()
  const right = page.locator('[data-col="b"]').first()
  const row = 19
  const offset = (`Row ${row}. ` + phrase.repeat(3)).length
  await pre(row).scrollIntoViewIfNeeded()
  await wait()
  const click = await charPoint(row, offset)
  assert.equal(await page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.closest('[data-src]')?.getAttribute('data-src'), click), String(row))
  const leftBefore = await left.evaluate((el) => el.scrollTop)
  await page.mouse.click(click.x, click.y)
  const previewPoint = () => page.locator(`[data-row="${row}"] .reading p`).evaluate((el) => {
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
    let remaining = 3
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const start = node.textContent.indexOf('A paragraph')
      if (start === -1 || remaining-- > 0) continue
      const range = document.createRange()
      range.setStart(node, start)
      range.setEnd(node, start + 1)
      const r = range.getBoundingClientRect()
      return { x: r.left + 0.5, y: r.top + r.height / 2 }
    }
    throw new Error('缺少用于定位的文字')
  })
  await wait()
  const preview = await previewPoint()
  assert.ok(Math.abs(preview.y - click.y) < 3, JSON.stringify({ preview, click }))
  assert.equal(await left.evaluate((el) => el.scrollTop), leftBefore)

  await pre(row - 1).scrollIntoViewIfNeeded()
  await pre(row - 1).click()
  await wait()
  await right.evaluate((el, top) => { el.scrollTop = top }, await right.evaluate((el) => el.scrollTop) + (await previewPoint()).y - preview.y)
  await wait()
  const reverseClick = await previewPoint()
  await left.evaluate((el) => { el.scrollTop = 0 })
  const rightBefore = await right.evaluate((el) => el.scrollTop)
  await page.mouse.click(reverseClick.x, reverseClick.y)
  await wait()
  const caretY = await page.locator('.yi-row-cm .cm-cursor-primary').evaluate((el) => {
    const r = el.getBoundingClientRect()
    return r.top + r.height / 2
  })
  assert.ok(Math.abs(caretY - reverseClick.y) < 3, JSON.stringify({ caretY, reverseClick }))
  assert.equal(await right.evaluate((el) => el.scrollTop), rightBefore)
  await page.click('button[aria-label="联动滚动"]')
})
await test('长文档：拖到底边自动滚动继续选', async () => {
  await open('编辑', LONG)
  const from = await charPoint(1, 0)
  await page.mouse.move(from.x, from.y); await page.mouse.down()
  await page.mouse.move(from.x + 100, 815, { steps: 10 })
  await wait(2500)
  await page.mouse.up(); await wait(300)
  const text = await picked()
  assert.ok(text.includes('Paragraph 30 '), '应滚动并选到视口外：' + text.slice(-80))
})
await test('长文档：⌘A 不跳动，复制拿到全部段落', async () => {
  await open('编辑', LONG)
  await press('Meta+a'); await clipboard(''); await press('Meta+c')
  assert.equal(await clipboard(), LONG.trim())
  assert.equal(await page.evaluate(() => Math.max(...[...document.querySelectorAll('.overflow-auto')].map((e) => e.scrollTop))), 0)
})
await test('长文档：Shift+↓ 扩到视口外时跟着滚动', async () => {
  await open('编辑', LONG)
  await drag(1, 0, 2, 0)
  for (let i = 0; i < 40; i++) await page.keyboard.press('Shift+ArrowDown')
  await wait(600)
  const visible = await page.evaluate(() => { const r = [...CSS.highlights.get('yi-select')].at(-1).getBoundingClientRect(); return r.bottom <= window.innerHeight && r.top > 0 })
  assert.ok(visible, '选区终点应保持可见')
  assert.ok((await picked()).includes('Paragraph 20 '), await picked())
})
await test('独立滚动版面：拖选与 ⌘A', async () => {
  await open('编辑')
  await page.click('button[aria-label="联动滚动"]'); await wait(500)
  await makeSpan()
  await press('Meta+a')
  assert.equal(await picked(), B.join('\n\n'))
  await page.click('button[aria-label="联动滚动"]'); await wait(300)
})
await test('窄窗口版面：拖选与 ⌘A', async () => {
  await open('编辑')
  await page.setViewportSize({ width: 900, height: 820 }); await wait(500)
  await makeSpan()
  await press('Meta+a')
  assert.equal(await picked(), B.join('\n\n'))
  await page.setViewportSize({ width: 1280, height: 820 }); await wait(300)
})
await test('和查找替换一起用：⌘F 带入段内选中文字，查找框里 ⌘A 只选框内', async () => {
  await open('编辑')
  await drag(2, 0, 2, 5)
  await press('Meta+f')
  assert.equal(await page.inputValue('input[aria-label="在文档中查找"]'), 'Third')
  await press('Meta+a', 'Backspace'); await saved()
  assert.equal(file(), ORIGINAL)
  await press('Escape')
})
await test('空文档点开始写之后，版面响应与全选正常', async () => {
  await open('编辑', '')
  await page.click('text=文档是空的'); await page.waitForSelector('.yi-row-cm')
  await page.keyboard.type('hello'); await press('Meta+a', 'Meta+a')
  assert.equal(await picked(), 'hello')
  await page.setViewportSize({ width: 900, height: 820 }); await wait(500)
  assert.equal(await page.evaluate(() => getComputedStyle(document.querySelector('section[data-row]')).display), 'grid', '再窄也是左右双栏')
  await page.setViewportSize({ width: 1280, height: 820 })
})

// ───────────────────────── 原文页（阅读版式） ─────────────────────────
const block = (n) => page.locator(`.yi-inline [data-block="${n}"]`)
await test('阅读版式：跨段拖选切到源码，按键行为同编辑页', async () => {
  await open('原文')
  const a = await block(1).boundingBox(), b = await block(3).boundingBox()
  await dragPoints({ x: a.x + 12, y: a.y + a.height / 2 }, { x: b.x + 60, y: b.y + b.height / 2 })
  const text = await picked()
  assert.ok(text.includes('Third paragraph is here.') && !text.includes('Title'), text)
  assert.ok((await painted()).length === 3)
  await press('CapsLock', 'Tab'); await saved()
  assert.equal(file(), ORIGINAL)
  await press('Backspace'); await saved()
  assert.ok(!file().includes('Third paragraph'), file())
  await press('Meta+z'); await saved()
  assert.equal(file(), ORIGINAL)
})
await test('阅读版式：段内拖选保持渲染样式，可复制', async () => {
  await open('原文')
  const a = await block(2).boundingBox()
  await dragPoints({ x: a.x + 10, y: a.y + a.height / 2 }, { x: a.x + 120, y: a.y + a.height / 2 })
  assert.equal(await page.locator('.yi-inline pre[data-pre]').count(), 0)
  assert.ok((await native()).length > 3)
})
await test('阅读版式 ⌘A：按页面顺序选全文（注释在最后），不带界面文字', async () => {
  await open('原文')
  await press('Meta+a')
  assert.equal(await picked(), [B[0], B[1], B[2], B[3], B[5], B[4]].join('\n\n'))
  assert.equal(await page.locator('.yi-inline pre[data-pre]').count(), 6)
  await clipboard(''); await press('Meta+c')
  assert.ok((await clipboard()).startsWith('# Title one') && !(await clipboard()).includes('导入'))
})
await test('阅读版式：选到注释之前的正文时，注释保留', async () => {
  await open('原文')
  await press('Meta+a')
  await press('Escape'); await wait(300)
  const a = await block(3).boundingBox(), b = await block(5).boundingBox()
  await dragPoints({ x: a.x + 10, y: a.y + a.height / 2 }, { x: b.x + 500, y: b.y + b.height / 2 })
  await press('Backspace'); await saved()
  assert.ok(file().includes('[^1]: A footnote.'), file())
  assert.ok(!file().includes('Sixth'), file())
})
await test('阅读版式：编辑中 ⌘A 两段式，段首退格合并，Esc 结束', async () => {
  await open('原文')
  await block(2).click(); await page.waitForSelector('.yi-row-cm'); await wait()
  await press('Meta+a'); assert.equal(await native(), B[2])
  await press('Meta+ArrowUp', 'Meta+ArrowLeft', 'Backspace'); await saved()
  assert.ok(file().includes(B[1] + B[2]), file())
  await press('Meta+a', 'Meta+a')
  assert.ok((await picked()).startsWith('# Title one'))
  await press('Escape')
  await block(1).click(); await page.waitForSelector('.yi-row-cm')
  await press('Escape')
  assert.equal(await editors(), 0)
})
await test('阅读版式：从编辑中的段往外拖', async () => {
  await open('原文')
  await block(1).click(); await page.waitForSelector('.yi-row-cm'); await wait()
  const line = await page.locator('.yi-row-cm .cm-line').boundingBox(), b = await block(3).boundingBox()
  await dragPoints({ x: line.x + 2, y: line.y + line.height / 2 }, { x: b.x + 90, y: b.y + b.height / 2 })
  assert.ok((await picked()).startsWith(B[1]) && (await picked()).includes(B[2]), await picked())
})
await test('阅读版式：⌘A 时焦点在 PDF 一侧也只选右侧正文', async () => {
  await open('原文')
  await page.mouse.click(450, 400); await wait(300)
  await press('Meta+a')
  assert.ok((await picked()).startsWith('# Title one'))
})

// ───────────────────────── 纯源码 ─────────────────────────
await test('纯源码模式 ⌘A：选编辑器全文，焦点在哪都一样', async () => {
  await open('原文')
  await press('Meta+e'); await page.waitForSelector('button[aria-label="切换到阅读版式"]'); await wait(300)
  await press('Meta+a'); await clipboard(''); await press('Meta+c')
  assert.equal(await clipboard(), ORIGINAL)
  await press('Meta+e'); await wait(300)
})

// ───────────────────────── 预览页 ─────────────────────────
await test('预览页 ⌘A：只选正文', async () => {
  await open('预览')
  for (const focus of [() => page.evaluate(() => document.activeElement?.blur()), () => page.click('role=tab[name="预览"]')]) {
    await focus(); await press('Meta+a')
    const text = await native()
    assert.ok(text.startsWith('Title one') && text.includes('Sixth paragraph tail') && !text.includes('导入') && !text.includes('翻译') && !text.includes('已保存'), text)
  }
  await saved()
  assert.equal(file(), ORIGINAL)
})

// ───────────────────────── 翻译页 ─────────────────────────
for (const layout of ['联动', '独立']) {
  await test(`翻译页（${layout}）⌘A：默认译文栏，点过原文栏就选原文`, async () => {
    await open('翻译')
    if (layout === '独立') { await page.click('button[aria-label="联动滚动"]'); await wait(600) }
    await press('Meta+a')
    let text = await native()
    assert.ok(text.includes('译文1') && text.includes('译文6') && !text.includes('paragraph') && !text.includes('导入'), text)
    await page.locator('[data-col="a"] >> text=Third paragraph').click(); await wait(300)
    await press('Meta+a')
    text = await native()
    assert.ok(text.includes('Third paragraph') && text.includes('Title one') && !text.includes('译文') && !text.includes('导入'), text)
    await page.locator('text=译文2').first().click(); await wait(300)
    await press('Meta+a'); await clipboard(''); await press('Meta+c')
    const copied = await clipboard()
    assert.ok(copied.includes('译文2') && !copied.includes('paragraph'), copied)
    if (layout === '独立') { await page.click('button[aria-label="联动滚动"]'); await wait(300) }
  })
}
await test('翻译页：编辑译文时 ⌘A 只选输入框', async () => {
  await open('翻译')
  await page.locator('text=译文2').first().dblclick(); await page.waitForSelector('[data-col="b"] textarea'); await wait(300)
  await press('Meta+a')
  assert.equal(await page.evaluate(() => { const t = document.activeElement; return t.value.slice(t.selectionStart, t.selectionEnd) }), '译文2')
  await press('Escape')
})

// ───────────────────────── 右键菜单 ─────────────────────────
const menu = async () => { await page.locator('[role=menu]').waitFor(); return (await page.getByRole('menuitem').allInnerTexts()).map((s) => s.trim()) }
const choose = async (name) => { await page.getByRole('menuitem', { name, exact: true }).click(); await page.locator('[role=menu]').waitFor({ state: 'detached' }); await wait(200) }
const rightAt = async (p, options = {}) => { await page.mouse.move(p.x, p.y); await page.mouse.down({ button: 'right', ...options }); await page.mouse.up({ button: 'right', ...options }) }
const ROW_ITEMS = ['编辑此段', '复制此段 Markdown', '引用到 Agent 对话', '文字对齐', '移动', '在上方插入段落', '在下方插入段落', '与上一段合并', '删除此段']

await test('右键跨段选区：菜单开关都不丢选区，剪切粘贴可用（clipboard）', async () => {
  await open('编辑'); await makeSpan()
  await rightAt(await charPoint(1, 12))
  assert.deepEqual(await menu(), ['复制', '剪切', '粘贴', '引用到 Agent 对话'])
  assert.equal(await picked(), SPAN); assert.equal((await painted()).length, 2, '菜单开着时高亮还在')
  await page.screenshot({ path: join(data, 'menu-selection.png') })
  await press('Escape')
  assert.equal(await picked(), SPAN)
  assert.equal(await page.evaluate(() => document.activeElement?.matches('[data-selection]')), true, '焦点还给选区')
  await clipboard(''); await rightAt(await charPoint(1, 12)); await menu(); await choose('复制')
  assert.equal(await clipboard(), SPAN)
  await clipboard('NEW\r\nLINE'); await rightAt(await charPoint(2, 2)); await menu(); await choose('粘贴')
  await saved(); assert.equal(file(), replaced('NEW\nLINE'))
  await press('Meta+z'); await saved(); assert.equal(file(), ORIGINAL)
  await open('编辑'); await makeSpan(); await rightAt(await charPoint(1, 12)); await menu(); await choose('剪切')
  await saved(); assert.equal(file(), replaced('')); assert.equal(await clipboard(), SPAN)
})
await test('Control + 点按等同右键，不清掉选区', async () => {
  await open('编辑'); await makeSpan()
  const p = await charPoint(1, 12)
  await page.mouse.move(p.x, p.y)
  await page.keyboard.down('Control'); await page.mouse.down(); await page.mouse.up(); await page.keyboard.up('Control')
  assert.ok((await menu()).includes('剪切')); assert.equal(await picked(), SPAN)
  await press('Escape')
})
await test('选区外右键：选区作废，换成那一段的菜单；第一段不能合并', async () => {
  await open('编辑'); await makeSpan()
  await rightAt(await charPoint(3, 4))
  assert.deepEqual(await menu(), ROW_ITEMS)
  await page.screenshot({ path: join(data, 'menu-row.png') })
  assert.equal(await picked(), ''); assert.equal(await editors(), 0, '右键不进入编辑'); assert.equal(await native(), '', '不留下系统顺手选的词')
  await page.mouse.click(700, 760); await page.locator('[role=menu]').waitFor({ state: 'detached' }) // 点外面只关菜单
  const q = await charPoint(1, 3); await rightAt(await charPoint(3, 4)); await menu(); await page.mouse.click(q.x, q.y - 4); await wait(300)
  assert.equal(await page.locator('[role=menu]').count(), 0); assert.equal(await editors(), 0, '关菜单的那一下不落到正文上')
  await rightAt(await charPoint(0, 3))
  assert.ok(!(await menu()).includes('与上一段合并')); await press('Escape')
})
await test('段落操作：删除、合并、插入，都能 ⌘Z 撤销', async () => {
  await open('编辑')
  await rightAt(await charPoint(2, 4)); await menu(); await choose('删除此段'); await saved()
  assert.equal(file(), doc(B[0], B[1], ...B.slice(3)))
  await press('Meta+z'); await saved(); assert.equal(file(), ORIGINAL)
  await press('Escape'); await rightAt(await charPoint(2, 4)); await menu(); await choose('与上一段合并'); await saved()
  assert.equal(file(), doc(B[0], B[1] + B[2], ...B.slice(3)))
  await press('Meta+z'); await saved(); assert.equal(file(), ORIGINAL)
  for (const [name, at] of [['在上方插入段落', 2], ['在下方插入段落', 3]]) {
    await open('编辑')
    await rightAt(await charPoint(2, 4)); await menu(); await choose(name)
    await page.keyboard.type('Inserted'); await saved()
    assert.equal(file(), doc(...B.slice(0, at), 'Inserted', ...B.slice(at)), name)
    await press('Meta+z', 'Meta+z'); await saved(); assert.equal(file(), ORIGINAL)
  }
})
await test('正在编辑某段时删除、插入别的段，不会动错', async () => {
  await open('编辑')
  await page.mouse.click(...Object.values(await charPoint(1, 3))); await page.waitForSelector('.yi-row-cm')
  await press('Meta+ArrowDown'); await page.keyboard.type('\n\nSplit off') // 离开时这段会拆成两段，后面的段号都变
  await rightAt(await charPoint(3, 4)); await menu(); await choose('删除此段'); await saved()
  assert.equal(file(), doc(B[0], B[1], 'Split off', B[2], ...B.slice(4)))
})
await test('编辑器里右键：没选文字能粘贴，选了能剪切（clipboard）', async () => {
  await open('编辑')
  await page.mouse.click(...Object.values(await charPoint(1, 3))); await page.waitForSelector('.yi-row-cm'); await press('Meta+ArrowUp')
  await clipboard('PASTE ')
  const box = await page.locator('.yi-row-cm .cm-line').boundingBox()
  await rightAt({ x: box.x + 7, y: box.y + box.height / 2 }); const items = await menu()
  assert.equal(items[0], '粘贴'); assert.ok(!items.includes('编辑此段') && !items.includes('剪切'), items.join())
  await choose('粘贴'); await saved()
  assert.ok(file().includes('PASTE '), file()); assert.ok(file().replace('PASTE ', '') === ORIGINAL)
  await press('Meta+a'); await rightAt({ x: box.x + 30, y: box.y + box.height / 2 })
  assert.ok((await menu()).includes('剪切')); await choose('剪切')
  assert.ok((await clipboard()).includes('PASTE')); assert.equal(await editorText().then((s) => s.trim()), '')
})
await test('原文页：渲染后的段落同样有段落菜单，右键不进入编辑', async () => {
  await open('原文')
  await block(2).click({ button: 'right' })
  assert.deepEqual(await menu(), ROW_ITEMS); assert.equal(await editors(), 0)
  await choose('编辑此段'); await page.waitForSelector('.yi-row-cm'); assert.equal((await editorText()).trim(), B[2])
})
await test('预览页：公式、链接、选中文字、切换译文（clipboard）', async () => {
  await open('预览', doc('Mass $E=mc^2$ see [site](https://example.com/a) end.', 'Tail words.'))
  const math = await page.locator('.reading .katex-html').first().boundingBox()
  await rightAt({ x: math.x + math.width / 2, y: math.y + math.height / 2 })
  let items = await menu(); assert.equal(items[0], '复制 LaTeX'); await choose('复制 LaTeX'); assert.equal(await clipboard(), 'E=mc^2')
  await page.locator('.reading a').first().click({ button: 'right' })
  items = await menu(); assert.deepEqual(items.slice(0, 2), ['打开链接', '复制链接']); await choose('复制链接'); assert.equal(await clipboard(), 'https://example.com/a')
  await page.locator('.reading p').first().click({ button: 'right', position: { x: 10, y: 10 } })
  assert.deepEqual((await menu()).slice(0, 2), ['复制此段', '引用到 Agent 对话']); await choose('复制此段')
  assert.equal(await clipboard(), 'Mass $E=mc^2$ see site end.')
  const p = page.locator('.reading p').last()
  await p.dblclick({ position: { x: 12, y: 12 } }); assert.equal((await native()).trim(), 'Tail')
  await p.click({ button: 'right', position: { x: 12, y: 12 } })
  assert.deepEqual(await menu(), ['复制', '高亮', '记笔记', '评论', '添加书签\n⌘D', '引用到 Agent 对话', '查找选中内容']); await choose('查找选中内容')
  assert.equal(await page.evaluate(() => document.activeElement?.value?.trim()), 'Tail', '查找栏带上选中的词')
})
await test('图片：放大、复制原图、在访达中显示；只认 assets/（clipboard）', async () => {
  mkdirSync(join(folder, 'assets'), { recursive: true })
  const png = await page.evaluate(() => { const c = document.createElement('canvas'); c.width = 120; c.height = 80; c.getContext('2d').fillRect(0, 0, 120, 80); return c.toDataURL('image/png').split(',')[1] })
  writeFileSync(join(folder, 'assets', 'pic.png'), Buffer.from(png, 'base64'))
  await app.evaluate(({ shell }) => { shell.showItemInFolder = (p) => { globalThis.shown = p } })
  await open('编辑', doc('Before.', '![fig](assets/pic.png)'))
  const img = page.locator('[data-col="b"] img')
  await img.click({ button: 'right' })
  assert.deepEqual((await menu()).slice(0, 4), ['放大查看', '复制图片', '在访达中显示图片', '编辑此段'])
  await page.screenshot({ path: join(data, 'menu-image.png') })
  await clipboard(''); await choose('复制图片'); await wait(300)
  assert.deepEqual(await page.evaluate(async () => { const [item] = await navigator.clipboard.read(); const b = await createImageBitmap(await item.getType('image/png')); return [b.width, b.height] }), [120, 80])
  await img.click({ button: 'right' }); await menu(); await choose('在访达中显示图片')
  assert.ok((await app.evaluate(() => globalThis.shown)).endsWith('doc1/assets/pic.png'))
  assert.equal(await page.evaluate(() => window.yi.images.reveal('doc1', 'assets/../in.md').then(() => 'ok', () => 'refused')), 'refused')
  await img.click({ button: 'right' }); await menu(); await choose('放大查看')
  await page.getByRole('dialog').locator('img').waitFor(); await press('Escape'); await page.getByRole('dialog').waitFor({ state: 'detached' })
})
await test('复制带图的内容写成完整路径，贴回来还是 assets/（clipboard）', async () => {
  const abs = join(folder, 'assets', 'pic.png')
  await open('编辑', doc('Before.', '![fig](assets/pic.png)', 'After.'))
  await press('Meta+a'); await clipboard(''); await press('Meta+c')
  assert.equal(await clipboard(), doc('Before.', `![fig](${abs})`, 'After.').trim())
  await press('Meta+v'); await saved()
  assert.equal(file().trim(), doc('Before.', '![fig](assets/pic.png)', 'After.').trim(), '贴回来不变成完整路径')
  await open('编辑', doc('Before.', '![fig](assets/pic.png)', 'After.'))
  await page.locator('[data-col="b"] img').click({ button: 'right' }); await menu(); await choose('复制此段 Markdown')
  assert.equal(await clipboard(), `![fig](${abs})`)
  await open('预览', doc('Before.', '![fig](assets/pic.png)', 'After.'))
  await press('Meta+a'); await clipboard(''); await press('Meta+c')
  assert.equal(await clipboard(), `Before.\n\n${abs}\n\nAfter.`)
  assert.equal((await native()).replace(/\s+/g, ' ').trim(), 'Before. After.', '复制完选区还在')
})
await test('表格：复制成 Excel 能用的格式和 Markdown，合并单元格与公式都对（clipboard）', async () => {
  await open('预览', doc('<table><tr><th rowspan="2">Name</th><th colspan="2">Value</th></tr><tr><td>a|b</td><td>2</td></tr></table>', '| x | $y^2$ |\n| --- | --- |\n| 1 | 2 |'))
  await page.locator('.reading table').first().locator('td').first().click({ button: 'right' })
  assert.deepEqual((await menu()).slice(0, 2), ['复制表格', '复制为 Markdown 表格']); await choose('复制表格')
  assert.equal(await clipboard(), 'Name\tValue\t\n\ta|b\t2')
  const html = await page.evaluate(async () => (await (await navigator.clipboard.read())[0].getType('text/html')).text())
  assert.ok(/rowspan="2"/.test(html) && /colspan="2"/.test(html), html)
  await page.locator('.reading table').first().locator('td').first().click({ button: 'right' }); await menu(); await choose('复制为 Markdown 表格')
  assert.equal(await clipboard(), '| Name | Value |  |\n| --- | --- | --- |\n|  | a\\|b | 2 |\n<!-- table: merge=A1:A2,B1:C1 -->', '合并的格子记在表格后面')
  await page.locator('.reading table').last().locator('td').first().click({ button: 'right' }); await menu(); await choose('复制表格')
  assert.equal(await clipboard(), 'x\t$y^2$\n1\t2')
})
await test('PDF 原页：选中的文字可复制、可引用；没选时没有菜单（clipboard）', async () => {
  await open('原文')
  const word = page.locator('.react-pdf__Page__textContent span[role=presentation]').filter({ hasText: /[A-Za-z]{4}/ }).first()
  await word.waitFor()
  await word.click({ button: 'right', position: { x: 12, y: 5 } }); await wait(300)
  assert.equal(await page.locator('[role=menu]').count(), 0); assert.equal(await native(), '')
  await word.dblclick({ position: { x: 12, y: 5 } }); const text = await native(); assert.ok(text.trim())
  await word.click({ button: 'right', position: { x: 12, y: 5 } })
  assert.deepEqual(await menu(), ['复制', '引用到 Agent 对话', '查找选中内容']); await clipboard(''); await choose('复制')
  assert.equal((await clipboard()).trim(), text.trim()); assert.equal(await native(), text)
})
await test('长文全选后右键：菜单很快弹出，不把屏幕外的段落都排一遍', async () => {
  const many = doc(...Array.from({ length: 600 }, (_, i) => `Paragraph ${i} has some words with $E=mc^2$ and $x_${i}$ and more text to wrap around the line. `.repeat(2).trim()))
  for (const tab of ['编辑', '预览']) {
    await open(tab, many); await wait(500)
    await press('Meta+a'); await wait(300)
    const p = await page.evaluate((edit) => { const e = [...document.querySelectorAll(edit ? 'pre[data-pre]' : '.reading p')].find((n) => n.getBoundingClientRect().top > 200).getBoundingClientRect(); return { x: e.left + 60, y: e.top + 14 } }, tab === '编辑')
    await page.evaluate(() => {
      window.took = 0
      document.addEventListener('contextmenu', () => { const t = performance.now(); const o = new MutationObserver(() => { if (document.querySelector('[role=menu]')) { o.disconnect(); requestAnimationFrame(() => { window.took = Math.round(performance.now() - t) }) } }); o.observe(document.body, { childList: true, subtree: true }) }, { capture: true, once: true })
    })
    await rightAt(p); assert.ok((await menu()).includes('复制')); await wait(100)
    const took = await page.evaluate(() => window.took)
    console.log(`    600 段全选后右键（${tab}）：${took}ms`)
    assert.ok(took > 0 && took < 400, `${tab} ${took}ms`)
    await press('Escape')
  }
})
await test('引用到 Agent 对话：打开面板、带上引文、光标进输入框', async () => {
  await open('预览')
  assert.equal(await page.locator('aside [data-quoted]').count(), 0)
  await page.locator('.reading p').first().click({ button: 'right' }); await menu(); await choose('引用到 Agent 对话')
  await page.locator('[data-quoted]').getByText('Second paragraph').waitFor(); await wait(500)
  assert.equal(await page.evaluate(() => !!document.activeElement?.closest('aside')), true)
  await page.click('button[aria-label="右侧面板"]'); await wait(500)
  await page.click('button[aria-label="右侧面板"]'); await wait(500)
  assert.equal(await page.locator('[data-quoted]').count(), 0, '收起再打开不会又带上旧引文')
  await page.click('button[aria-label="右侧面板"]'); await wait(500)
})
await test('翻译页：段落菜单、编辑译文、覆盖手改前确认、去编辑页改原文', async () => {
  await open('翻译')
  await page.getByText('译文2', { exact: true }).first().click({ button: 'right' })
  assert.deepEqual(await menu(), ['复制原文', '复制译文', '引用到 Agent 对话', '编辑译文', '重新翻译此段', '去编辑页改原文'])
  await page.screenshot({ path: join(data, 'menu-pair.png') })
  await choose('重新翻译此段')
  await page.getByRole('alertdialog').waitFor(); await page.getByRole('button', { name: '取消' }).click(); await page.getByRole('alertdialog').waitFor({ state: 'detached' })
  await page.getByText('译文2', { exact: true }).first().click({ button: 'right' }); await menu(); await choose('编辑译文')
  const area = page.locator('[data-col="b"] textarea'); await area.waitFor()
  assert.equal(await area.inputValue(), '译文2')
  await area.click({ button: 'right' }); await menu(); await press('Escape')
  assert.equal(await area.count(), 1, '菜单开关不结束译文编辑')
  await area.focus(); await press('Escape'); await area.waitFor({ state: 'detached' })
  await page.getByText('译文3', { exact: true }).first().click({ button: 'right' }); await menu(); await choose('去编辑页改原文')
  await page.waitForSelector('.yi-row-cm'); assert.equal((await editorText()).trim(), B[2])
})

console.log(`E2E 选择 OK：${count} 项`)
await app.close()
