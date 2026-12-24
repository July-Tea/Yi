import { describe, expect, it } from 'vitest'
import type { Element, Root } from 'hast'
import { captionOf, copyCaption, setCaption, sidesOf, stripCaption, type Part, type Side } from '@shared/captions'
import { unitOf } from '@shared/columns'
import { splitParagraphs } from '@shared/paragraphs'
import { buildIndex } from '@shared/references'
import { mergeUp } from '@shared/rows'
import { sourceKind } from '@shared/source-kind'
import { buildRows, hashOf, validateTranslation } from '../src/main/pairing'
import { tableProblems } from '../src/main/agent/check'
import { parseTree } from '../src/renderer/src/lib/markdown-tree'

const kind = (b: string) => captionOf(b)?.kind ?? null
const T = '| a | b |\n|---|---|\n| 1 | 2 |', P = '![](assets/a.png)'
const all = (n: Root | Element): Element[] => n.children.flatMap((x) => (x.type === 'element' ? [x, ...all(x)] : []))
const text = (n: Element): string => n.children.map((c) => (c.type === 'text' ? c.value : c.type === 'element' ? text(c) : '')).join('')
/** 每条题注的类名（去掉 yi-）和开头几个字 */
const shown = (md: string) => all(parseTree(md)).filter((e) => (e.properties.className as string[] | undefined)?.includes('yi-caption')).map((e) => [(e.properties.className as string[]).slice(1).map((c) => c.slice(3)).join(' '), text(e).trim().slice(0, 8)])

describe('题注：认', () => {
  it('写明的照写的来', () => {
    expect(captionOf('随便一段\n<!-- caption: align=center -->')).toEqual({ kind: 'caption', align: 'center', written: true })
    expect(captionOf('x\n<!-- note -->')).toEqual({ kind: 'note', align: 'left', written: true })
    expect(captionOf('x\n<!-- caption: align=boo -->')?.align).toBe('left')
    expect(captionOf('**Table 1.** A\n<!-- caption: off -->')).toBeNull()
  })
  it('没写明的按编号认，正文里提到的不算', () => {
    for (const b of ['> **Figure 1** the model', '**Fig. 1.** Model.', 'Table 2. Estimates.', 'TABLE IV\nRESULTS', 'FIGURE A1', 'Table A.1: Means', 'Table 1 Descriptive Statistics', 'Algorithm 1: Search', 'Box 2. Terms', 'Exhibit 3 — Costs', 'Supplementary Table 2. More', '图 1：框架', '图1　员工数', '附表 1 变量定义', '表一　描述统计', '*Figure 2.* Trend']) expect(kind(b), b).toBe('caption')
    for (const b of ['*Note.* n = 2.', '> Notes: x', 'Source: IMF.', '注：括号内为标准误。', '> 说明：x', '> \\* p < 0.05', '资料来源：国家统计局']) expect(kind(b), b).toBe('note')
    for (const b of ['Table 1 shows the results.', '**Table 1** shows the results.', 'Tables 1 and 2 show', 'Table 1–3 report', 'Figure 3, however', 'Fig. 2 illustrates it', '表 1 显示了结果。', '图 2 说明增长较快', '说明：本节先介绍数据。', 'Note that this is', 'Notes on data', 'Boxing Day 1.', 'Hypothesis 1. X raises Y.', '> 作者：A', '# Table 1. A', T, `${P}\nFigure 1. X`]) expect(kind(b), b).toBeNull()
  })
  it('改、摘、跟着走', () => {
    expect(setCaption('A\n<!-- caption -->', { kind: 'note', align: 'center' })).toBe('A\n<!-- note: align=center -->')
    expect(setCaption('A\n<!-- caption -->', null)).toBe('A')
    expect(setCaption('Table 1. A', null)).toBe('Table 1. A\n<!-- caption: off -->')
    expect(copyCaption('A\n<!-- caption -->', '甲')).toBe('甲\n<!-- caption -->')
    expect(copyCaption('A', '甲\n<!-- caption -->')).toBe('甲')
    expect(stripCaption('A <!-- 别的 -->')).toBe('A <!-- 别的 -->')
    expect(splitParagraphs('A\n<!-- caption -->\n\nB')).toEqual(['A\n<!-- caption -->', 'B'])
  })
})

