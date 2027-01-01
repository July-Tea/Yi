import { describe, expect, it } from 'vitest'
import { insertColumn, insertRow, layoutOf, moveColumn, pipeGrid, removeColumn, removeRow, tableShare } from '@shared/table-layout'

const t = '| a | b | c |\n|:--|---|--:|\n| 1 | 2 | 3 |\n| 4 | 5 | 6 |\n<!-- table: header=2 merge=A1:B1,C3:C3,A2:A3 lines=grid rules=2 -->'
describe('增删行列', () => {
  it('加一行：别的行一个字不动，合并和横线跟着挪', () => {
    const r = insertRow(t, 3)!
    expect(r.split('\n').slice(0, 5)).toEqual([...t.split('\n').slice(0, 4), '|  |  |  |'])
    expect(insertRow(t, 1)!.split('\n')[2]).toBe('|  |  |  |')
    expect(layoutOf(insertRow(t, 1)!)).toMatchObject({ header: 3, merges: [{ r: 0, c: 0, rows: 1, cols: 2 }, { r: 2, c: 0, rows: 2, cols: 1 }], rules: [3], lines: 'grid' })
    expect(layoutOf(insertRow(t, 2)!)!.merges[1]).toEqual({ r: 1, c: 0, rows: 3, cols: 1 })
    expect(insertRow(t, 0)).toBeNull()
  })
  it('只有表头的表也能加行', () => expect(insertRow('| a |\n|---|', 1)).toBe('| a |\n|---|\n|  |'))
  it('删一行', () => {
    expect(pipeGrid(removeRow(t, 1)!)).toEqual([['a', 'b', 'c'], ['4', '5', '6']])
    expect(layoutOf(removeRow(t, 2)!)!.merges).toEqual([{ r: 0, c: 0, rows: 1, cols: 2 }])
    expect(removeRow(t, 0)).toBeNull()
  })
  it('加一列、删一列，对齐留着，转义的竖线不拆', () => {
    expect(insertColumn('| a\\|x | b |\n|:-:|--:|\n| 1 |', 1)).toBe('| a\\|x |  | b |\n| :-: | --- | --: |\n| 1 |  |  |')
    expect(layoutOf(insertColumn(t, 1)!)!.merges[0]).toEqual({ r: 0, c: 0, rows: 1, cols: 3 })
    expect(pipeGrid(removeColumn(t, 1)!)).toEqual([['a', 'c'], ['1', '3'], ['4', '6']])
    expect(layoutOf(removeColumn(t, 1)!)!.merges).toEqual([{ r: 1, c: 0, rows: 2, cols: 1 }])
    expect(removeColumn('| a |\n|---|\n| 1 |', 0)).toBeNull()
  })
  it('加了再删，回到原样', () => { for (const at of [1, 2, 3]) expect(removeRow(insertRow(t, at)!, at)!.split('\n').slice(0, 4)).toEqual(t.split('\n').slice(0, 4)) })
})

it('列宽加起来不到一栏的，增删列以后整张表还是那么宽', () => {
  const s = '| a | b |\n|---|---|\n| 1 | 2 |\n<!-- table: widths=20,40 -->'
  const total = (b: string | null) => layoutOf(b!)!.widths!.reduce((a, b) => a + b, 0)
  expect(total(insertColumn(s, 1))).toBeCloseTo(60, 0)
  expect(total(removeColumn(s, 0))).toBeCloseTo(60, 0)
  expect([tableShare([20, 40]), tableShare([1, 1, 2]), tableShare([40, 30, 30])]).toEqual([60, 100, 100])
})
describe('增删行列时，局部横线和表头对齐跟着挪', () => {
  const p = '| a | b | c |\n|---|---|---|\n| 1 | 2 | 3 |\n| 4 | 5 | 6 |\n| 7 | 8 | 9 |\n<!-- table: rules=2B-C headalign=left,,right decimal=B band=left -->'
  const note = (s: string | null) => s!.split('\n').at(-1)
  it('行', () => {
    expect(note(insertRow(p, 1))).toContain('rules=3B-C')
    expect(note(insertRow(p, 3))).toContain('rules=2B-C')
    expect(note(removeRow(p, 1))).toContain('rules=1B-C')
  })
  it('列', () => {
    expect(note(insertColumn(p, 0))).toBe('<!-- table: rules=2C-D headalign=,left,,right decimal=C band=left -->')
    expect(note(insertColumn(p, 2))).toBe('<!-- table: rules=2B-D headalign=left,,,right decimal=B band=left -->')
    expect(note(removeColumn(p, 1))).toBe('<!-- table: rules=2B headalign=left,right band=left -->')
    expect(note(removeColumn(removeColumn(p, 1)!, 1))).toBe('<!-- table: headalign=left band=left -->')
    expect(note(moveColumn(p, 0, 1))).toContain('headalign=,left,right decimal=A')
  })
})
