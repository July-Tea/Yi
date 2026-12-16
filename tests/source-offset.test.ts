import { describe, expect, it } from 'vitest'
import { sourceOffset } from '../src/shared/source-offset'

const cut = (source: string, before: string, edge: 'start' | 'end' = 'end') => source.slice(0, sourceOffset(source, before, 'rest', edge))

describe('sourceOffset', () => {
  it('跳过标题与强调记号', () => {
    expect(cut('## A **bold** move', 'A bo')).toBe('## A **bo')
  })
  it('不匹配链接地址里的字符', () => {
    expect(cut('see [here](http://a.io/now) now', 'see here n')).toBe('see [here](http://a.io/now) n')
  })
  it('起点跳过空白', () => {
    expect(cut('one two', 'one ', 'start')).toBe('one ')
  })
  it('不把收尾记号切开', () => {
    expect(cut('A **bold** move', 'A bold')).toBe('A **bold**')
    expect(cut('see [here](http://a.io) now', 'see here', 'start')).toBe('see [here](http://a.io) ')
  })
  it('段首与段尾', () => {
    expect(sourceOffset('**a**', '', 'a', 'start')).toBe(0)
    expect(sourceOffset('**a**', 'a', '', 'end')).toBe(5)
  })
})
