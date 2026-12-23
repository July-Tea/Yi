import { describe, expect, it } from 'vitest'
import { arrange, besideNext, dissolve, groupsOf, hiddenRows, imageWidth, place, resize, rowOf, setImageWidth, tidyColumns, unitOf, widthsText, withoutMarkers } from '@shared/columns'
import { splitParagraphs } from '@shared/paragraphs'
import { joinBlocks, mergeUp, selectionText } from '@shared/rows'
import { buildRows, hashOf } from '../src/main/pairing'
import { verify } from '../src/main/verify'
import { gate } from '../src/main/agent/check'
import { parseTree } from '../src/renderer/src/lib/markdown-tree'
import type { Element, Root } from 'hast'

const O = '<!-- columns: 1 1 -->', S = '<!-- column -->', C = '<!-- /columns -->'
const a = '![](assets/a.png)', b = '![](assets/b.png)', c = '![](assets/c.png)', d = '![](assets/d.png)'
const find = (n: Root | Element, cls: string): Element[] => n.children.flatMap((x) => (x.type === 'element' ? [...((x.properties.className as string[] | undefined)?.includes(cls) ? [x] : []), ...find(x, cls)] : []))

describe('并排：格式', () => {
  it('标记自成一段，紧挨着正文写也一样；没配成对的不算', () => {
    expect(splitParagraphs(`前文\n${O}\n${a}\n${S}\n${b}\n${C}\n后文`)).toEqual(['前文', O, a, S, b, C, '后文'])
    expect(groupsOf([O, a, S, b, C])).toEqual([{ open: 0, close: 4, widths: [1, 1], columns: [[1], [3]] }])
    expect(groupsOf([O, a, S, b])).toEqual([])
    expect(groupsOf([a, S, C])).toEqual([])
    expect(groupsOf([O, a, O, a, S, b, C])[0].open).toBe(2)
    expect([...hiddenRows(['x', O, a, S, b, C, S])]).toEqual([1, 5, 3])
    expect(splitParagraphs('```\n<!-- column -->\n```')).toHaveLength(1)
  })
  it('宽度：等宽写 1，比例留着，拖出来的取整', () => {
    expect([widthsText([33.3, 33.3, 33.4]), widthsText([2, 1]), widthsText([61.7, 38.3])]).toEqual(['1 1 1', '2 1', '62 38'])
  })
  it('译文不受影响：标记原样保留，别的段落哈希不变', () => {
    const para = 'The treated group grew faster than the control.'
    const record = { language: '中文', model: 'm', entries: [{ hash: hashOf(para), text: '处理组比对照组增长得更快。' }, null] }
    const rows = buildRows([O, a, S, para, C].join('\n\n'), record)
    expect(rows.filter((r) => r.status !== 'done')).toEqual([])
    expect(rows[3].translation).toBe('处理组比对照组增长得更快。')
    expect(rows[0]).toMatchObject({ verbatim: true, translation: O })
  })
  it('校验不把标记当内容', () => {
    const text = `Some long paragraph with quite a few ordinary words that must be kept in the output at all times.\n\n${a}\n\n${b}\n`
    const after = joinBlocks(arrange(splitParagraphs(text), [[1], [2]]))
    expect([verify(text, after).ok, gate(text, after, text)]).toEqual([true, []])
  })
})

