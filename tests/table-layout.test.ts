import { describe, expect, it } from 'vitest'
import { unified } from 'unified'
import remarkParse from 'remark-parse'
import remarkGfm from 'remark-gfm'
import remarkRehype from 'remark-rehype'
import type { Element, Root } from 'hast'
import { annotateTable, copyLayout, layoutProblems, layoutComment, layoutOf, mergeCells, parseLayout, pipeGrid, setLayout, splitCell, setLooks, stripLayout, usableMerges, shownLayout, inferLayout, alignHeader, isNumeric } from '../src/shared/table-layout'
import { cellMath, rehypeTables, remarkTableLayout } from '../src/renderer/src/lib/tables'
import { buildRows, hashOf } from '../src/main/pairing'
import { splitParagraphs } from '../src/shared/paragraphs'
import { tableCells } from '../src/shared/table-cells'

const render = (md: string) => {
  const p = unified().use(remarkParse).use(remarkGfm).use(remarkTableLayout).use(remarkRehype).use(rehypeTables)
  const out: { tag: string; text: string; cell?: number; span: string; cls: string }[][] = []
  const walk = (n: Root | Element) => {
    for (const c of n.children) {
      if (c.type !== 'element') continue
      if (c.tagName === 'tr') out.push(c.children.filter((x): x is Element => x.type === 'element').map((x) => ({ tag: x.tagName, text: text(x), cell: x.properties.dataCell as number, span: `${x.properties.rowSpan ?? 1}x${x.properties.colSpan ?? 1}`, cls: ((x.properties.className as string[]) ?? []).join(' ') })))
      else walk(c)
    }
  }
  const text = (n: Element): string => n.children.map((c) => (c.type === 'text' ? c.value : c.type === 'element' ? text(c) : '')).join('')
  walk(p.runSync(p.parse(md)) as Root)
  return out
}
const T = '| 变量 | 创造力 |  |\n|---|---|---|\n|  | 模型 1 | 模型 2 |\n| 截距 | 4.07 | 4.19 |'
const N = '<!-- table: header=2 merge=A1:A2,B1:C1 -->'

describe('表格版式注释', () => {
  it('读写互逆，写反的坐标也认', () => {
    const l = parseLayout('header=2 merge=C1:B1, A2:A1')
    expect(layoutComment(l)).toBe('<!-- table: header=2 merge=A1:A2,B1:C1 -->')
    expect(parseLayout('merge=AA3:AB4').merges).toEqual([{ r: 2, c: 26, rows: 2, cols: 2 }])
  })
  it('注释和表格是同一段，去掉后表格一字不差', () => {
    const block = setLayout(T, parseLayout('header=2 merge=A1:A2,B1:C1'))
    expect(block).toBe(T + '\n' + N)
    expect(splitParagraphs('前文\n\n' + block + '\n\n后文')).toHaveLength(3)
    expect(stripLayout(block)).toBe(T)
    expect(tableCells(block)).toHaveLength(9)
  })
  it('提取稿里的两层表头自动补上，数据行和已有注释不动', () => {
    expect(layoutComment(layoutOf(annotateTable(T))!)).toBe(N)
    expect(annotateTable(annotateTable(T))).toBe(annotateTable(T))
    const plain = '| 组 | 均值 | 标准差 |\n|---|---|---|\n|  | 1.2 | 0.3 |\n| B | 2 | 3 |'
    expect(annotateTable(plain)).toBe(plain)
  })
  it('盖住有字的格子、越界、重叠、跨表头的合并都不生效', () => {
    const grid = pipeGrid(T)!
    const usable = (s: string) => usableMerges(parseLayout(s), grid.length, 3, (r, c) => !grid[r][c]).length
    expect(usable('header=2 merge=B1:C1')).toBe(1)
    expect(usable('header=2 merge=B2:C2')).toBe(0)
    expect(usable('header=2 merge=B1:D1')).toBe(0)
    expect(usable('header=2 merge=B1:C1,C1:C2')).toBe(1)
    expect(usable('header=1 merge=A1:A2')).toBe(0)
  })
  it('合并与拆分：文字都留下，再拆开还是原来的格子数', () => {
    const t = '| a | b |\n|---|---|\n| c | d |\n| e |  |'
    const right = mergeCells(t, 1, 0, 0, 1)!
    expect(right).toBe('| a | b |\n|---|---|\n| c d |  |\n| e |  |\n<!-- table: merge=A2:B2 -->')
    expect(mergeCells(right, 1, 0, 1, 0)).toBeNull()
    expect(mergeCells(t, 0, 0, 1, 0)).toBeNull()
    expect(mergeCells(t, 2, 1, 0, 1)).toBeNull()
    expect(splitCell(right, 1, 1)).toBe('| a | b |\n|---|---|\n| c d |  |\n| e |  |')
  })
  it('译文沿用原文的版式；改了合并方式译文不作废', () => {
    const src = T + '\n' + N
    expect(hashOf(src)).toBe(hashOf(T))
    expect(copyLayout(src, T.replace('截距', 'Intercept'))).toContain(N)
    expect(copyLayout(T, src)).toBe(T)
    const [row] = buildRows(src, { language: '', model: '', entries: [{ hash: hashOf(T), text: T.replace('截距', '常数项') }] }, false)
    expect(row.status).toBe('done')
    expect(row.translation).toContain(N)
  })
})

