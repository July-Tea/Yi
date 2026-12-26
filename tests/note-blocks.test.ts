import { describe, expect, it } from 'vitest'
import { place, resize } from '@shared/columns'
import { noteBlocks, rearrange } from '@shared/note-blocks'

const parts = (t: string) => noteBlocks(t).map((s) => t.slice(s.from, s.to))
const move = (t: string, moving: number[], at: number, side: 'before' | 'after' | 'left' | 'right') => {
  const next = place(parts(t), moving, { at, side })!
  const r = rearrange(t, noteBlocks(t), next)
  expect(r.at.map((a, i) => r.text.startsWith(next[i], a))).toEqual(next.map(() => true))
  return r.text
}
describe('笔记分段', () => {
  it('标题紧跟正文也分开；代码、公式里的 # 不算', () => {
    expect(parts('\n## 甲\n正文\n第二行\n\n```\n# 注释\n\nx\n```\n\n$$\na\n\n+ b\n$$\n\n- 一\n  - 二\n')).toEqual(['## 甲', '正文\n第二行', '```\n# 注释\n\nx\n```', '$$\na\n\n+ b\n$$', '- 一\n  - 二'])
    expect(parts('文字\n# 标题\n文字')).toEqual(['文字', '# 标题', '文字'])
    expect(parts('')).toEqual([])
  })
  it('版式注释跟着表格、图片', () => expect(parts('| a |\n|---|\n<!-- table: lines=grid -->\n\n![](x.png)\n<!-- image: width=50% -->')).toHaveLength(2))
})
describe('挪一段', () => {
  const t = '# 题\n甲  \n\n\n\n乙\n\n丙\n\n\n丁\n'
  it('没碰到的空行、行尾照旧', () => {
    expect(move(t, [3], 2, 'before')).toBe('# 题\n甲  \n\n\n\n丙\n\n\n乙\n\n丁\n')
    expect(move(t, [2], 4, 'after')).toBe('# 题\n甲  \n\n\n\n丙\n\n\n丁\n\n乙\n')
    expect(move('# 题\n甲\n\n乙', [2], 1, 'before')).toBe('# 题\n乙\n\n甲')
    expect(move('甲\n# 题\n\n乙', [2], 1, 'before')).toBe('甲\n\n乙\n\n# 题')
    expect(move('甲\n\n乙', [1], 0, 'before')).toBe('乙\n\n甲')
  })
  it('并排、调栏宽只动标记', () => {
    const two = move(t, [3], 2, 'right')
    expect(two).toBe('# 题\n甲  \n\n<!-- columns: 1 1 -->\n\n乙\n\n<!-- column -->\n\n丙\n\n<!-- /columns -->\n\n丁\n')
    const b = parts(two)
    expect(rearrange(two, noteBlocks(two), resize(b, 3, [30, 70])).text).toBe(two.replace('1 1', '30 70'))
  })
  it('只改自己的一段，前后不动', () => expect(rearrange(t, noteBlocks(t), ['# 题', '甲甲', '乙', '丙', '丁']).text).toBe(t.replace('甲  ', '甲甲')))
})
