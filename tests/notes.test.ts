import { describe, expect, it } from 'vitest'
import { describeNote, findPatch, flipPatch, headingAt, patchOf, editNote, imageLines, insertBlock, mathBlocks, placeBlock, nextVersions, noteEditOf, thinVersions, type NoteVersion } from '@shared/notes'

const T = Date.parse('2026-01-01T00:00:00Z')
const v = (by: NoteVersion['by'], text: string, at = T): NoteVersion => ({ by, text, at: new Date(at).toISOString() })

describe('笔记的历史版本', () => {
  it('越旧留得越稀：今天全留，一周内每小时一版，更早每天一版，留的都是最后一版', () => {
    const at = (day: number, h: number, m: number) => new Date(2026, 5, day, h, m).getTime()
    const list = [v('me', 'old1', at(1, 9, 0)), v('ai', 'old2', at(1, 18, 0)), v('me', 'week1', at(18, 9, 0)), v('ai', 'week2', at(18, 9, 40)), v('me', 'week3', at(18, 10, 5)), v('me', 'now1', at(20, 9, 0)), v('ai', 'now2', at(20, 9, 5))]
    const kept = thinVersions(list, at(20, 12, 0))
    expect(kept.map((x) => x.text)).toEqual(['old2', 'week2', 'week3', 'now1', 'now2'])
    expect(thinVersions(kept, at(20, 12, 0))).toEqual(kept)
    expect(thinVersions([], T)).toEqual([])
  })
  it('第一次写就留一版', () => expect(nextVersions([], '', 'a', 'me', T)).toEqual([v('me', 'a')]))
  it('以前没有历史的笔记，先把原样留下', () => expect(nextVersions([], 'old', 'old new', 'ai', T)!.map((x) => x.text)).toEqual(['old', 'old new']))
  it('连续打字算同一版，不落盘', () => expect(nextVersions([v('me', 'a')], 'ab', 'abc', 'me', T + 60_000)).toBeNull())
  it('隔久了、换了人写，另起一版；前一版以动笔前的内容为准', () => {
    expect(nextVersions([v('me', 'a')], 'abc', 'abcd', 'me', T + 11 * 60_000)!.map((x) => x.text)).toEqual(['abc', 'abcd'])
    expect(nextVersions([v('me', 'a')], 'abc', 'abc AI', 'ai', T + 1000)!.map((x) => [x.by, x.text])).toEqual([['me', 'abc'], ['ai', 'abc AI']])
  })
  it('一下删掉大半，删之前的那份找得回来', () => {
    expect(nextVersions([v('me', 'x')], 'long long text', 'l', 'me', T + 1000)!.map((x) => x.text)).toEqual(['long long text', 'l'])
    expect(nextVersions([v('me', 'x')], 'text', '', 'me', T + 1000)!.map((x) => x.text)).toEqual(['text', ''])
  })
  it('恢复旧版本单独算一版；没变化不记', () => {
    expect(nextVersions([v('me', 'a')], 'b', 'a', 'me', T + 1, true)).toHaveLength(2)
    expect(nextVersions([v('me', 'a')], 'a', 'a', 'me', T)).toBeNull()
  })
  it('不会越攒越多', () => {
    let list: NoteVersion[] = []
    for (let i = 0; i < 190; i++) list = nextVersions(list, 'n' + i, 'n' + (i + 1), i % 2 ? 'me' : 'ai', T + i) ?? list
    expect(list).toHaveLength(100)
    expect(list.at(-1)!.text).toBe('n190')
  })
})

