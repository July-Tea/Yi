import { describe, expect, it } from 'vitest'
import { PageFinder } from '../src/main/figures'
import { checkTables, markLooks } from '../src/main/table-check'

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
  const look = (v: { x: number; y0: number; y1: number }[], bold: string[] = []) => ({ verticals: async () => v, bold: async () => bold })
  const down = (x: number, y1 = 1) => ({ x, y0: 0, y1 })
  it('有贯穿整张表的列间竖线才记上，而且只记一次', async () => {
    const { markdown, marked } = await markLooks('Text.\n\n' + t + '\n\nEnd.', finder(PAGE), look([down(0), down(0.3), down(0.301), down(0.6), down(0.99)]))
    expect(marked).toBe(1)
    expect(markdown).toBe('Text.\n\n' + t + '\n<!-- table: lines=grid -->\n\nEnd.')
    expect((await markLooks(markdown, finder(PAGE), look([down(0.3), down(0.6)]))).marked).toBe(0)
  })
  it('表头是粗体的才记 head=bold；自己写明的画线不改', async () => {
    expect((await markLooks(t, finder(PAGE), look([], ['Occupation Exposure', 'Error']))).markdown).toBe(t + '\n<!-- table: head=bold -->')
    expect((await markLooks(t, finder(PAGE), look([], ['Occupation']))).marked).toBe(0)
    expect((await markLooks(t + '\n<!-- table: lines=grid -->', finder(PAGE), look([down(0.3), down(0.6)]))).marked).toBe(0)
  })
  it('没有左右外框的，只记列间竖线', async () => {
    expect((await markLooks(t, finder(PAGE), look([down(0.3), down(0.6)]))).markdown).toContain('<!-- table: lines=cols -->')
  })
  it('没有竖线、竖线太短的不记', async () => {
    expect((await markLooks(t, finder(PAGE), look([]))).marked).toBe(0)
    expect((await markLooks(t, finder(PAGE), look([down(0.3, 0.05), down(0.6, 0.05)]))).marked).toBe(0)
  })
})
