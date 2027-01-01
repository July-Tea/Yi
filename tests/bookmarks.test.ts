import { describe, expect, it } from 'vitest'
import { bookmarkPage, readBookmarks } from '../src/shared/bookmarks'

const blocks = ['# Title', 'The first paragraph talks about attention and memory in long reading.', '## Method', 'Each participant read four blocks of equal length in a quiet room.']
const mark = (row: number) => ({ id: 'a', ...bookmarkPage(blocks).anchor(row) })

describe('书签', () => {
  it('记下哪一段，就找回哪一段', () => {
    for (const row of blocks.keys()) expect(bookmarkPage(blocks).row(mark(row))).toBe(row)
  })
  it('前面插了段落、这一段改了几个字，还认得', () => {
    const next = ['# Title', 'A new opening.', blocks[1], blocks[2], blocks[3].replace('four', 'five')]
    expect(bookmarkPage(next).row(mark(3))).toBe(4)
  })
  it('那一段删掉了就找不到', () => {
    expect(bookmarkPage(['# Other', 'Nothing alike here.']).row(mark(3))).toBeNull()
  })
  it('读盘时丢掉不合格的条目', () => {
    expect(readBookmarks([{ id: 'a', quote: 'x' }, { id: 'b' }, null])).toEqual([{ id: 'a', quote: 'x', prefix: '', suffix: '', pos: 0 }])
  })
})
