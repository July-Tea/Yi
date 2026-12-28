import { describe, expect, it } from 'vitest'
import { citeBlock, citeDoc, citeLink, citesIn, citesToText, citeSpot, findQuote, inShown, saidAll, sentencesOf, settleCites, sourceOf, wholeOf, withoutOpenCite } from '@shared/cite'
import { haystack } from '@shared/marks'
import { indexPages, pageOfText } from '../src/main/cite-pages'

const cut = (s: string) => sentencesOf(s).map((x) => s.slice(x.from, x.to))
const DOC = `# A Paper

## 3 Model

### 3.2 Attention

We follow Smith et al. (2020) and set $d_k = 0.5$. We suspect that for large values of $\\sqrt{d_k}$, the dot products grow large in magnitude.[^3] To counteract this effect, we scale them, e.g. by 1.5 percent.

第一句话说的是采用。第二句话说的是**就业**下降了1.9个百分点。第三句没有关系！

| a | b |
| --- | --- |
| cell one | cell two |

[^3]: note
`
describe('断句', () => {
  it('缩写、小数、公式里的点不算', () => {
    expect(cut('We follow Smith et al. (2020) and $x. Y$ here. See Fig. 3 for J. Doe and U.S. Data. Done')).toEqual(['We follow Smith et al. (2020) and $x. Y$ here.', 'See Fig. 3 for J. Doe and U.S. Data.', 'Done'])
    expect(cut('It is 3.5 percent.[^2] Next one (yes.) Then?')).toEqual(['It is 3.5 percent.[^2]', 'Next one (yes.)', 'Then?'])
    expect(cut('一句。”二句！三句')).toEqual(['一句。”', '二句！', '三句'])
    expect(cut('- 甲\n- 乙')).toEqual(['- 甲', '- 乙'])
  })
  it('合起来一个字不漏', () => { for (const s of [DOC, 'a. b', '...', '$', '5 $ and. Then $']) expect(cut(s).join('').replace(/\s/g, '')).toBe(s.replace(/\s/g, '')) })
})
describe('认引用', () => {
  it('新写法来回不变，怪字符也一样', () => {
    const q = 'He said "a|b" & \\frac{1}{2} (x) [y] *z*'
    const c = citesIn('话。 ' + citeLink('p.4', '#quote', q))
    expect(c).toMatchObject([{ kind: 'chip', label: 'p.4', href: '#quote', quote: q }])
    expect(citesIn('上\n\n' + citeBlock('p.4', '#mark-a1', '3. 原话')).at(0)).toMatchObject({ kind: 'quote', quote: '3. 原话', start: 3 })
  })
  it('旧写法：话说完了才收，嵌在句子里的不动', () => {
    expect(citesIn('下降了。 [原话一](#quote)').at(0)).toMatchObject({ kind: 'chip', label: '原文', quote: '原话一' })
    for (const s of ['见 [原话](#quote)。', '[原话](#quote)', '- [原话](#quote)', '> [原话](#quote)', '说了。[第 3 页](#page-3)', '说了。[网](https://a.b)', '看 [我的批注](#mark-x)']) expect(citesIn(s), s).toEqual([])
    expect(citesIn('说完。[甲](#quote) [乙](#quote)')).toHaveLength(2)
    expect(saidAll('He left. ')).toBe(true)
  })
  it('旧的引用块、只指着批注的', () => {
    expect(citesIn('> 半句 [原文](#mark-x)').at(0)).toMatchObject({ kind: 'quote', quote: '半句', start: 0 })
    expect(citesIn('记的 [原文](#mark-x) 后面').at(0)).toMatchObject({ kind: 'chip', quote: null })
    expect(citesIn('> 一\n> 二 [p.2](#quote)').at(0)).toMatchObject({ quote: '一 二', start: 0 })
  })
  it('导出成别的软件看得懂的', () => {
    expect(citesToText('降了。 [p.4](#quote "x")\n\n> 话 [原文](#mark-a)\n\nIt fell. [3.2](#quote "y")')).toBe('降了。（p.4）\n\n> 话\n\nIt fell. (3.2)')
    expect(citesToText('降了。 [原话](#quote)')).toBe('降了。 [原话](#quote)')
  })
})
describe('在稿子里找', () => {
  const doc = citeDoc(DOC)
  it('半句补成整句，带章节', () => {
    const s = citeSpot(doc, 'the dot products grow')!
    expect(s.partial).toBe(true)
    expect(s.section).toEqual({ number: '3.2', title: '3.2 Attention' })
    expect(wholeOf(s.sentences)).toBe('We suspect that for large values of $\\sqrt{d_k}$, the dot products grow large in magnitude.')
    expect(s.sentences).toHaveLength(3)
    const again = citeSpot(doc, wholeOf(s.sentences))!
    expect(again.partial).toBe(false)
    expect(again.sentences.filter((x) => x.on)).toHaveLength(1)
  })
  it('中文、跨两句、表格里的字、找不到的', () => {
    expect(wholeOf(citeSpot(doc, '是采用。第二句话说的')!.sentences)).toBe('第一句话说的是采用。第二句话说的是就业下降了1.9个百分点。')
    expect(citeSpot(doc, 'cell one')).toMatchObject({ partial: false, sentences: [{ text: 'cell one', on: true }] })
    expect(citeSpot(doc, '稿子里没有这句')).toBeNull()
    expect(wholeOf(citeSpot(doc, '到三月，第二句话说的是就业下降了1.9个百分点')!.sentences)).toBe('第二句话说的是就业下降了1.9个百分点。')
    expect(citeSpot(doc, '到三月为止的这几个月里，第二句话说的是别的什么东西')).toBeNull()
  })
  it('显示出来的公式和源码写法不同，也找得到', () => {
    const shown = haystack('We suspect that for large values of √dk​, the dot products grow large in magnitude.3 To counteract')
    expect(findQuote(shown, wholeOf(citeSpot(doc, 'dot products grow')!.sentences))).toMatchObject({ start: 0 })
  })
  it('译文的一句对应原文的一句', () => {
    const [a, b] = [citeDoc('甲一。甲二。\n\n乙'), citeDoc('A one. A two.\n\nB')]
    expect(sourceOf(a, b, citeSpot(a, '甲二')!)).toBe('A two.')
    expect(sourceOf(a, citeDoc('A'), citeSpot(a, '甲二')!)).toBeNull()
  })
  it('引用只落在眼前这一种文字上', () => {
    const [zh, en] = [citeDoc('甲一。甲二。\n\n乙'), citeDoc('A one. A two.\n\nB')]
    expect(wholeOf(inShown(en, zh, '甲二')!.sentences)).toBe('A two.')
    expect(wholeOf(inShown(zh, en, 'A two')!.sentences)).toBe('甲二。')
    expect(wholeOf(inShown(en, zh, 'A one')!.sentences)).toBe('A one.')
    expect(inShown(en, null, '甲二')).toBeNull()
  })
  it('AI 写的补齐，嵌在句子里的、找不到的照旧', async () => {
    const find = async (q: string) => { const s = citeSpot(doc, q); return s && { quote: wholeOf(s.sentences), label: 'p.4' } }
    expect(await settleCites('降了。[就业下降了](#quote)\n\n见 [就业](#quote)。\n\n没有。[没有的话](#quote)', find)).toBe('降了。 [p.4](#quote "第二句话说的是就业下降了1.9个百分点。")\n\n见 [就业](#quote)。\n\n没有。[没有的话](#quote)')
  })
})
it('页码：跨页算字多的，处处都有的不猜', () => {
  const on = indexPages(['running header words here alpha beta gamma delta', 'running header words here epsilon zeta eta theta iota', 'running header words here kappa'])
  expect(pageOfText(on, 'epsilon zeta eta theta')).toBe(2)
  expect(pageOfText(on, 'running header words here')).toBeNull()
  expect(pageOfText(on, 'nothing like this at all')).toBeNull()
})

describe('正在往外写的回答', () => {
  const full = '所以快得多。[Dot-product attention (see Fig. 2) is faster.](#quote)'
  it('没收全的出处不显示，收全就显示', () => {
    for (let i = '所以快得多。'.length + 1; i < full.length; i++) expect(withoutOpenCite(full.slice(0, i))).toBe('所以快得多。')
    expect(withoutOpenCite(full)).toBe(full)
    expect(withoutOpenCite('见图。[p.3](#quote "a (b')).toBe('见图。')
    expect(withoutOpenCite('在[第 3 页](#pa')).toBe('在')
  })
  it('别的方括号照常', () => { for (const t of ['区间 [0, 1) 里', '\\[ x = 1', '![图](a.pn', '- [x] 做完', '引文 [1] 之后']) expect(withoutOpenCite(t)).toBe(t) })
})
