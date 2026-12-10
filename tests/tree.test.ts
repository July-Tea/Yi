import { describe, expect, it } from 'vitest'
import { folderPath, nameTaken, sanitize, subtreeIds } from '../src/shared/tree'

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