describe('表格显示', () => {
  it('按注释合并，序号仍按源码数', () => {
    const rows = render(T + '\n' + N)
    expect(rows[0].map((c) => [c.text, c.span, c.cell, c.tag])).toEqual([['变量', '2x1', 0, 'th'], ['创造力', '1x2', 1, 'th']])
    expect(rows[1].map((c) => [c.text, c.cell])).toEqual([['模型 1', 4], ['模型 2', 5]])
    expect(rows[2].map((c) => c.cls)).toEqual(['', 'yi-num', 'yi-num'])
  })
  it('旧稿里压成「A / 甲」的表头还原成两层', () => {
    const rows = render('| V | A / 1 | A / 2 | n/a / x | N |\n|---|---|---|---|---|\n| a | 1 | 2 | 3 | 4 |')
    expect(rows[0].map((c) => [c.text, c.span, c.cell])).toEqual([['V', '2x1', 0], ['A', '1x2', undefined], ['n/a / x', '2x1', 3], ['N', '2x1', 4]])
    expect(rows[1].map((c) => [c.text, c.cell])).toEqual([['1', 1], ['2', 2]])
  })
  it('标准误在系数下面另起一行，分号还在文字里；普通文字里的分号不动', () => {
    const row = render('| V | (1) | Note |\n|---|---|---|\n| a | .05<sup>**</sup>; (.02) | see A; (B) |').at(-1)!
    expect(row.map((c) => c.text)).toEqual(['a', '.05**; (.02)', 'see A; (B)'])
    const p = unified().use(remarkParse).use(remarkGfm).use(remarkRehype).use(rehypeTables)
    const tree = JSON.stringify(p.runSync(p.parse('| V | (1) | Note |\n|---|---|---|\n| a | 0.05∗∗; (0.02) | see A∗; (B) |')))
    expect(tree.match(/yi-break/g)).toHaveLength(1)
    expect(tree.match(/"sup"/g)).toHaveLength(1)
  })
  it('公式里转义的竖线还原成单竖线，带下标的范数除外', () => {
    expect(cellMath(String.raw`\frac{1}{\|V_t\|-1}`)).toBe(String.raw`\frac{1}{|V_t|-1}`)
    expect(cellMath(String.raw`\|\mathbf{x}_t\|_2 = 1`)).toBe(String.raw`\Vert \mathbf{x}_t\Vert _2 = 1`)
    expect(cellMath('a_1')).toBe('a_1')
  })
  it('没有注释的普通表格原样', () => {
    expect(render('| a | b |\n|---|---|\n| c | d |').flat().map((c) => c.cell)).toEqual([0, 1, 2, 3])
  })
})

describe('网格线', () => {
  it('和合并信息放在同一行注释里，来回切换不丢合并', () => {
    const on = setLooks(T + '\n' + N, { lines: 'grid' })
    expect(on).toBe(T + '\n<!-- table: header=2 merge=A1:A2,B1:C1 lines=grid -->')
    expect(setLooks(on, { lines: null })).toBe(T + '\n' + N)
    expect(setLooks(setLooks(on, { bold: true }), { lines: null })).toContain('merge=A1:A2,B1:C1 head=bold -->')
    expect(splitCell(on, 0, 0)).toContain('merge=B1:C1 lines=grid')
  })
  it('只写了网格线的表，两层表头照样推断', () => {
    const md = '| V | A / 1 | A / 2 |\n|---|---|---|\n| a | 1 | 2 |\n<!-- table: lines=grid -->'
    expect(render(md)[0].map((c) => [c.text, c.span])).toEqual([['V', '2x1'], ['A', '1x2']])
  })
})

