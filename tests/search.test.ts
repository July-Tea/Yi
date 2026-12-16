import { describe, expect, it } from 'vitest'
import { compile, replaceHits, type SearchOptions } from '../src/shared/search'

const plain: SearchOptions = { caseSensitive: false, wholeWord: false, regex: false }
const run = (text: string, query: string, to: string, options: Partial<SearchOptions> = {}) => {
  const o = { ...plain, ...options }
  return replaceHits(text, compile(query, o).find(text), to, o.regex)
}

describe('查找与替换', () => {
  it('普通模式按字面匹配，替换串原样插入', () => {
    expect(run('a.b A.B axb', 'a.b', '$1\\n')).toBe('$1\\n $1\\n axb')
    expect(run('a.b A.B', 'a.b', 'x', { caseSensitive: true })).toBe('x A.B')
  })
  it('全字匹配：拉丁词看边界，中文旁边算整词', () => {
    expect(run('cat concat cat_2 用cat模型', 'cat', 'dog', { wholeWord: true })).toBe('dog concat cat_2 用dog模型')
    expect(run('大模型好', '模型', '系统', { wholeWord: true })).toBe('大系统好')
  })
  it('正则支持捕获组与换行', () => {
    expect(run('2024-03', '(\\d+)-(\\d+)', '$2/$1 $& $$', { regex: true })).toBe('03/2024 2024-03 $')
    expect(run('ab', '(?<x>a)', '$<x>$<x>', { regex: true })).toBe('aab')
    expect(run('a b', ' ', '\\n', { regex: true })).toBe('a\nb')
    expect(run('a', '(a)', '$12', { regex: true })).toBe('a2')
  })
  it('^ $ 按行匹配；空匹配忽略；错误的正则给出提示', () => {
    expect(run('x\nx', '^x$', 'y', { regex: true })).toBe('y\ny')
    expect(compile('x*', { ...plain, regex: true }).find('abc')).toEqual([])
    expect(compile('(', { ...plain, regex: true }).error).toBeTruthy()
    expect(compile('', plain).find('abc')).toEqual([])
  })
})
