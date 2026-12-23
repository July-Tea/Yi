import { mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { groupsOf } from '@shared/columns'
import { layoutDiff, paragraphDiff } from '@shared/diff'
import type { PdfTextPage } from '@shared/pdf-location'
import { bestRows, describeAbreast, findAbreast, ratioOf } from '../src/main/abreast'
import { formatProblems } from '../src/main/agent/check'
import { arrangeBlocks, findBlock, layoutTools } from '../src/main/agent/layout-tools'
import { PageFinder } from '../src/main/figures'

const img = (n: string) => `![](assets/${n}.png)`
const t1 = '| Group | Mean |\n| --- | --- |\n| Young | 1.2 |'
const t2 = '| Region | Share |\n| --- | --- |\n| North | 0.4 |'

describe('排版工具', () => {
  const doc = ['# Title', img('a'), img('b'), img('c'), '> Figure 1. Panels.', '> Table 1. Means', t1, '> Table 2. Shares', t2, 'We find that growth is slow.', 'We find that prices rise.']
  it('按路径、题注、开头几个字找段', () => {
    expect([findBlock(doc, 'assets/b.png'), findBlock(doc, 'b.png'), findBlock(doc, '![](assets/b.png)'), findBlock(doc, 'Table 2. Shares'), findBlock(doc, '| Region | Share')]).toEqual([2, 2, 2, 7, 8])
    expect(() => findBlock(doc, 'We find that')).toThrow('2 段')
    expect(findBlock(['Table 9 shows more.', '> Table 9. More'], 'Table 9')).toBe(1)
    expect(() => findBlock(doc, 'assets/x.png')).toThrow('没有')
  })
  it('三张图一行，共用图注留在下面；题注代表整张表', () => {
    const three = arrangeBlocks(doc, ['assets/a.png', 'assets/b.png', 'assets/c.png'])
    expect(three.slice(1, 9)).toEqual(['<!-- columns: 1 1 1 -->', img('a'), '<!-- column -->', img('b'), '<!-- column -->', img('c'), '<!-- /columns -->', '> Figure 1. Panels.'])
    const tables = arrangeBlocks(doc, JSON.stringify(['Table 1', '| Region']), [2, 1])
    expect(groupsOf(tables)[0].columns.map((c) => c.map((i) => tables[i]))).toEqual([[doc[5], t1], [doc[7], t2]])
    expect(arrangeBlocks(tables, ['Table 2', 'Table 1']).filter((b) => b.startsWith('<!-- columns')).length).toBe(1)
  })
  it('不合理的排法说清楚原因', () => {
    expect(() => arrangeBlocks(doc, ['assets/a.png'])).toThrow('2 到 4')
    expect(() => arrangeBlocks(doc, ['assets/a.png', 'assets/a.png'])).toThrow('同一段')
    expect(() => arrangeBlocks(doc, ['# Title', 'assets/a.png'])).toThrow('标题')
    expect(() => arrangeBlocks(doc, ['assets/a.png', 'assets/b.png'], [1])).toThrow('widths')
    expect(() => arrangeBlocks([img('a'), '## B', 'x', img('b')], ['a.png', 'b.png'])).toThrow('太远')
  })
  it('写进工作副本；同时调用也不互相覆盖', async () => {
    const file = join(await mkdtemp(join(tmpdir(), 'yi-lay-')), 'doc.md')
    await writeFile(file, doc.join('\n\n') + '\n')
    const [make, undo, size] = layoutTools(file)
    await Promise.all([make.execute('1', { columns: ['a.png', 'b.png'] } as never), make.execute('2', { columns: ['Table 1', 'Table 2'] } as never), size.execute('3', { image: 'assets/c.png', width: 60 } as never)])
    let now = await readFile(file, 'utf8')
    expect(now.match(/<!-- columns/g)).toHaveLength(2)
    expect(now).toContain(`${img('c')}\n<!-- image: width=60% -->`)
    await undo.execute('4', { block: 'a.png' } as never); await undo.execute('5', { block: 'Table 1' } as never); await size.execute('6', { image: 'c.png', width: 0 } as never)
    now = await readFile(file, 'utf8')
    expect(now).toBe(doc.join('\n\n') + '\n')
  })
  it('改动清单：标记不当成段落，另列出排版', () => {
    const before = doc.join('\n\n')
    const after = arrangeBlocks(doc, ['a.png', 'b.png']).join('\n\n')
    expect(paragraphDiff(before, after)).toEqual({ removed: [], added: [] })
    expect(layoutDiff(before, after)).toMatchObject({ gone: 0, groups: [expect.stringContaining('<!-- /columns -->')] })
    expect(layoutDiff(after, before)).toEqual({ groups: [], gone: 1 })
    expect(formatProblems('# T\n\n<!-- columns: 1 1 -->\n\nx', '').join()).toContain('并排标记')
    expect(formatProblems(after, '').join()).not.toContain('并排标记')
  })
})

describe('原页上的并排', () => {
  it('宽高比：三张一行、两行两列、上下排', () => {
    expect(bestRows([1.5, 1.5, 1.5], 4.3)).toEqual([3])
    expect(bestRows([1.5, 1.5, 1.5, 1.5], 1.45)).toEqual([2, 2])
    expect(bestRows([1.5, 1.5], 0.74)).toBeNull()
    expect(bestRows([1.5, 1.5], 12)).toBeNull()
  })
  it('图片文件头', () => {
    const png = Buffer.alloc(32); png.writeUInt32BE(0x89504e47, 0); png.writeUInt32BE(300, 16); png.writeUInt32BE(200, 20)
    expect(ratioOf(png)).toBe(1.5)
    const jpg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 4, 0, 0, 0xff, 0xc0, 0, 17, 8, 0, 100, 0, 200, 0, 0, 0])
    expect(ratioOf(jpg)).toBe(2)
    expect(ratioOf(Buffer.from('nope'))).toBeNull()
  })
  const run = (text: string, x: number, y: number, w = text.length * 0.008) => ({ text, x, y, w, h: 0.012 })
  const page = (runs: ReturnType<typeof run>[]): PdfTextPage => ({ width: 600, height: 800, runs })
  const shots = (region: number) => ({ ratio: async () => 1.5, region: async () => region })
  const prose = (y: number, x = 0.1, w = 0.8) => run('This is an ordinary sentence of body text, long enough to count as real prose here', x, y, w)
  it('共用图注：看那块图的宽高比', async () => {
    const finder = new PageFinder({ pages: 1, layout: async () => page([prose(0.1), run('Figure 1. Growth of output by group and year', 0.1, 0.5)]) })
    const blocks = [img('a'), img('b'), img('c'), '> Figure 1. Growth of output by group and year']
    const hit = await findAbreast(blocks, finder, shots(4.4))
    expect(hit).toEqual([{ page: 1, columns: ['assets/a.png', 'assets/b.png', 'assets/c.png'] }])
    expect(describeAbreast(hit)).toContain('第 1 页')
    expect(await findAbreast(blocks, finder, shots(0.5))).toEqual([])
  })
  it('各有题注的两张表：题注同高才算；双栏页面不算', async () => {
    const blocks = ['> Table 1. Means by age group', t1, '> Table 2. Shares by region', t2]
    const cells = (x: number, list: string[]) => list.map((t, i) => run(t, x, 0.44 + i * 0.02, 0.06))
    const body = [...cells(0.1, ['Group', 'Mean', 'Young', '1.2']), ...cells(0.55, ['Region', 'Share', 'North', '0.4'])]
    const caps = (dy: number) => [run('Table 1. Means by age group', 0.1, 0.4), run('Table 2. Shares by region', 0.55, 0.4 + dy)]
    const look = (runs: ReturnType<typeof run>[]) => findAbreast(blocks, new PageFinder({ pages: 1, layout: async () => page(runs) }), shots(1))
    expect(await look([prose(0.1), ...caps(0), ...body])).toEqual([{ page: 1, columns: ['Table 1. Means by age group', 'Table 2. Shares by region'] }])
    expect(await look([prose(0.1), ...caps(0.2), ...body])).toEqual([])
    const columns = Array.from({ length: 10 }, (_, i) => [prose(0.6 + i * 0.02, 0.08, 0.4), prose(0.6 + i * 0.02, 0.52, 0.4)]).flat()
    expect(await look([...columns, ...caps(0), ...body])).toEqual([])
  })
})