describe('没写版式的旧表格', () => {
  const old = '| | Employment | | Share |\n|---|---|---|---|\n| | Junior | Senior | |\n| AI adoption | 0.03*; (0.01) | 0.07; (0.02) | -0.02 |'
  it('看得出两层表头就照两层显示；在右键里拆分时把其余的写下来', () => {
    expect(shownLayout(old)).toEqual({ header: 2, merges: [{ r: 0, c: 1, rows: 1, cols: 2 }, { r: 0, c: 3, rows: 2, cols: 1 }] })
    expect(splitCell(old, 0, 1)).toBe(old + '\n<!-- table: header=2 merge=D1:D2 -->')
  })
  it('系数和标准误挨在一起也算数字，普通文字不算', () => {
    for (const s of ['0.150***; (0.0180)', '0.091***<br>(0.006)', '0.067∗∗∗', '1,024', '.05', '−.16**; (.05)', '3/11']) expect(isNumeric(s), s).toBe(true)
    for (const s of ['Yes', '(a) Junior', '销售经理 (8.1)', '']) expect(isNumeric(s), s).toBe(false)
  })
})

describe('第二行首格有字的两层表头', () => {
  it('下面都是数字：认；组后面多出来的一列不并进去', () => {
    expect(inferLayout([['', 'Age', ''], ['Quintile', '22–25', '26–30'], ['Q2', '0.04', '0.05'], ['Q3', '0.01', '0.02']])?.merges).toEqual([{ r: 0, c: 1, rows: 1, cols: 2 }])
    expect(inferLayout([['', 'Non-adopters', '', 'Adopters', '', ''], ['Variable', 'Mean', 'SD', 'Mean', 'SD', 'p-value'], ['Size', '1', '2', '3', '4', '0.1']])?.merges).toEqual([{ r: 0, c: 1, rows: 1, cols: 2 }, { r: 0, c: 3, rows: 1, cols: 2 }])
  })
  it('文字表、上层标签错了位的：不猜', () => {
    expect(inferLayout([['', 'A', ''], ['Definition', 'foo', 'bar'], ['Example', 'baz', 'qux']])).toBeNull()
    expect(inferLayout([['', 'ADP', '', '', 'CPS', 'ACS', ''], ['Age', 'Men', 'Women', 'Men', 'Women', 'Men', 'Women'], ['22–25', '1', '2', '3', '4', '5', '6']])).toBeNull()
  })
})

describe('错位的上层标签', () => {
  const grid = [['', 'ADP', '', '', 'CPS', 'ACS', ''], ['Age', 'Men', 'Women', 'Men', 'Women', 'Men', 'Women'], ['22–25', '1', '2', '3', '4', '5', '6']]
  const block = grid.map((r) => '| ' + r.join(' | ') + ' |').toSpliced(1, 0, '|' + '---|'.repeat(7)).join('\n')
  it('列名成组重复、标签数对得上：归位', () => {
    expect(alignHeader(grid)!.map((c) => grid[0][c])).toEqual(['', 'ADP', '', 'CPS', '', 'ACS', ''])
    const out = annotateTable(block)
    expect(pipeGrid(out)![0]).toEqual(['', 'ADP', '', 'CPS', '', 'ACS', ''])
    expect(layoutOf(out)?.merges.map((m) => [m.c, m.cols])).toEqual([[1, 2], [3, 2], [5, 2]])
  })
  it('没错位、标签数对不上的：不动', () => {
    expect(alignHeader([['', 'ADP', '', 'CPS', '', 'ACS', ''], ...grid.slice(1)])).toBeNull()
    expect(alignHeader([['', 'ADP', '', '', 'CPS', '', ''], ...grid.slice(1)])).toBeNull()
  })
})

describe('正文横线与版式校验', () => {
  const t = '| A | B |\n|---|---|\n| a |  |\n| b | 2 |\n| c | 3 |'
  it('rules 能写范围，写回去时连续三行以上才缩写', () => {
    expect(parseLayout('rules=5,9-11 head=bold')).toEqual({ header: 1, merges: [], bold: true, rules: [5, 9, 10, 11] })
    expect(layoutComment({ header: 1, merges: [], rules: [11, 9, 10, 5] })).toBe('<!-- table: rules=5,9-11 -->')
    expect(layoutComment({ header: 1, merges: [], rules: [2, 3] })).toBe('<!-- table: rules=2,3 -->')
  })
  it('写错的说得出原因，写对的不报', () => {
    const at = (s: string) => layoutProblems(setLayout(t, parseLayout(s))).join('；')
    expect(at('merge=A2:B2 rules=2')).toBe('')
    expect(at('merge=A3:B3')).toContain('B3 里还有内容')
    expect(at('merge=A1:A2')).toContain('跨了表头和正文')
    expect(at('merge=A9:B9')).toContain('超出了表格')
    expect(at('header=9')).toContain('只有 4 行')
    expect(at('rules=4')).toContain('没有别的行')
    expect(layoutProblems(t + '\n| d | 4 | 5 |').join()).toContain('第 5 行有 3 格')
  })
})

