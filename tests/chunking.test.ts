import { describe, expect, it } from 'vitest'
import { ChunkBudget, estimateTokens, halve, joinTables, planEnd, splitUnits } from '../src/main/chunking'
import { splitParagraphs } from '../src/shared/paragraphs'

describe('独立公式分段', () => {
  const after = ['Text after the formula.', '# Next', 'More text.']
  it('收尾的 $$ 在行尾：公式自成一段，后文照常分段', () => {
    const math = '$$\\begin{aligned}\na &= b\n\nc &= d\n\\end{aligned}$$'
    expect(splitParagraphs([math, ...after].join('\n\n'))).toEqual([math, ...after])
  })
  it('没有收尾：不吞掉后文', () => {
    const open = '$$\\begin{aligned}\na &= b'
    expect(splitParagraphs([open, ...after].join('\n\n'))).toEqual([open, ...after])
    expect(splitParagraphs(['\\[\nx', ...after].join('\n\n'))).toEqual(['\\[\nx', ...after])
  })
  it('没有收尾、后面又有正常公式：后面的公式不受影响', () => {
    const good = '$$\\begin{x}\n1\n\n2\n\\end{x}$$'
    expect(splitParagraphs(['$$\\begin{y}\n1', 'Text.', good, 'End.'].join('\n\n'))).toEqual(['$$\\begin{y}\n1', 'Text.', good, 'End.'])
  })
  it('首尾各占一行、单行公式和 \\[ \\]：与原来一致', () => {
    const list = ['$$\na\n\nb\n$$', '$$x$$', '\\[\na\n\nb\n\\]', 'End.']
    expect(splitParagraphs(list.join('\n\n'))).toEqual(list)
  })
})

describe('长度估算与分块', () => {
  it('表格的对齐空格和横线不计入长度', () => {
    expect(estimateTokens('| a      | b      |\n|--------|--------|')).toBeCloseTo(estimateTokens('| a | b |\n|---|---|'), 5)
  })
  const none = () => false
  it('装到目标附近；单块超长也至少取一块；计入上次留下的末段', () => {
    expect(planEnd([500, 500, 500, 500, 500], none, 0, 1000)).toBe(2)
    expect(planEnd([9000, 10], none, 0, 1000)).toBe(1)
    expect(planEnd([500, 500, 500], none, 0, 1000, 600)).toBe(1)
  })
  it('过了六成遇到标题就断开；标题不留在块尾', () => {
    expect(planEnd([700, 10, 200, 200], (i) => i === 1, 0, 1000)).toBe(1)
    expect(planEnd([500, 10, 900], (i) => i === 1, 0, 1000)).toBe(1)
  })
  it('没过就缩小，连续通过再放大，都有边界', () => {
    const b = new ChunkBudget(2000)
    b.failed()
    expect(b.target).toBe(1400)
    for (let i = 0; i < 9; i++) b.failed()
    expect(b.target).toBe(800)
    for (let i = 0; i < 60; i++) b.passed()
    expect(b.target).toBe(3000)
  })
  it('按模型的实际用量校准：用量大的模型自动切小块，用量正常时不受影响', () => {
    const b = new ChunkBudget(2000)
    for (let i = 0; i < 9; i++) b.observe(1000, 1000)
    expect(b.target).toBe(2000)
    for (let i = 0; i < 20; i++) b.observe(1000, 3500)
    expect(b.target).toBeCloseTo(5500 / 3.5, -1)
    b.observe(1000, undefined)
    expect(b.limit).toBeLessThan(1700)
  })
  it('按长度而不是段数对半', () => {
    expect(halve(['x'.repeat(900), 'y', 'z'])).toEqual([['x'.repeat(900)], ['y', 'z']])
  })
})

describe('大表格按行拆开再接回', () => {
  const head = '| Name | N |\n|---|---|'
  const rows = Array.from({ length: 9 }, (_, i) => `| row${i} | ${i} |`)
  const table = [head, ...rows].join('\n')
  it('每份都带表头，接回后与原表一致', () => {
    const s = splitUnits([table])!
    for (const [p] of s.parts) expect(p.startsWith(head)).toBe(true)
    expect(s.join(s.parts[0][0], s.parts[1][0])).toBe(table)
  })
  it('表前表后的文字留在原处', () => {
    expect(joinTables('> Table 1\n\n' + head + '\n| a | 1 |', head + '\n| b | 2 |\n\n> Note', '| Name | N |')).toBe('> Table 1\n\n' + head + '\n| a | 1 |\n| b | 2 |\n\n> Note')
  })
  it('后一半没重复表头：第一行数据不丢；列数对不上不硬接', () => {
    expect(joinTables(head + '\n| a | 1 |', '| b | 2 |\n|---|---|\n| c | 3 |', '| Name | N |')).toBe(head + '\n| a | 1 |\n| b | 2 |\n| c | 3 |')
    expect(joinTables(head + '\n| a | 1 |', '| b |\n|---|\n| c |', '| Name | N |')).toContain('\n\n| b |')
  })
  it('单段文字拆不动', () => expect(splitUnits(['just one paragraph'])).toBeNull())
})

describe('带版式注释的表格', () => {
  it('拆开时每半都是普通表格，接回去注释原样回到最后', () => {
    const table = ['| A | B | |', '|---|---|---|', '| | x | y |', ...Array.from({ length: 6 }, (_, i) => `| r${i} | ${i} | ${i} |`), '<!-- table: header=2 merge=A1:A2,B1:C1 -->'].join('\n')
    const { parts, join } = splitUnits([table])!
    expect(parts.flat().some((p) => p.includes('<!--'))).toBe(false)
    expect(join(parts[0].join('\n\n'), parts[1].join('\n\n'))).toBe(table)
  })
})
