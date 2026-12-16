import { describe, expect, it } from 'vitest'
import { footnotesLast } from '../src/shared/footnotes'
import { joinBlocks, mergeUp, orderedRange, replaceSelection, selectionText, settleRow, type Sel } from '../src/shared/rows'

const blocks = ['alpha', 'bravo', 'charlie', 'delta']
const order = [0, 1, 2, 3]
const sel = (a: number, ao: number, b: number, bo: number): Sel => ({ anchor: { row: a, off: ao }, focus: { row: b, off: bo } })

describe('跨段选区', () => {
  it('正反两个方向结果一致', () => {
    expect(selectionText(blocks, order, sel(0, 2, 2, 3))).toBe('pha\n\nbravo\n\ncha')
    expect(selectionText(blocks, order, sel(2, 3, 0, 2))).toBe('pha\n\nbravo\n\ncha')
    expect(orderedRange(order, sel(1, 4, 1, 1)).from.off).toBe(1)
  })
  it('段内选区与空选区', () => {
    expect(selectionText(blocks, order, sel(1, 1, 1, 3))).toBe('ra')
    expect(selectionText(blocks, order, sel(1, 2, 1, 2))).toBe('')
    expect(replaceSelection(blocks, order, sel(1, 2, 1, 2), 'X').blocks[1]).toBe('brXavo')
  })
  it('替换把首尾接成一段，光标停在插入内容之后', () => {
    const r = replaceSelection(blocks, order, sel(0, 2, 2, 3), 'X')
    expect(r.blocks).toEqual(['alXrlie', 'delta'])
    expect(r.caret).toEqual({ row: 0, off: 3 })
  })
  it('全选删除留下一个空段，落盘为空', () => {
    const r = replaceSelection(blocks, order, sel(0, 0, 3, 5), '')
    expect(r.blocks).toEqual([''])
    expect(joinBlocks(r.blocks)).toBe('')
  })
  it('注释排在文末时按显示顺序取文与删除，没选中的注释保留', () => {
    const doc = ['one', '[^1]: note', 'two', 'three']
    const shown = footnotesLast([0, 1, 2, 3], (i) => doc[i])
    expect(selectionText(doc, shown, sel(0, 1, 3, 2))).toBe('ne\n\ntwo\n\nth')
    expect(replaceSelection(doc, shown, sel(0, 1, 3, 2), '')).toEqual({ blocks: ['oree', '[^1]: note'], caret: { row: 0, off: 1 } })
    expect(replaceSelection(doc, shown, sel(3, 5, 1, 10), '').blocks).toEqual(['one', 'two', 'three'])
  })
})

describe('段首退格合并', () => {
  it('并入上一段', () => {
    expect(mergeUp(blocks, order, 2)).toEqual({ blocks: ['alpha', 'bravocharlie', 'delta'], caret: { row: 1, off: 5 } })
  })
  it('第一段无事发生', () => expect(mergeUp(blocks, order, 0)).toBeNull())
  it('代码、公式、表格、图片、注释不硬拼，只挪光标', () => {
    for (const sealed of ['```\ncode\n```', '$$\nx\n$$', '| a |\n|---|', '<table></table>', '![f](a.png)', '[^1]: n']) {
      for (const doc of [[sealed, 'text'], ['text', sealed]]) expect(mergeUp(doc, [0, 1], 1)).toEqual({ blocks: doc, caret: { row: 0, off: doc[0].length } })
    }
  })
  it('空段直接删掉，哪怕上一段是代码', () => {
    expect(mergeUp(['```\nc\n```', ''], [0, 1], 1)?.blocks).toEqual(['```\nc\n```'])
  })
})

describe('离开段落时整理', () => {
  it('空行拆段，位置跟着走', () => {
    const r = settleRow(['a', 'one\n\ntwo', 'z'], 1)
    expect(r.blocks).toEqual(['a', 'one', 'two', 'z'])
    expect(r.map({ row: 1, off: 7 })).toEqual({ row: 2, off: 2 })
    expect(r.map({ row: 2, off: 1 })).toEqual({ row: 3, off: 1 })
    expect(r.map({ row: 0, off: 1 })).toEqual({ row: 0, off: 1 })
  })
  it('空段删掉', () => {
    const r = settleRow(['a', '  ', 'z'], 1)
    expect(r.blocks).toEqual(['a', 'z'])
    expect(r.map({ row: 2, off: 1 })).toEqual({ row: 1, off: 1 })
  })
  it('没有变化时原样返回', () => expect(settleRow(blocks, 1).blocks).toBe(blocks))
})