describe('局部横线、表头对齐、分组标题、小数点', () => {
  const t = '| V | G |  |\n|---|---|---|\n|  | a | b |\n| P |  |  |\n| x | 1.5 | 2 |\n| y | -10.25*; (0.5) | 3 |'
  const tree = (md: string) => {
    const p = unified().use(remarkParse).use(remarkGfm).use(remarkTableLayout).use(remarkRehype).use(rehypeTables)
    const all: Element[] = []
    const walk = (n: Root | Element) => { for (const c of n.children) if (c.type === 'element') { all.push(c); walk(c) } }
    walk(p.runSync(p.parse(md)) as Root)
    const cls = (e: Element) => ((e.properties.className as string[] | undefined) ?? []).join(' ')
    return { all, cls, cell: (n: number) => all.find((e) => e.properties.dataCell === n)!, table: all.find((e) => e.tagName === 'table')! }
  }
  const note = (s: string) => `${t}\n<!-- table: ${s} -->`
  it('读写互逆；带列的不混进整行的，也不当成合并', () => {
    const s = 'header=2 merge=A3:C3 rules=1,4,2B-C,3A headalign=center,,right decimal=B-C width=fit band=left'
    expect(parseLayout(s)).toMatchObject({ rules: [1, 4], parts: [{ r: 2, c: 1, cols: 2 }, { r: 3, c: 0, cols: 1 }], headAligns: ['center', null, 'right'], band: 'left', fit: true, decimals: [1, 2], merges: [{ r: 2, c: 0, rows: 1, cols: 3 }] })
    expect(layoutComment(parseLayout(s))).toBe(`<!-- table: ${s} -->`)
  })
  it('局部横线画在格子上，合并的格子到最后一行才画；画在表头下面的代替贯穿的线', () => {
    const r = tree(note('header=2 merge=A1:A2,B1:C1 rules=1A-C,2A-B,4B'))
    expect([0, 1, 4, 5, 9, 10, 11].map((n) => r.cls(r.cell(n)).includes('yi-under'))).toEqual([true, true, true, false, false, true, false])
    expect(r.cls(r.table)).toContain('yi-parted')
  })
  it('表头里面的横线也画', () => { const r = tree(note('header=2 rules=1')); expect(r.all.filter((e) => e.tagName === 'tr').map((e) => r.cls(e).includes('yi-rule'))).toEqual([true, false, false, false, false]) })
  it('表头单独对齐，正文不动；跨列的表头仍居中；列数对不上不算数', () => {
    const r = tree(note('header=2 merge=B1:C1 headalign=center,left,right'))
    expect([0, 4, 5, 9, 10].map((n) => r.cell(n).properties.align)).toEqual(['center', 'left', 'right', undefined, undefined])
    expect(r.cls(r.cell(1))).toContain('yi-span')
    expect(r.cell(1).properties.align).toBeUndefined()
    expect(tree(note('header=2 headalign=center')).cell(0).properties.align).toBeUndefined()
  })
  it('合并了整行的分组标题照旧居中；写明 band=left 才靠左，也不跟着第一列', () => {
    const md = note('header=2 merge=A3:C3 band=left').replace('|---|', '|:-:|')
    const r = tree(md)
    expect([r.cls(r.cell(6)), r.cell(6).properties.align]).toEqual(['yi-band', undefined])
    const old = tree(md.replace(' band=left', ''))
    expect([old.cls(old.cell(6)), old.cell(6).properties.align]).toEqual(['yi-span', 'center'])
  })
  it('写了 decimal 的列才对小数点：只加外边距，字一个不少，没有小数点的格子不动', () => {
    const r = tree(note('header=2 decimal=B'))
    const spans = r.all.filter((e) => r.cls(e) === 'yi-decimal')
    expect(spans.map((e) => e.properties.style)).toHaveLength(3)
    expect(render(note('header=2 decimal=B')).at(-1)!.map((c) => c.text)).toEqual(['y', '-10.25*; (0.5)', '3'])
    expect(tree(note('header=2')).all.some((e) => /yi-(decimal|fit|band)/.test(r.cls(e)))).toBe(false)
  })
  it('写错的说得出原因', () => {
    const at = (s: string) => layoutProblems(note(s)).join('；')
    expect(at('header=2 rules=1,2B-C headalign=left,,')).toBe('')
    expect(at('rules=3B-G')).toContain('3B-G 超出了表格')
    expect(at('rules=6B')).toContain('没有别的行')
    expect(at('decimal=B-D')).toContain('D 超出了表格')
    expect(at('headalign=left')).toContain('写了 1 列')
  })
})
