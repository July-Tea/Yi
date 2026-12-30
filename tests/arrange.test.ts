import { mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { groupsOf } from '@shared/columns'
import { layoutDiff, paragraphDiff } from '@shared/diff'
import { arrangeBlocks, findBlock, layoutTools } from '../src/main/agent/layout-tools'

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
  })
})