describe('并排：改动', () => {
  const doc = ['x', a, b, c, 'y']
  it('拖到左右成组，再拖成三栏、四栏，第五张放不下', () => {
    const two = place(doc, [2], { at: 1, side: 'right' })!
    expect(two).toEqual(['x', O, a, S, b, C, c, 'y'])
    const three = place(two, [6], { at: 4, side: 'right' })!
    expect(three).toEqual(['x', '<!-- columns: 1 1 1 -->', a, S, b, S, c, C, 'y'])
    const four = place([...three, d, 'z'], [9], { at: 2, side: 'left' })!
    expect(groupsOf(four)[0].columns).toHaveLength(4)
    expect(place(four, [four.indexOf('z')], { at: four.indexOf(a), side: 'left' })).toBeNull()
  })
  it('拖出来就取消并排，换栏的先后时宽度跟着走', () => {
    const two = ['x', '<!-- columns: 2 1 -->', a, S, b, C, 'y']
    expect(place(two, [2], { at: 6, side: 'after' })).toEqual(['x', b, 'y', a])
    expect(place(two, [2], { at: 4, side: 'right' })).toEqual(['x', '<!-- columns: 1 2 -->', b, S, a, C, 'y'])
    expect(place(two, [6], { at: 4, side: 'after' })).toEqual(['x', '<!-- columns: 2 1 -->', a, S, b, 'y', C])
  })
  it('没变化、落在自己身上返回 null', () => {
    expect(place(doc, [1], { at: 1, side: 'left' })).toBeNull()
    expect(place(doc, [2], { at: 1, side: 'after' })).toBeNull()
  })
  it('图注跟着图走；几张图共用一条图注时不跟', () => {
    const cap = (n: number) => `> Figure ${n}. Growth`
    const own = [a, cap(1), b, cap(2)]
    expect([unitOf(own, 0), unitOf(own, 2)]).toEqual([[0, 1], [2, 3]])
    expect([unitOf([cap(1), a, cap(2), b], 1), unitOf([cap(1), a, cap(2), b], 3)]).toEqual([[0, 1], [2, 3]])
    expect([unitOf([a, b, c, cap(1)], 2), unitOf([a, b, c, cap(1)], 0)]).toEqual([[2], [0]])
    expect(unitOf([O, a, S, b, C, c, cap(1)], 5)).toEqual([5])
    expect(unitOf(['> Table 1. Means', '| a |\n|---|\n| 1 |', '> Notes: robust.'], 1)).toEqual([0, 1, 2])
    expect(place(own, unitOf(own, 2), { at: 0, side: 'right' }, unitOf(own, 0))).toEqual([O, a, cap(1), S, b, cap(2), C])
  })
  it('下一段是题注时，连它的表一起并排', () => {
    const list = ['para', '> Table 1. Means', '| a |\n|---|\n| 1 |', 'z']
    expect(besideNext(list, 0)).toEqual([O, 'para', S, list[1], list[2], C, 'z'])
    expect(besideNext(list, 1)).toEqual(['para', O, list[1], list[2], S, 'z', C])
    expect(rowOf(['# H', 'x'], [0, 1])).toBeNull()
    expect(besideNext(['x', '# H'], 0)).toBeNull()
  })
  it('整组排好、解开、调宽度', () => {
    const three = arrange(doc, [[1], [2], [3]])
    expect(three).toEqual(['x', '<!-- columns: 1 1 1 -->', a, S, b, S, c, C, 'y'])
    expect(dissolve(three, 4)).toEqual(doc)
    expect(resize(three, 2, [50, 25, 25])[1]).toBe('<!-- columns: 50 25 25 -->')
    // 已经在别的组里的，先解开再排
    expect(arrange(three, [[2], [4]], [2, 1])).toEqual(['x', '<!-- columns: 2 1 -->', a, S, b, C, c, 'y'])
    expect(withoutMarkers(three)).toEqual(doc)
  })
  it('删空一栏后收拾干净，段号跟着换算', () => {
    expect(tidyColumns(['x', O, a, S, C, 'y'], 5)).toEqual({ blocks: ['x', a, 'y'], row: 2 })
    expect(tidyColumns([O, S, a, S, b, C], 4)).toEqual({ blocks: [O, a, S, b, C], row: 3 })
    expect(tidyColumns(['<!-- columns: 2 1 1 -->', a, S, S, c, C]).blocks).toEqual(['<!-- columns: 2 1 -->', a, S, c, C])
    expect(tidyColumns([O, S, C]).blocks).toEqual([])
  })
  it('跨段编辑：不同栏的文字不接到一起；整组复制带上标记', () => {
    const list = ['x', O, 'left', S, 'right', C, 'y']
    const order = [0, 2, 4, 6]
    expect(mergeUp(list, order, 4)!.blocks).toBe(list)
    const all = selectionText(list, order, { anchor: { row: 0, off: 0 }, focus: { row: 6, off: 1 } })
    expect(splitParagraphs(all)).toEqual(list)
    expect(selectionText(list, order, { anchor: { row: 4, off: 0 }, focus: { row: 6, off: 1 } })).toBe('right\n\ny')
  })
  it('图片大小', () => {
    const half = setImageWidth(a, 49.6)!
    expect([half, imageWidth(half), setImageWidth(half, null)]).toEqual([`${a}\n<!-- image: width=50% -->`, 50, a])
    expect(setImageWidth('text', 50)).toBeNull()
    expect(buildRows(half, null)[0].verbatim).toBe(true)
    expect(unitOf([half, '> Figure 1. G'], 0)).toEqual([0, 1])
  })
})

describe('并排：显示', () => {
  it('包成几栏，行号还在；图片大小成了样式', () => {
    const tree = parseTree(['x', '<!-- columns: 2 1 -->', `${a}\n<!-- image: width=40% -->`, S, '| a |\n|---|\n| 1 |', C, 'y'].join('\n\n'))
    const [group] = find(tree, 'yi-columns')
    expect(group.properties).toMatchObject({ dataLine: 3, style: 'grid-template-columns: minmax(0, 2fr) minmax(0, 1fr)' })
    expect(find(group, 'yi-column').map((c) => (c.children.find((x) => x.type === 'element') as Element).properties.dataLine)).toEqual([5, 10])
    expect(find(group, 'yi-sized')[0].properties.style).toBe('width: 40%')
    expect(find(group, 'yi-table')).toHaveLength(1)
  })
  it('没配成对的照常往下排；稿子里自己写的样式进不来', () => {
    expect(find(parseTree([O, a, S, b].join('\n\n')), 'yi-columns')).toHaveLength(0)
    const raw = JSON.stringify(parseTree('<div data-columns="1 1;x" style="position:fixed">x</div>'))
    expect(raw).not.toContain('fixed')
  })
})
