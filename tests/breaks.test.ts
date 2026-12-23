import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, test } from 'vitest'
import { findBreaks } from '../src/main/breaks'
import { breaksTool, describeBreaks } from '../src/main/agent/breaks-tool'

const head = '# Title\n\nA. Writer, University of Somewhere\n\n## Method\n\n'
const kinds = (md: string) => findBreaks(head + md).map((b) => b.kind + (b.strong ? '!' : ''))

describe('找疑似断段', () => {
  test('一句话被图切开：指出接哪一段，行号对得上', () => {
    const md = head + 'We asked every participant to report the\n\n![](a.png)\n\n> Figure 1. Setup.\n\nAverage score of the week.\n'
    const [b, ...rest] = findBreaks(md)
    expect(rest).toEqual([])
    expect(b).toMatchObject({ kind: 'cut', strong: true, next: { text: 'Average score of the week.' } })
    expect(md.split('\n')[b.line - 1]).toContain('report the')
    expect(md.split('\n')[b.next!.line - 1]).toContain('Average score')
  })
  test('后半截丢了、断在标题前，也列出来', () => {
    expect(kinds('The first group was larger than the second and\n\n## Results\n\nAll good here in this text.')).toEqual(['open!'])
    expect(kinds('The first group was larger than the second group\n\nAnother paragraph starts here.')).toEqual(['open'])
  })
  test('前一段已收尾，后一段却以小写开头', () => {
    expect(kinds('This one ends as it should.\n\nand this one has lost its beginning.')).toEqual(['orphan!'])
  })
  test('断口在脚注号、斜体、连字符处', () => {
    expect(kinds('The participants were recruited from differ-\n\nent schools in the city.')).toEqual(['cut!'])
    expect(kinds('The participants came from several schools.[^3]\n\nNext one is fine.')).toEqual([])
    expect(kinds('*The participants came from several schools.*\n\nNext one is fine.')).toEqual([])
    expect(kinds('She said “the schools are all closed today.”\n\nNext one is fine.')).toEqual([])
  })
  test('本来就没有标点的不报：作者、公式引导语、公式后的 where、列表、题注、参考文献', () => {
    expect(kinds('The growth rate of the population is given by\n\n$$x = 1$$\n\nwhere x is the rate.')).toEqual([])
    expect(kinds('The following steps were taken in this order\n\n- first\n- second')).toEqual([])
    expect(kinds('> Figure 2. A caption without any punctuation at the end\n\nFine.')).toEqual([])
    expect(kinds('Fine.\n\n## References\n\nSmith, J. (2020). A title without an ending stop, Journal of Things\n\nvan Dijk, T. (2019). Another')).toEqual([])
  })
  test('参考文献后面的附录照样查；中文也查', () => {
    expect(kinds('Fine.\n\n## References\n\nSmith 2020\n\n## Appendix\n\nThe appendix also has a paragraph that is cut by the')).toEqual(['open!'])
    expect(kinds('本研究邀请了三所学校的学生参加，并且要求他们每天记录，\n\n一共持续两周。')).toEqual(['cut!'])
  })
  test('工具只读；太多时分页，把握大的在前', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'yi-breaks-'))
    const file = join(dir, 'doc.md')
    const md = head + 'The first group was larger than the second and\n'
    await writeFile(file, md)
    const r = await breaksTool(file).execute('1', {}, undefined as never, undefined as never)
    expect((r.content[0] as { text: string }).text).toContain('共 1 处可疑')
    expect(await readFile(file, 'utf8')).toBe(md)
    await rm(dir, { recursive: true })
    const many = Array.from({ length: 60 }, (_, i) => ({ line: i + 1, kind: 'open' as const, strong: i >= 50, text: 'x' }))
    expect(describeBreaks(many)).toMatch(/第 1 页，共 2 页[\s\S]*第 60 行/)
    expect(describeBreaks(many, 2).match(/^\d+\. /gm)).toHaveLength(20)
    expect(describeBreaks([])).toBe('没有找到疑似断段。')
  })
})
