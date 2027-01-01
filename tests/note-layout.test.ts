import { describe, expect, it } from 'vitest'
import { duplicateRows, endOf, imageLook, moveTo, parseValign, sectionOf, setImageLook, setValign, shift, shiftColumn, tidyColumns } from '@shared/columns'
import { setTextAlign, textAlign, captionOf } from '@shared/captions'
import { indentItems, kindOf, noteBlocks, rearrange, renumber, turnInto } from '@shared/note-blocks'
import { alignColumn, columnAligns, duplicateRow, insertColumn, layoutOf, moveColumn, moveRow, removeColumn, setLooks, sortRows } from '@shared/table-layout'
import { composePage, embedLink, embedName, embedOf, embedUrl, isEmbedPath, legacySource, libsIn } from '@shared/embed'
import { htmlTools, type HtmlDraft } from '../src/main/agent/html-tools'
import { editNote } from '@shared/notes'
import { absolutePaths, relativePaths, relinkImages } from '@shared/export'
import { styleTools } from '../src/main/agent/note-tools'

const parts = (t: string) => noteBlocks(t).map((s) => t.slice(s.from, s.to))
const apply = (t: string, next: string[]) => rearrange(t, noteBlocks(t), renumber(next, parts(t))).text

describe('列表一条算一段', () => {
  const t = '1. 甲\n2. 乙\n   - 里\n3. 丙\n\n尾\n'
  it('分段、换序、重新编号', () => {
    expect(parts(t)).toEqual(['1. 甲', '2. 乙\n   - 里', '3. 丙', '尾'])
    expect(apply(t, shift(parts(t), [2], -1)!)).toBe('1. 甲\n2. 丙\n3. 乙\n   - 里\n\n尾\n')
    expect(apply(t, parts(t))).toBe(t)
  })
  it('没动过的编号不碰', () => expect(renumber(['1. a', '1. b', 'x', 'y'], ['1. a', '1. b', 'y', 'x'])).toEqual(['1. a', '1. b', 'x', 'y']))
  it('缩进', () => {
    expect(indentItems(['1. 甲', '2. 乙', '   续'], 1, 1, 1)).toEqual(['1. 甲', '   2. 乙', '      续'])
    expect(indentItems(['- 甲', '  - 乙', '    - 丙'], 1, 1, -1)).toEqual(['- 甲', '- 乙', '  - 丙'])
    expect(indentItems(['- 甲'], 0, 0, 1)).toEqual(['- 甲'])
    expect(indentItems(['字'], 0, 0, 1)).toBeNull()
  })
})
describe('整节', () => {
  const b = ['# 题', '## 一', 'a', '### 小', 'b', '## 二', 'c']
  it('范围', () => { expect(sectionOf(b, 1)).toEqual([1, 2, 3, 4]); expect(sectionOf(b, 3)).toEqual([3, 4]); expect(sectionOf(b, 2)).toEqual([2]); expect(sectionOf(b, 0)).toHaveLength(7) })
  it('越过隔壁一整节', () => {
    expect(shift(b, [5, 6], -1)).toEqual(['# 题', '## 二', 'c', '## 一', 'a', '### 小', 'b'])
    expect(shift(b, [1, 2, 3, 4], 1)).toEqual(['# 题', '## 二', 'c', '## 一', 'a', '### 小', 'b'])
    expect(shift(b, [5, 6], 1)).toBeNull()
    expect(moveTo(b, [5, 6], 1, 'before')).toEqual(['# 题', '## 二', 'c', '## 一', 'a', '### 小', 'b'])
  })
})
describe('并排', () => {
  const g = ['前', '<!-- columns: 1 2 -->', 'a', '<!-- column -->', 'b', '<!-- /columns -->', '后']
  it('上下对齐留得住', () => {
    const m = setValign(g, 2, 'middle')
    expect(m[1]).toBe('<!-- columns: 1 2 valign=middle -->')
    expect(parseValign(tidyColumns(shiftColumn(m, 2, 1)!).blocks[1])).toBe('middle')
    expect(shiftColumn(m, 2, 1)!.slice(1, 5)).toEqual(['<!-- columns: 2 1 valign=middle -->', 'b', '<!-- column -->', 'a'])
    expect(setValign(m, 2, 'top')).toEqual(g)
  })
  it('整段越过一整组', () => { expect(shift(g, [0], 1)).toEqual([...g.slice(1, 6), '前', '后']); expect(shift(g, [6], -1)).toEqual(['前', '后', ...g.slice(1, 6)]) })
  it('整节里有并排、文末有脚注', () => {
    const t = ['## 一', 'x', '## 二', ...g.slice(1, 6), '[^a]: 注']
    expect(sectionOf(t, 2)).toEqual([2, 4, 6])
    expect(moveTo(t, sectionOf(t, 2), 0, 'before')).toEqual(['## 二', ...g.slice(1, 6), '## 一', 'x', '[^a]: 注'])
    expect(moveTo(t, sectionOf(t, 0), endOf(t), 'after')).toEqual(['## 二', ...g.slice(1, 6), '## 一', 'x', '[^a]: 注'])
    expect(duplicateRows(g, [2, 4])).toEqual([...g.slice(0, 6), ...g.slice(1, 7)])
  })
  it('复制', () => expect(duplicateRows(['a', 'b', 'c'], [0, 1])).toEqual(['a', 'b', 'a', 'b', 'c']))
})
describe('样子', () => {
  it('图片', () => {
    expect(setImageLook('![](a.png)', { align: 'left', width: 40 })).toBe('![](a.png)\n<!-- image: width=40% align=left -->')
    expect(setImageLook('![](a.png)\n<!-- image: width=40% align=left -->', { align: 'center', width: null })).toBe('![](a.png)')
    expect(imageLook('![](a.png)\n<!-- image: align=right -->')).toEqual({ width: null, align: 'right' })
  })
  it('文字对齐', () => { const t = setTextAlign('话', 'center'); expect(textAlign(t)).toBe('center'); expect(captionOf(t)).toBeNull(); expect(setTextAlign(t, 'left')).toBe('话') })
  it('转换', () => {
    expect(turnInto('a\nb', 'quote')).toBe('> a\n> b'); expect(turnInto('> a\n> b', 'text')).toBe('a\nb')
    expect(turnInto('## a', 'bullet')).toBe('- a'); expect(turnInto('- a', 'h1')).toBe('# a'); expect(turnInto('a', 'ordered')).toBe('1. a')
    for (const x of ['| a |\n|---|', '$$\nx\n$$', '```\nx\n```', '![](a.png)', '<!-- column -->', '---']) expect(kindOf(x)).toBeNull()
  })
})
describe('表格', () => {
  const t = '| n | v |\n| --- | --- |\n| b | 10 |\n| a | 9 |\n| c |  |\n<!-- table: widths=30,70 -->'
  it('对齐、换序、排序、列宽', () => {
    expect(columnAligns(alignColumn(t, 1, 'right')!)).toEqual([null, 'right'])
    expect(moveRow(t, 1, 1)).toContain('| a | 9 |\n| b | 10 |'); expect(moveRow(t, 1, -1)).toBeNull(); expect(moveRow(t, 3, 1)).toBeNull()
    expect(layoutOf(moveColumn(t, 0, 1)!)?.widths).toEqual([70, 30])
    expect(sortRows(t, 1, 1)).toContain('| a | 9 |\n| b | 10 |\n| c |  |'); expect(sortRows(t, 1, -1)).toContain('| b | 10 |\n| a | 9 |\n| c |  |')
    expect(duplicateRow(t, 1)).toContain('| b | 10 |\n| b | 10 |')
    expect(layoutOf(insertColumn(t, 1)!)?.widths).toHaveLength(3); expect(layoutOf(removeColumn(t, 0)!)?.widths).toEqual([100])
    expect(setLooks(t, { widths: [] })).not.toContain('widths')
  })
})
describe('笔记里的网页', () => {
  it('链接', () => {
    expect(embedOf('[学习率](html/学习率-1.html)')).toEqual({ title: '学习率', path: 'html/学习率-1.html' })
    expect(embedOf('[学习率](widgets/学习率-1.html)')?.path).toBe('widgets/学习率-1.html')
    for (const x of ['字 [a](html/a.html)', '[a](html/../a.html)', '[a](html/b/a.html)', '[a](assets/a.html)', '[a](https://x/html/a.html)']) expect(embedOf(x)).toBeNull()
    expect(isEmbedPath('html/a/b.html')).toBe(false); expect(isEmbedPath('html/..%2fa.html')).toBe(false)
    expect(embedName('../学习率: β₁/x')).toMatch(/^[\p{L}\p{N}-]+$/u); expect(embedOf(embedLink('a]b', 'html/a-1.html'))?.title).toBe('a b')
    expect(embedUrl('论文', 'html/a.html')).toBe(`yi-html://w/${encodeURIComponent('论文')}/a.html`); expect(embedUrl('d', 'widgets/a.html')).toBe('yi-html://w/d/widgets/a.html')
  })
  it('一段或整页都能合成，打底的东西在最前', () => {
    const f = composePage('<t>', '<p>x</p>')
    expect(f).toContain('&lt;t&gt;'); expect(f).toContain('postMessage'); expect(f.indexOf('@layer yi')).toBeLessThan(f.indexOf('<p>x'))
    const full = composePage('t', '<!doctype html><html><head><script>1</script></head><body>y</body></html>', { live: false })
    expect(full.indexOf('Content-Security-Policy')).toBeLessThan(full.indexOf('<script>1')); expect(full).not.toContain('postMessage')
  })
  it('自带的库换成内容，别的不动', () => {
    const src = '<script src="lib/d3.js"></script><script src="https://x/lib/d3.js"></script>'
    expect(libsIn(src)).toEqual(['d3']); expect(composePage('t', src, { libs: { d3: '<script>$&1</script>' } })).toContain('<script>$&1</script><script src="https://x')
  })
  it('以前的文件剥掉外面那层', () => {
    const head = '<meta charset="utf-8">\n<meta http-equiv="Content-Security-Policy" content="default-src \'none\'">\n<title>t</title>\n<style>\n:root{}\n</style>'
    expect(legacySource(`<!doctype html>\n<html lang="zh">\n<head>\n${head}\n</head>\n<body>\n<p>x</p>\n</body>\n</html>\n`)).toBe('<p>x</p>')
    expect(legacySource(`<html><head>\n${head}<style>b{}</style></head><body>y</body></html>`)).toBe('<html><head><style>b{}</style></head><body>y</body></html>')
  })
  it('导出、复制带上路径', () => {
    const md = '[a](html/a-1.html)\n\n[b](widgets/a-1.html)\n\n![](assets/x.png)'
    expect(relinkImages(md, 'n')).toEqual({ text: '[a](n/html/a-1.html)\n\n[b](n/a-1.html)\n\n![](n/x.png)', images: ['x.png'], pages: ['html/a-1.html', 'widgets/a-1.html'] })
    expect(relativePaths(absolutePaths(md, '/库/a b'), '/库/a b')).toBe(md)
  })
})
describe('写网页的工具', () => {
  const setup = (note: string, found: { broken: string[]; flaws: string[] } = { broken: [], flaws: [] }) => {
    const s = { note, files: {} as Record<string, string>, drafts: {} as Record<string, HtmlDraft>, checks: 0 }
    const tools = htmlTools({
      notes: async () => s.note, editNotes: async (e) => { const r = editNote(s.note, e); if ('error' in r) throw new Error(r.error); s.note = r.text }, changeNotes: async (f) => { s.note = f(s.note) },
      addHtml: async (t, h) => { const p = `html/${embedName(t)}-${Object.keys(s.files).length + 1}.html`; s.files[p] = h; return p }, readHtml: async (p) => { if (!(p in s.files)) throw new Error('没有'); return s.files[p] },
      draft: async (n) => s.drafts[n] ?? null, saveDraft: async (n, d) => { if (d) s.drafts[n] = d; else delete s.drafts[n] },
      check: async () => { s.checks++; return { ...found, shots: [] } }
    })
    return { s, run: (name: string, p: object) => tools.find((t) => t.name === name)!.execute('1', p as never, undefined as never) }
  }
  it('写、改、放，改已有的原地换上', async () => {
    const { s, run } = setup('甲\n\n乙\n')
    await run('write_html', { name: '图', html: '<p>一</p>' }); await run('preview_html', { name: '图' })
    await run('place_html', { name: '图', after: '甲' })
    expect(s.checks).toBe(1); expect(s.note).toBe('甲\n\n[图](html/图-1.html)\n\n乙\n'); expect(s.drafts).toEqual({})
    await run('edit_html', { name: 'html/图-1.html', edits: [{ find: '一', replace: '二' }] })
    expect(s.note).toContain('图-1.html')
    await run('place_html', { name: 'html/图-1.html' })
    expect(s.note).toBe('甲\n\n[图](html/图-2.html)\n\n乙\n'); expect(s.files['html/图-1.html']).toBe('<p>一</p>'); expect(s.files['html/图-2.html']).toBe('<p>二</p>')
  })
  it('坏的放不进去；看着不对的要说明理由；位置不对不留下文件', async () => {
    const bad = setup('甲', { broken: ['x is not defined'], flaws: [] }); await bad.run('write_html', { name: 'a', html: 'x' })
    await expect(bad.run('place_html', { name: 'a', ignore: '没事' })).rejects.toThrow('x is not defined')
    const odd = setup('甲', { broken: [], flaws: ['字太小'] }); await odd.run('write_html', { name: 'a', html: 'x' })
    await expect(odd.run('place_html', { name: 'a' })).rejects.toThrow('字太小')
    await expect(odd.run('place_html', { name: 'a', ignore: '装饰', after: '没有这段' })).rejects.toThrow(); expect(odd.s.files).toEqual({})
    await odd.run('place_html', { name: 'a', ignore: '装饰' }); expect(odd.s.note).toContain('[a](html/a-1.html)')
  })
})
describe('AI 排版的改动', () => {
  it('笔记没变就整份换；用户同时改了别处也放得对；改到同一处以用户为准', () => {
    const edit = { type: 'layout' as const, from: '甲\n\n乙\n\n丙', text: '甲\n\n丙\n\n乙' }
    expect(editNote(edit.from, edit)).toMatchObject({ text: edit.text })
    expect(editNote('新的一行\n\n' + edit.from, edit)).toMatchObject({ text: '新的一行\n\n' + edit.text })
    expect(editNote('甲\n\n乙改\n\n丙', edit)).toHaveProperty('error')
  })
  it('工具只动记号', async () => {
    let blocks = ['# 题', '话', '| 名称 | b |\n|---|---|\n| 1 | 2 |', '![](assets/a.png)']
    const [move, style, table] = styleTools(async (fn) => { const r = fn(blocks); blocks = r.next; return { content: [{ type: 'text', text: r.said }], details: {} } }, '_notes', '笔记')
    const run = (t: typeof move, p: unknown) => t.execute('1', p as never, undefined as never, undefined as never)
    await run(move, { blocks: ['话'], after: 'assets/a.png' }); expect(blocks.at(-1)).toBe('话')
    await run(style, { blocks: ['话'], as: 'quote', align: 'center' }); expect(blocks.at(-1)).toBe('> 话\n<!-- text: align=center -->')
    await run(style, { blocks: ['assets/a.png'], width: 50 }); expect(blocks[2]).toContain('width=50%')
    await run(table, { table: '名称', align: ['', 'right'], lines: 'grid', widths: [1, 3] }); expect(blocks[1]).toBe('| 名称 | b |\n| --- | ---: |\n| 1 | 2 |\n<!-- table: lines=grid widths=25,75 -->')
    await expect(run(style, { blocks: ['名称'], as: 'h1' })).rejects.toThrow(); await expect(run(table, { table: '没有这张表' })).rejects.toThrow()
  })
})