describe('题注：显示', () => {
  it('类名说清是什么、怎么对齐、挂在哪一边；注释不显示', () => {
    const md = `正文\n\n**Table 1.** A\n<!-- caption: align=center -->\n\n${T}\n<!-- table: lines=grid -->\n\n*Note.* n\n<!-- note -->\n\nSource: x\n\n${P}\n<!-- image: width=50% -->\n\n> Figure 1. B\n\n正文`
    expect(shown(md)).toEqual([['center above', 'Table 1.'], ['remark below', 'Note. n'], ['remark below', 'Source: '], ['below', 'Figure 1']])
    expect(JSON.stringify(parseTree(md))).not.toMatch(/dataCaption|dataNear/)
    expect(all(parseTree(md)).some((e) => (e.properties.className as string[] | undefined)?.[0] === 'yi-pic-above')).toBe(true)
  })
  it('夹着 HTML、在并排里、整组共用都一样', () => {
    expect(shown(`a<b>b</b>\n\nX<sup>1</sup>\n<!-- caption: align=right -->\n\n${T}`)).toEqual([['right above', 'X1']])
    const row = `<!-- columns: 1 1 -->\n\n${P}\n\nFigure 1. A\n<!-- caption -->\n\n<!-- column -->\n\n${P}\n\n<!-- /columns -->\n\nFigure 2. All\n<!-- caption: align=center -->`
    expect(shown(row)).toEqual([['below', 'Figure 1'], ['center below', 'Figure 2']])
  })
  it('图题在上、连着两张表：各归各的', () => {
    expect(shown(`Figure 1. A\n\n${P}\n\n正文\n\nTable 1. A\n\n${T}\n\nTable 2. B\n\n${T}`).map((x) => x[0])).toEqual(['above', 'above', 'above'])
  })
  it('上有题注、下有附注的图，两边都靠紧', () => {
    const p = all(parseTree(`Figure 1. A\n\n${P}\n\nNotes. x`)).find((e) => (e.properties.className as string[] | undefined)?.some((c) => c.startsWith('yi-pic')))
    expect(p?.properties.className).toEqual(['yi-pic-above', 'yi-pic-below'])
  })
  it('夹在两张图中间的：上面那张有题注了就归下面，没有就看全篇', () => {
    const side = (md: string) => shown(md).map((x) => x[0].split(' ').at(-1))
    const c = (n: number | string) => `**Figure ${n}:** T\n<!-- caption -->`
    const j = (...x: string[]) => x.join('\n\n')
    const row = j('<!-- columns: 1 1 -->', c(6), P, '<!-- column -->', c(7), P, '<!-- /columns -->')
    expect(side(j(row, c(9), P, c(10), P, c(11), P))).toEqual(Array(5).fill('above'))
    expect(side(j(P, c(1), P, c(2), P, c(3)))).toEqual(Array(3).fill('below'))
    expect(side(j(c(1), P, 'Notes. x\n<!-- note -->', c(2), P))).toEqual(['above', 'below', 'above'])
    expect(side(j(P, c(1), P, '正文', c(2), P, '正文', c(3), P))).toEqual(['above', 'above', 'above'])
    expect(side(j(P, '图 1：甲', 'Figure 1. A', P, '图 2：乙', 'Figure 2. B'))).toEqual(Array(4).fill('below'))
    expect(side(j('图 1：甲', 'Figure 1. A', P, '图 2：乙', 'Figure 2. B', P))).toEqual(Array(4).fill('above'))
    expect(side(j(P, 'Table 1. A', T, 'Figure 2. B', P))).toEqual(['above', 'above'])
    expect(side(j(T, 'Figure 1. B', P, c(2), P))).toEqual(['above', 'above'])
  })
  it('空了一行的注释不算；稿子里自己写的属性进不来', () => {
    expect(shown('正文\n\n<!-- caption -->')).toEqual([])
    expect(shown('<p data-caption="caption center evil">x</p>')).toEqual([])
    expect(tableProblems('正文\n\n<!-- caption -->').join()).toMatch(/题注的注释没有紧跟/)
  })
})

