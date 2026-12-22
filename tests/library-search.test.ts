import { describe, expect, it } from 'vitest'
import { excerpt, hitsIn, matcher, nearestRow, searchable, searchBlocks } from '../src/shared/library-search'

const find = (query: string, o = {}) => matcher({ query, caseSensitive: false, wholeWord: false, ...o })
const cut = (block: string, query: string) => excerpt(block, hitsIn(block, find(query)))

describe('全局查找', () => {
  it('标签名、图片和链接地址里的不算命中', () => {
    expect(hitsIn('<td>td</td> ![图](assets/td.png) [td](http://td.com)', find('td'))).toHaveLength(2)
    expect(hitsIn('a < td and b > c', find('td'))).toHaveLength(1)
  })
  it('摘句去掉标记，命中的文字在奇数项', () => {
    expect(cut('## The **attention** model [link](http://x)', 'attention')).toEqual(['The ', 'attention', ' model link'])
    expect(cut('| a | beta |\n|---|---|\n| c | d |', 'beta')).toEqual(['a ', 'beta', ' c d'])
    expect(cut('<table><tr><td>x</td><td>beta</td></tr></table>', 'beta')).toEqual(['x ', 'beta', ''])
  })
  it('命中靠后时从附近摘起，不截断英文单词；很长时截短', () => {
    const [lead, hit, rest] = cut('word '.repeat(100) + 'needle ' + 'tail '.repeat(200), 'needle')
    expect(lead).toMatch(/^…(word )+$/)
    expect(hit).toBe('needle')
    expect(lead.length + rest.length).toBeLessThan(200)
    expect(cut('甲'.repeat(80) + '注意力机制', '注意力')[0].length).toBeLessThan(26)
  })
  it('一段里多处命中都标出来，长段截断时标记仍成对', () => {
    expect(cut('cat dog cat', 'cat')).toEqual(['', 'cat', ' dog ', 'cat', ''])
    expect(cut('cat '.repeat(500), 'cat').length % 2).toBe(1)
  })
  it('段号、处数、方向', () => {
    expect(searchBlocks(['x', null, 'cat Cat'], 'translated', find('cat'))).toMatchObject([{ side: 'translated', row: 2, count: 2 }])
    expect(searchBlocks(['cat Cat'], 'source', find('cat', { caseSensitive: true }))[0].count).toBe(1)
    expect(searchBlocks(['concat'], 'source', find('cat', { wholeWord: true }))).toEqual([])
  })
  it('稿子改过后找最近的一段', () => {
    expect(nearestRow(['a', 'x', 'x', 'a'], 2, find('a'))).toBe(3)
    expect(nearestRow(['a'], 9, find('a'))).toBe(0)
    expect(nearestRow(['x'], 0, find('a'))).toBe(-1)
  })
  it('单个字母不翻全文，单个汉字可以', () => {
    expect([searchable('a'), searchable('熵'), searchable('ab')]).toEqual([false, true, true])
  })
})
