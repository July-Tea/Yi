import { describe, expect, it } from 'vitest'
import { buildIndex, citationNumbers, findCitations } from '../src/shared/references'

describe('悬停预览索引', () => {
  it('脚注：两种写法', () => {
    const i = buildIndex(['A.[^1]', '[^1]: First.\n[^2]: Second.', '<sup>3</sup> Legacy.'])
    expect([...i.notes]).toEqual([['1', 'First.'], ['2', 'Second.'], ['3', 'Legacy.']])
    expect([...i.legacy]).toEqual(['3'])
  })

  it('参考文献：标题之后的编号条目，续行并入上一条', () => {
    const i = buildIndex(['1. not a reference', '## References', '[1] Smith, A. (2020).\nJournal of X.\n[2] Doe, B.', '3. Roe, C.', '## Appendix', '4. step four'])
    expect(i.refs.get(1)).toBe('Smith, A. (2020). Journal of X.')
    expect(i.refs.get(2)).toBe('Doe, B.')
    expect(i.refs.get(3)).toBe('Roe, C.')
    expect(i.refs.has(4)).toBe(false)
  })

  it('没有标题时只认后半篇 [n] 开头的行', () => {
    const i = buildIndex(['Intro', '1. a list', 'Body', '[1] Smith.'])
    expect([...i.refs]).toEqual([[1, 'Smith.']])
  })

  it('图取上面的图片，表取下面的表格，正文句子不算题注', () => {
    const i = buildIndex(['Figure 1 shows the flow.', '![a](assets/a.png)', 'Figure 1. The flow.', '**Table 2:** Results', '| a |\n|---|\n| 1 |', '图 3：中文题注'])
    expect(i.figures.get('fig1')).toBe('![a](assets/a.png)\n\nFigure 1. The flow.')
    expect(i.figures.get('tab2')).toBe('**Table 2:** Results\n\n| a |\n|---|\n| 1 |')
    expect(i.figures.get('fig3')).toBe('图 3：中文题注')
  })

  it('引用编号与范围', () => {
    expect(citationNumbers('3, 5–7')).toEqual([3, 5, 6, 7])
    expect(citationNumbers('2020-2024')).toEqual([2020, 2021, 2022, 2023, 2024])
    expect(citationNumbers('1-200')).toEqual([])
    expect(citationNumbers('a')).toEqual([])
  })

  const works = buildIndex([
    '# References',
    '- Amabile, T. M. (1983). The social psychology of creativity.\n- Amabile, T. M. (1996). *Creativity in context*.\n- Autor, D., Levy, F., & Murnane, R. (2003). Skill content.',
    'Acemoglu, D. and Scott, A., 1994. Asymmetries. Journal of Economics, 34(1).',
    '[Acemoglu *et al.*, 2022] Daron Acemoglu, David Autor. Artificial intelligence and jobs.',
    'Amabile, T. M. 1988. A model of creativity.',
    'De Dreu, C. K. W. (2008). The virtue of conflict.',
    'AgeUK, (2015). Later life in a digital world.'
  ]).works
  const cited = (text: string) => findCitations(text, works).map((c) => [text.slice(c.start, c.end), c.entries.length])

  it('作者–年份：参考文献的几种写法', () => {
    expect(works.map((w) => `${w.author}|${w.year}`)).toEqual(['Amabile|1983', 'Amabile|1996', 'Autor|2003', 'Acemoglu|1994', 'Acemoglu|2022', 'Amabile|1988', 'De Dreu|2008', 'AgeUK|2015'])
  })

  it('作者–年份：括号式、叙述式、中文译文', () => {
    expect(cited('as shown (Autor, Levy, & Murnane, 2003; De Dreu, 2008).')).toEqual([['Autor, Levy, & Murnane, 2003', 1], ['De Dreu, 2008', 1]])
    expect(cited("Amabile's (1983, 1996) model")).toEqual([["Amabile's (1983", 1], ["Amabile's (1983, 1996", 1]])
    expect(cited('Acemoglu et al. (2022) argue; see [Acemoglu and Scott, 1994]')).toEqual([['Acemoglu et al. (2022', 1], ['Acemoglu and Scott, 1994', 1]])
    expect(cited('已有研究（Amabile 等，1988）发现')).toEqual([['Amabile 等，1988', 1]])
  })

  it('作者–年份：正文里单纯的年份、不在参考文献里的不算', () => {
    expect(cited('In 2003 the market grew. Autor studied this before 2003. (Smith, 2003)')).toEqual([])
  })

  it('姓后带首字母、年份带后缀、引用里带首字母', () => {
    const w = buildIndex(['# References', 'Lettmayr C., Nehls H., (2012). Skill mismatch.', 'ONS., (2019). Digital divide.', 'Lassébie, J. (2021). Skills.']).works
    for (const text of ['(Lettmayr and Nehls, 2012)', 'ONS, 2019b', 'Lassébie, J., et al., 2021']) expect(findCitations(text, w), text).toHaveLength(1)
  })

  it('大小写与 et. al 的写法', () => {
    const w = buildIndex(['# References', 'Cedefop, 2020. Skills Panorama.', 'Mikolov T., Chen K. (2013). Estimation.']).works
    for (const text of ['CEDEFOP, 2020', 'Mikolov et. al., 2013']) expect(findCitations(text, w), text).toHaveLength(1)
    expect(findCitations('the cedefop 2020 plan', w)).toHaveLength(0)
  })

  it('中文句号做题注分隔', () => {
    expect(buildIndex(['![a](a.png)', '> **图 2。** 说明']).figures.get('fig2')).toBe('![a](a.png)\n\n> **图 2。** 说明')
  })

  it('题注的几种摆法', () => {
    const f = buildIndex([
      'Table 1 displays descriptive statistics.', '![x](a.png)', '> **Figure 1 | Fraction.** Text', '**FIGURE 2**\n**Model**', '![y](b.png)',
      '| a |\n|---|\n| 1 |', '**Table 1.** Below its table.', '**TABLE 2**', '**Descriptive statistics**', '| b |\n|---|\n| 2 |', '![z](c.png)\n**Figure 3.** Same block.'
    ]).figures
    expect(f.get('fig1')).toBe('![x](a.png)\n\n> **Figure 1 | Fraction.** Text')
    expect(f.get('fig2')).toBe('**FIGURE 2**\n**Model**\n\n![y](b.png)')
    expect(f.get('tab1')).toBe('| a |\n|---|\n| 1 |\n\n**Table 1.** Below its table.')
    expect(f.get('tab2')).toBe('**TABLE 2**\n\n**Descriptive statistics**\n\n| b |\n|---|\n| 2 |')
    expect(f.get('fig3')).toBe('![z](c.png)\n**Figure 3.** Same block.')
  })
})
