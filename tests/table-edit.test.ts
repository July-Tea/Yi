import { describe, expect, it } from 'vitest'
import { insertColumn, insertRow, layoutOf, pipeGrid, removeColumn, removeRow } from '@shared/table-layout'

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