describe('题注：别处跟得上', () => {
  it('拖动时跟着图表走，几条附注都带上', () => {
    expect(unitOf(['Table 1. A\n<!-- caption -->', T, 'n\n<!-- note -->', 'Source: x', '正文'], 1)).toEqual([0, 1, 2, 3])
    expect(unitOf([P, '没有编号的说明\n<!-- caption -->', '正文'], 0)).toEqual([0, 1])
    expect(unitOf(['Table 1. A\n<!-- caption: off -->', T], 1)).toEqual([1])
    expect(unitOf([P, 'Table 1. A\n<!-- caption -->', T], 0)).toEqual([0])
    // 正文里的「Figure 6 shows …」不是题注；前一张没有题注的图不影响后面的
    const list = ['Figure 6 shows that X.', P, '> Figure 6: A', P, '> Figure 7: B']
    expect([unitOf(list, 1), unitOf(list, 3)]).toEqual([[1, 2], [3, 4]])
    expect(unitOf(['<!-- columns: 1 1 -->', P, 'Figure 1. A', '<!-- column -->', P, 'Figure 2. B', '<!-- /columns -->', P, 'Figure 3. C'], 7)).toEqual([7, 8])
  })
  it('译文：对齐改了不用重译，注释跟着原文', () => {
    const src = '**Table 1.** Means of all variables', record = { language: '中文', model: 'm', entries: [{ hash: hashOf(src), text: '**表 1.** 各变量均值' }] }
    const row = buildRows(src + '\n<!-- caption: align=center -->', record)[0]
    expect([row.status, row.translation]).toEqual(['done', '**表 1.** 各变量均值\n<!-- caption: align=center -->'])
    expect(validateTranslation('A\n<!-- caption -->', '\n<!-- caption -->')).toBe('译文为空')
  })
  it('段落合并时注释留在末尾', () => {
    expect(mergeUp(['A\n<!-- caption -->', ' B'], [0, 1], 1)).toEqual({ blocks: ['A B\n<!-- caption -->'], caret: { row: 0, off: 1 } })
    expect(mergeUp(['正文', 'B\n<!-- caption -->'], [0, 1], 1)?.blocks).toEqual(['正文B'])
    expect(mergeUp(['', 'B\n<!-- caption -->'], [0, 1], 1)?.blocks).toEqual(['B\n<!-- caption -->'])
  })
  it('悬停预览：带附注，附录编号、算法也认；附表和正文的表不混', () => {
    const f = buildIndex(['Table 1. A\n<!-- caption -->', T, 'Note: n', 'Figure A1. B', P, 'Algorithm 2. C', '```\nx\n```', '附表 1 D', T]).figures
    expect(f.get('tab1')).toBe(`Table 1. A\n<!-- caption -->\n\n${T}\n\nNote: n`)
    expect(f.get('alg2')).toBe('Algorithm 2. C\n\n```\nx\n```')
    expect([...f.keys()]).toEqual(['tab1', 'figa1', 'alg2', 'xtab1'])
  })
  it('悬停预览：题注都在图上面时，不拿成上一张', () => {
    const f = buildIndex([1, 2, 3].flatMap((n) => [`Figure ${n}. T`, `![](assets/${n}.png)`])).figures
    expect([1, 2, 3].map((n) => f.get(`fig${n}`))).toEqual([1, 2, 3].map((n) => `Figure ${n}. T\n\n![](assets/${n}.png)`))
    const g = buildIndex([1, 2, 3].flatMap((n) => [`![](assets/${n}.png)`, `Figure ${n}. T`])).figures
    expect(g.get('fig2')).toBe('![](assets/2.png)\n\nFigure 2. T')
  })
  it('就地编辑按题注的字号排', () => expect([sourceKind('> Table 1. A'), sourceKind('x\n<!-- note -->'), sourceKind('> 引文')]).toEqual(['caption', 'caption', 'quote']))
})

/** 随机排一篇：图题、表题各有习惯（在上或在下），图表多半一个挨一个，中间不一定有正文。bare 是没有题注的占多少，stray 是不按习惯放的占多少。返回每一段和它该挂在哪一边。 */
function randomPaper(seed: number, bare: number, stray = 0) {
  let x = seed * 2654435761 % 4294967296
  const rnd = () => (x = (x * 1664525 + 1013904223) % 4294967296) / 4294967296
  const habit = { image: rnd() < 0.5 ? 'above' : 'below', table: rnd() < 0.7 ? 'above' : 'below' } as Record<'image' | 'table', Side>
  const parts: Part[] = [], want: (Side | null)[] = []
  const add = (p: Part, side: Side | null = null) => { parts.push(p); want.push(side) }
  const no = { image: 0, table: 0 }, twice = rnd() < 0.2
  const unit = (is: 'image' | 'table', notes: boolean) => {
    const side: Side = stray && rnd() < stray ? (habit[is] === 'above' ? 'below' : 'above') : habit[is]
    const n = ++no[is]
    const caption = () => { add({ is: 'caption', text: `${is === 'image' ? '图' : '表'} ${n}：甲` }, side); if (twice) add({ is: 'caption', text: `${is === 'image' ? 'Figure' : 'Table'} ${n}. A` }, side) }
    const named = rnd() >= bare
    if (named && side === 'above') caption()
    add({ is })
    if (named && side === 'below') caption()
    if (notes && rnd() < 0.4) add({ is: 'note', text: 'Notes. x' }, 'below')
  }
  for (let i = 0; i < 14; i++) {
    const is = rnd() < 0.65 ? 'image' : 'table'
    if (rnd() < 0.2) { add({ is: 'open' }); for (let c = 0; c < 2 + Math.floor(rnd() * 2); c++) { if (c) add({ is: 'column' }); unit(is, false) } add({ is: 'close' }) } else unit(is, true)
    if (rnd() < 0.3) add({ is: 'text' })
  }
  return { parts, want }
}
describe('题注归属：随机排版', () => {
  const wrong = (bare: number, stray = 0) => {
    let all = 0, bad = 0
    for (let seed = 1; seed <= 3000; seed++) { const { parts, want } = randomPaper(seed, bare, stray); sidesOf(parts).forEach((s, i) => { if (want[i]) { all++; if (s !== want[i]) bad++ } }) }
    return bad / all
  }
  // 不为零的那一点：全篇没有一处看得出习惯，两边都说得通
  it('图表都有题注时几乎不错', () => expect(wrong(0)).toBeLessThan(0.0005))
  it('两成图表没有题注，仍几乎不错', () => expect(wrong(0.2)).toBeLessThan(0.001))
  it('一成题注不按这篇的习惯放，错的也很少', () => expect(wrong(0, 0.1)).toBeLessThan(0.01))
})