describe('放进笔记', () => {
  it('没有光标放末尾', () => expect(insertBlock('a\n', '> q')).toEqual({ text: 'a\n\n> q\n', end: 6 }))
  it('空笔记', () => expect(insertBlock('', '> q').text).toBe('> q\n'))
  it('接在光标那一段后面', () => {
    const r = insertBlock('one\n\ntwo\n\nthree\n', '> q', 6)
    expect(r.text).toBe('one\n\ntwo\n\n> q\n\nthree\n')
    expect(r.text.slice(0, r.end).endsWith('> q')).toBe(true)
  })
  it('光标在最后一段、或越界', () => { expect(insertBlock('one\n\ntwo', 'q', 7).text).toBe('one\n\ntwo\n\nq\n'); expect(insertBlock('one', 'q', 99).text).toBe('one\n\nq\n') })
})

describe('AI 改笔记的某一处', () => {
  const note = '# 笔记\n\n## 方法\n用了双重差分。\n第二行。\n\n- 企业\n- 职业\n\n```\na\n\nb\n```\n\n## 发现\n\n需求下降。\n'
  const run = (args: Parameters<typeof noteEditOf>[0], from = note) => { const r = editNote(from, noteEditOf(args)); return 'error' in r ? r.error : r.text }
  it('插在某一段后面、前面，段落不被劈开', () => {
    expect(run({ after: '双重差分', text: '新的' })).toContain('第二行。\n\n新的\n\n- 企业')
    expect(run({ before: '第二行', text: '新的' })).toContain('## 方法\n新的\n\n用了双重差分')
  })
  it('标题后面、文末、最前面', () => {
    expect(run({ after: '## 方法', text: '新的' })).toContain('## 方法\n\n新的\n\n用了双重差分')
    expect(run({ after: '需求下降', text: '新的' })).toBe(note + '\n新的\n')
    expect(run({ before: '# 笔记', text: '新的' }).startsWith('新的\n\n# 笔记')).toBe(true)
  })
  it('列表里加一条不隔开；代码块不从中间插', () => {
    expect(run({ after: '- 企业', text: '- 年份' })).toContain('- 企业\n- 年份\n- 职业\n\n')
    expect(run({ after: 'a', text: '新的' }, '```\na\n\nb\n```\n\n尾\n')).toBe('```\na\n\nb\n```\n\n新的\n\n尾\n')
  })
  it('换一段、整段删掉；空白不一致、抄了记号也认得', () => {
    expect(run({ find: '需求下降', text: '需求上升' })).toContain('需求上升。')
    expect(run({ find: '- 企业\n- 职业', text: '' })).toContain('第二行。\n\n```')
    expect(run({ find: '用了双重差分。 第二行。', text: 'X' })).toContain('## 方法\nX\n\n')
    expect(run({ find: '⟦选中⟧需求下降⟦/选中⟧', text: 'X' })).toContain('X。')
  })
  it('认不出或不止一处时说原因', () => {
    expect(run({ find: '没有的', text: 'x' })).toMatch(/没有这段/)
    expect(run({ after: '同', text: 'x' }, '同\n\n同\n')).toMatch(/不止一处/)
    expect(run({ text: '' })).toMatch(/空的/)
  })
  it('光标和选区标在原处；太长时只给附近', () => {
    expect(describeNote({ text: 'ab\n\ncd\n', from: 2, to: 2 })).toBe('ab⟦光标⟧\n\ncd')
    expect(describeNote({ text: 'ab\n\ncd\n', from: 4, to: 6 })).toBe('ab\n\n⟦选中⟧cd⟦/选中⟧')
    expect(describeNote({ text: ' \n' })).toMatch(/空的/)
    const long = '## 开头\n\n' + '字'.repeat(20000) + '\n\n## 结尾\n\n完\n'
    const seen = describeNote({ text: long, from: 10000, to: 10000 })
    expect(seen.length).toBeLessThan(12300)
    expect(seen).toMatch(/## 结尾[\s\S]*⟦光标⟧/)
  })
})

describe('放进单独的一块', () => {
  const put = (note: string, at: number) => { const r = placeBlock(note, '![](a.png)', at); const text = note.slice(0, r.from) + r.insert + note.slice(r.to); expect(text.slice(r.start, r.end)).toBe('![](a.png)'); return text }
  it('空笔记、空行、段落中间、末尾', () => {
    expect(put('', 0)).toBe('![](a.png)\n')
    expect(put('甲\n\n\n\n乙', 3)).toBe('甲\n\n![](a.png)\n\n乙')
    expect(put('甲\n\n乙', 2)).toBe('甲\n\n![](a.png)\n\n乙')
    expect(put('甲一\n甲二\n\n乙', 1)).toBe('甲一\n甲二\n\n![](a.png)\n\n乙')
    expect(put('甲', 1)).toBe('甲\n\n![](a.png)\n')
    expect(put('甲\n', 2)).toBe('甲\n\n![](a.png)\n')
  })
  it('别处一个字不动', () => { const note = '甲  \n\n\n\n乙 \n\n\n'; for (let i = 0; i <= note.length; i++) expect(put(note, i).replace('![](a.png)', '').replace(/\n+/g, '\n').trimStart()).toBe(note.replace(/\n+/g, '\n')) })
})
describe('独占几行的公式', () => {
  const found = (t: string) => mathBlocks(t).map((r) => t.slice(r.from, r.to))
  it('里面像列表、标题、空行都不拆开', () => expect(found('文字\n$$\na\n+ b\n\n= c\n$$\n后面')).toEqual(['$$\na\n+ b\n\n= c\n$$']))
  it('代码块里的、没写完的不算', () => { expect(found('```\n$$\na\n$$\n```\n\n$$\nb')).toEqual([]); expect(found('$$x$$')).toEqual([]) })
})
it('单独一行的图片路径写成图片，写好的不动', () => {
  expect(imageLines('前\nassets/a b.png\n![](assets/c.png)\n见 assets/d.png')).toBe('前\n![](assets/a%20b.png)\n![](assets/c.png)\n见 assets/d.png')
})

describe('AI 写的一处：撤销、恢复', () => {
  const add = (note: string, args: Parameters<typeof noteEditOf>[0]) => { const r = editNote(note, noteEditOf(args)); if ('error' in r) throw new Error(r.error); return r.text }
  const note = '# 笔记\n\n## 方法\n\n原来的一句。\n\n## 想法\n\n我自己的想法。\n'
  it('撤销、恢复都一字不差；说得出写在哪个标题下', () => {
    for (const [args, under] of [[{ text: '新的。' }, '想法'], [{ after: '原来的一句', text: '新的。' }, '方法'], [{ find: '原来的一句。', text: '换了。' }, '方法'], [{ text: '## 结论\n\n新的。' }, '结论'], [{ before: '我自己的', text: '新的。' }, '想法']] as const) {
      const after = add(note, args)
      const p = patchOf(note, after)
      expect(headingAt(after, p)).toBe(under)
      expect(flipPatch(after, p)).toBe(note)
      expect(flipPatch(note, p, true)).toBe(after)
    }
    const p = patchOf('', '新的。\n')
    expect(flipPatch('新的。\n', p)).toBe('')
    expect(flipPatch('', p, true)).toBe('新的。\n')
  })
  it('别处又改过、后面接着写了，照样只撤这一处', () => {
    const after = add(note, { after: '原来的一句', text: '这是新写的一段。' })
    const p = patchOf(note, after)
    expect(flipPatch('开头加的。\n\n' + after, p)).toBe('开头加的。\n\n' + note)
    const end = add(note, { text: '末尾新写的一段。' })
    const more = add(end, { text: '再写一段。' })
    expect(flipPatch(more, patchOf(note, end))).not.toContain('末尾新写的一段')
    expect(flipPatch(more, patchOf(note, end))).toContain('再写一段。')
  })
  it('那几个字又被改过就不动', () => {
    const after = add(note, { after: '原来的一句', text: '这是新写的一段。' })
    expect(findPatch(after.replace('新写', '我改'), patchOf(note, after))).toBeNull()
  })
})
