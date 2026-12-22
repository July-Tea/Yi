import { describe, expect, it } from 'vitest'
import type { DocRecord } from '../src/shared/types'
import { folderPath, insertBefore, nameTaken, reorder, sanitize, sortDocs, sortFolders, subtreeIds } from '../src/shared/tree'

const f = (id: string, parent?: string) => ({ id, name: id.toUpperCase(), ...(parent ? { parent } : {}) })
const tree = [f('a'), f('b', 'a'), f('c', 'b'), f('d')]

describe('文件夹树', () => {
  it('子孙集合包含自身', () => expect([...subtreeIds(tree, 'a')].sort()).toEqual(['a', 'b', 'c']))
  it('路径', () => expect(folderPath(tree, 'c')).toBe('A / B / C'))
  it('同级重名检测，改名时排除自己', () => {
    expect(nameTaken(tree, undefined, 'D')).toBe(true)
    expect(nameTaken(tree, undefined, 'D', 'd')).toBe(false)
    expect(nameTaken(tree, 'a', 'D')).toBe(false)
  })
  it('修复：父节点缺失、成环都提升到顶层', () => {
    const bad = [f('x', 'missing'), f('p', 'q'), f('q', 'p'), f('ok')]
    const fixed = sanitize(bad)
    expect(fixed.find((n) => n.id === 'x')?.parent).toBeUndefined()
    expect(fixed.filter((n) => n.id === 'p' || n.id === 'q').every((n) => !n.parent)).toBe(true)
  })
})

describe('排序', () => {
  const d = (id: string, updated: string, title: string, year?: number) => ({ id, updated, title, paper: year ? { authors: [], year } : undefined }) as DocRecord
  const docs = [d('a', '2026-01', '论文 10', 2019), d('b', '2026-03', '论文 2'), d('c', '2026-02', '论文 1', 2024)]
  const ids = (list: { id: string }[]) => list.map((x) => x.id).join('')
  it('手动：排过的按顺序，没排过的在最前、新的在上', () => {
    expect(ids(sortDocs(docs, 'manual', []))).toBe('bca')
    expect(ids(sortDocs(docs, 'manual', ['a', 'c']))).toBe('bac')
  })
  it('更新时间、标题（数字按大小）、年份（没有的在最后）', () => {
    expect(ids(sortDocs(docs, 'updated', ['a']))).toBe('bca')
    expect(ids(sortDocs(docs, 'title', ['a']))).toBe('cba')
    expect(ids(sortDocs(docs, 'year', ['b']))).toBe('cab')
  })
  it('文件夹：手动时没排过的在最后，其余按名称', () => {
    expect(ids(sortFolders(tree, 'manual', ['d', 'b']))).toBe('dbac')
    expect(ids(sortFolders(tree, 'updated', ['d', 'b']))).toBe('abcd')
  })
  it('插入：往前、往后、末尾、多项、来自别处', () => {
    expect(insertBefore(['a', 'b', 'c'], ['c'], 'a').join('')).toBe('cab')
    expect(insertBefore(['a', 'b', 'c'], ['a'], 'c').join('')).toBe('bac')
    expect(insertBefore(['a', 'b', 'c'], ['a', 'c'], null).join('')).toBe('bac')
    expect(insertBefore(['a', 'b'], ['x'], 'b').join('')).toBe('axb')
  })
  it('总顺序：别的层不受影响；不给新顺序则变回没排过', () => {
    expect(reorder(['a', 'x', 'b'], ['b'], ['b', 'a']).join('')).toBe('xba')
    expect(reorder(['a', 'x', 'b'], ['b']).join('')).toBe('ax')
  })
})
