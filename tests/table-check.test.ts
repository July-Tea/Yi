import { describe, expect, it } from 'vitest'
import { PageFinder } from '../src/main/figures'
import { checkTables, describeTables, markLooks } from '../src/main/table-check'

const PAGE = 'Occupation Exposure Error Slaughterers and Packers 0.119 (0.00382) Chemists 0.456 (0.0210) Glaziers 0.733 (0.0345)'
const finder = (text: string) => new PageFinder({ pages: 1, layout: async () => ({ width: 600, height: 800, runs: text ? text.split(' ').map((t, i) => ({ text: t, x: (i % 6) / 6, y: Math.floor(i / 6) / 20, w: 0.1, h: 0.02 })) : [] }) })
const table = (name: string, error: string, third = '0.733') => `| Occupation | Exposure | Error |\n|---|---|---|\n| ${name} and Packers | 0.119 | (${error}) |\n| Chemists | 0.456 | (0.0210) |\n| Glaziers | ${third} | (0.0345) |`

describe('表格对照原页', () => {
  it('认错的数字和词列成疑问，带页码', async () => {
    const found = await checkTables(table('Slaughtermen', '0.0382'), finder(PAGE))
    expect(found.map((q) => q.question)).toEqual([expect.stringContaining('「Slaughtermen」，原页上是「Slaughterers」'), expect.stringContaining('「0.0382」，原页上是「0.00382」')])
    expect(found[1]).toMatchObject({ where: '(0.0382)', page: 1, from: 'clean' })
  })
  it('一致的、没有相近写法的、没有文字层的都不报', async () => {
    expect(await checkTables(table('Slaughterers', '0.00382'), finder(PAGE))).toEqual([])
    expect(await checkTables(table('Slaughterers', '0.00382', '9.999'), finder(PAGE))).toEqual([])
    expect(await checkTables(table('Slaughtermen', '0.0382'), finder(''))).toEqual([])
  })
})

describe('网格线', () => {
  const t = table('Slaughterers', '0.00382')
  const look = (v: { x: number; y0: number; y1: number }[], bold: string[] = []) => ({ lines: async () => ({ down: v, across: [] }), bold: async () => bold })
  const down = (x: number, y1 = 1) => ({ x, y0: 0, y1 })
  it('有贯穿整张表的列间竖线才记上，而且只记一次', async () => {
    const { markdown, marked } = await markLooks('Text.\n\n' + t + '\n\nEnd.', finder(PAGE), look([down(0), down(0.3), down(0.301), down(0.6), down(0.99)]))
    expect(marked).toBe(1)
    expect(markdown).toBe('Text.\n\n' + t + '\n<!-- table: lines=grid -->\n\nEnd.')
    expect((await markLooks(markdown, finder(PAGE), look([down(0), down(0.3), down(0.301), down(0.6), down(0.99)]))).marked).toBe(0)
  })
  it('表头是粗体的才记 head=bold', async () => {
    expect((await markLooks(t, finder(PAGE), look([], ['Occupation Exposure', 'Error']))).markdown).toBe(t + '\n<!-- table: head=bold -->')
    expect((await markLooks(t, finder(PAGE), look([], ['Occupation']))).marked).toBe(0)
  })
  it('没有左右外框的，只记列间竖线', async () => {
    expect((await markLooks(t, finder(PAGE), look([down(0.3), down(0.6)]))).markdown).toContain('<!-- table: lines=cols -->')
  })
  it('没有竖线、竖线太短的不记', async () => {
    expect((await markLooks(t, finder(PAGE), look([]))).marked).toBe(0)
    expect((await markLooks(t, finder(PAGE), look([down(0.3, 0.05), down(0.6, 0.05)]))).marked).toBe(0)
  })
})

describe('照原页改画线、横线和粗体', () => {
  // 每行一个高度：表头在 0.10，正文从 0.15 起每行隔 0.05
  const ROWS = [['Variable', 'Before', 'After'], ['Income level', '10.51', '11.62'], ['Schooling', '12.73', '13.84'], ['Observations', '1450', '1450'], ['Urban share', '14.95', '15.16'], ['Observations', '1450', '1450']]
  const page = (rows: string[][]) => new PageFinder({ pages: 1, layout: async () => ({ width: 600, height: 800, runs: rows.flatMap((r, i) => r.map((t, c) => ({ text: t, x: 0.1 + c * 0.3, y: 0.1 + i * 0.05, w: 0.15, h: 0.02 }))) }) })
  const md = (note = '') => [ROWS[0], ['---', '---', '---'], ...ROWS.slice(1)].map((r) => `| ${r.join(' | ')} |`).join('\n') + (note && `\n<!-- table: ${note} -->`)
  const across = (y: number, x0 = 0.1, x1 = 0.85) => ({ y, x0, x1 })
  const EDGE = [across(0.09), across(0.135), across(0.385)]
  const looks = (lines: { down?: { x: number; y0: number; y1: number }[]; across?: ReturnType<typeof across>[] }, bold: string[] = []) => ({ lines: async () => ({ down: [], across: [], ...lines }), bold: async () => bold })
  const run = async (note: string, l: Parameters<typeof looks>[0], bold?: string[]) => (await markLooks(md(note), page(ROWS), looks(l, bold))).markdown

  it('正文里贯穿的横线记成 rules；内容重复的行不会错位；表头下和表尾的不记', async () => {
    expect(await run('', { across: [...EDGE, across(0.285)] })).toBe(md('rules=4'))
  })
  it('断成几截的横线合起来算，短的不算', async () => {
    expect(await run('', { across: [...EDGE, across(0.285, 0.1, 0.4), across(0.285, 0.4, 0.85), across(0.235, 0.4, 0.55)] })).toBe(md('rules=4'))
  })
  it('写得和原页不一样的，照原页改过来', async () => {
    expect(await run('lines=grid head=bold rules=2', { across: EDGE }, ['Table 1'])).toBe(md())
  })
  it('原页上什么线都量不到，不当作没有', async () => {
    expect(await run('lines=grid', {})).toBe(md('lines=grid'))
    expect(await run('head=bold rules=4', {})).toBe(md('head=bold rules=4'))
  })
  it('有外框和竖线，行间大多没有横线的不算完整网格', async () => {
    const down = [0.09, 0.35, 0.65, 0.87].map((x) => ({ x, y0: 0.08, y1: 0.39 }))
    expect(await run('', { down, across: [...EDGE, across(0.285)] })).toBe(md('lines=cols rules=4'))
    expect(await run('', { down, across: [...EDGE, ...[0.185, 0.235, 0.285, 0.335].map((y) => across(y))] })).toBe(md('lines=grid'))
  })
  it('终审的清单写明页码、现在的排法和写错的地方', async () => {
    const list = await describeTables('> Table 2. Outcomes\n\n' + md('merge=B2:C2 rules=4'), page(ROWS))
    expect(list).toContain('1 张表格')
    expect(list).toMatch(/第 1 页「Table 2\. Outcomes」：6 行 3 列.*正文横线在第 4 行下.*B2:C2 无效.*C2 里还有内容/)
    expect(await describeTables('没有表格', page(ROWS))).toBe('')
  })
})
