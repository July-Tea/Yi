import { describe, expect, it } from 'vitest'
import { cellAt, cellOffset, cellText, replaceCell, tableCells } from '../src/shared/table-cells'

const texts = (t: string) => tableCells(t)?.map((c) => cellText(t, c))
const put = (t: string, i: number, v: string) => replaceCell(t, tableCells(t)![i], v)

describe('Markdown 表格', () => {
  const t = 'Table 1\n| Name | N |\n|:---|--:|\n| a<br>b | 1 |\n|  | $x\\|y$ |'
  it('按显示顺序取出每一格，<br> 显示成换行', () => expect(texts(t)).toEqual(['Name', 'N', 'a\nb', '1', '', '$x\\|y$']))
  it('只改这一格，其余一个字符不动', () => {
    expect(put(t, 3, '42')).toBe(t.replace('| 1 |', '| 42 |'))
    expect(put(t, 4, 'new')).toBe(t.replace('|  | $x', '| new | $x'))
  })
  it('换行写成 <br>，竖线转义，已转义的不重复', () => {
    expect(put(t, 3, 'a\nb|c\\|d')).toContain('| a<br>b\\|c\\|d |')
    expect(texts(put(t, 3, 'x\\'))).toHaveLength(6)
  })
  it('原样写回不改变任何内容', () => {
    for (const i of [0, 1, 2, 3, 4, 5]) expect(put(t, i, texts(t)![i])).toBe(t)
  })
  it('缺的格子补上竖线；没有外侧竖线的表也行', () => {
    const short = '| a | b | c |\n|---|---|---|\n| 1 |'
    expect(texts(put(short, 5, 'z'))).toEqual(['a', 'b', 'c', '1', '', 'z'])
    const bare = 'a | b\n--- | ---\n1 | 2'
    expect(texts(bare)).toEqual(['a', 'b', '1', '2'])
    expect(texts(put(bare, 2, '- x'))).toEqual(['a', 'b', '- x', '2'])
    expect(texts(put(bare, 3, ''))).toEqual(['a', 'b', '1', ''])
  })
})

describe('HTML 表格', () => {
  const t = '<table>\n<tr><th colspan="2">H &gt; 1</th></tr>\n<tr><td>a<br/>b</td><td title="x>y"> 2 </td></tr>\n<tr><td></td><td>long\n  text</td></tr></table>'
  it('合并格、属性、空格子', () => expect(texts(t)).toEqual(['H &gt; 1', 'a\nb', '2', '', 'long text']))
  it('只改这一格', () => {
    expect(put(t, 2, '<b>3</b>')).toBe(t.replace(' 2 ', ' <b>3</b> '))
    expect(texts(put(t, 3, 'x'))![3]).toBe('x')
  })
  it('写进表格标签不会拆坏表格', () => expect(texts(put(t, 2, '</td></table><!--'))).toHaveLength(5))
  it('省略结束标签也认得；表中表、没写完的不认', () => {
    expect(texts('<table><tr><td>a<td>b<tr><td>c</table>')).toEqual(['a', 'b', 'c'])
    expect(tableCells('<table><tr><td><table></table></td></tr></table>')).toBeNull()
    expect(tableCells('<table><tr><td>a')).toBeNull()
  })
})

it('不是表格', () => {
  for (const t of ['a | b', 'text', '```\n| a |\n|---|\n```', '$$\n|x|\n$$']) expect(tableCells(t)).toBeNull()
})

it('格内光标与源码偏移互换', () => {
  const t = '| Name | N |\n|---|---|\n| ab<br>cd | 1 |\n|  | x |'
  const cells = tableCells(t)!
  for (const [n, caret] of [[0, 0], [0, 4], [2, 1], [2, 3], [2, 5], [3, 1], [4, 0], [5, 1]]) expect(cellAt(t, cells, cellOffset(t, cells[n], caret))).toEqual({ n, caret })
  expect(t.slice(0, cellOffset(t, cells[2], 3)).endsWith('ab<br>')).toBe(true)
  expect(cellAt(t, cells, 0)).toEqual({ n: 0, caret: 0 })
})
