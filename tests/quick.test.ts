import { describe, expect, it } from 'vitest'
import { insertUnder, noteOfTurns, noteSections, noteWith, sectionNear } from '@shared/notes'
import { around, quickPrompt } from '@shared/quick'

const note = '# 总览\n\n开头\n\n## 方法\n\n甲 [原文](#mark-a)\n\n```\n# 不是标题\n```\n\n## 结果\n\n乙 [原文](#mark-b)\n'
describe('记到哪一节', () => {
  it('认得标题，代码块里的不算', () => expect(noteSections(note).map((s) => [s.title, s.level])).toEqual([['总览', 1], ['方法', 2], ['结果', 2]]))
  it('接在那一节末尾，别的不动', () => {
    const r = insertUnder(note, '新的', '方法')
    expect(r.text).toBe(note.replace('```\n\n## 结果', '```\n\n新的\n\n## 结果'))
    expect(r.text.slice(0, r.end).endsWith('新的')).toBe(true)
  })
  it('最后一节、空的一节、标题没了', () => {
    expect(insertUnder(note, '新的', '结果').text).toBe(note + '\n新的\n')
    expect(insertUnder('## 甲\n## 乙\n', '新的', '甲').text).toBe('## 甲\n\n新的\n\n## 乙\n')
    expect(insertUnder(note, '新的', '删掉了').text).toBe(note + '\n新的\n')
  })
  it('重名的标题按原来第几个', () => expect(insertUnder('## 甲\n\n一\n\n## 甲\n\n二\n', '新的', '甲', 0).text).toBe('## 甲\n\n一\n\n新的\n\n## 甲\n\n二\n'))
  it('附近的原文记在哪就放哪，没有就不猜', () => {
    const marks = [{ id: 'a', pos: 0.2 }, { id: 'b', pos: 0.8 }]
    expect(sectionNear(note, marks, 0.3)).toBe(1)
    expect(sectionNear(note, marks, 0.9)).toBe(2)
    expect(sectionNear(note, [], 0.5)).toBe(-1)
  })
  it('自己的话在前，空着只存原文', () => {
    expect(noteWith(' 我的话 ', 'Q', 'x')).toBe('我的话\n\n> Q [原文](#mark-x)')
    expect(noteWith('  ', 'Q', 'x')).toBe('> Q [原文](#mark-x)')
    expect(noteOfTurns([{ q: '为什么', a: '因为' }], 'Q', 'x')).toBe('> Q [原文](#mark-x)\n\n**为什么**\n\n因为')
  })
})
describe('交给模型的话', () => {
  const text = 'far away\n\n' + 'x'.repeat(3000) + '\n\nbefore\n\nThe key claim here.\n\nafter'
  const anchor = { quote: 'key claim', prefix: 'The ', suffix: ' here.', pos: 0.99 }
  it('带前后文，不带整篇', () => { const a = around(text, anchor); expect(a).toContain('before'); expect(a).toContain('after'); expect(a).not.toContain('far away') })
  it('看着译文时给译文的前后文', () => expect(quickPrompt({ key: 'k', kind: 'ask', anchor: { ...anchor, quote: '关键' }, message: '？', text, translated: '前文\n\n这是关键论断' })).toContain('这是关键论断'))
  it('接着问带上刚才的问答；代拟笔记带上笔记和已经写的', () => {
    expect(quickPrompt({ key: 'k', kind: 'ask', anchor, turns: [{ q: '一问', a: '一答' }], message: '再问', text })).toMatch(/一问[\s\S]*一答[\s\S]*再问/)
    const p = quickPrompt({ key: 'k', kind: 'link', anchor, mine: '草稿', text }, '以前记的')
    expect(p).toContain('以前记的'); expect(p).toContain('草稿')
  })
})
