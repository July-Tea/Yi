import { describe, expect, it } from 'vitest'
import { coverText, coveredByEdit, coveredByTranslation } from '@shared/covered'
import { middle, orderedDiff } from '@shared/diff'
import { anchorOf, applyMark, type Mark } from '@shared/marks'

const mark = (text: string, quote: string, side: Mark['side'], more: Partial<Mark> = {}): Mark => { const i = text.indexOf(quote); return { id: quote, side, color: 'yellow', by: 'me', at: '', comments: [], ...anchorOf(text, i, i + quote.length), ...more } }
const row = (source: string, translation: string, status: 'done' | 'stale' | 'pending' = 'done', manual = false) => ({ source, translation, status, manual, verbatim: false })

describe('会被盖掉的批注', () => {
  const rows = [row('One.', '第一段译文说增长。'), row('Two.', '第二段**译文**说下降。', 'stale', true), row('Three.', '第三段译文说持平。')]
  const shown = '第一段译文说增长。第二段译文说下降。第三段译文说持平。'
  const marks = [mark(shown, '说增长', 'translated'), mark(shown, '第二段译文', 'translated'), mark(shown, '说持平', 'translated'), mark('Two.', 'Two', 'source')]
  it('重新翻译一段：只算这一段上的', () => expect(coveredByTranslation(rows, marks, [0]).marks.map((m) => m.quote)).toEqual(['说增长']))
  it('翻译全文：只有过时的那段会被换掉，手动改过的也数出来', () => {
    const c = coveredByTranslation(rows, marks)
    expect([c.marks.map((m) => m.quote), c.manual]).toEqual([['第二段译文'], 1])
    expect(coverText(c)).toBe('1 处高亮、1 段你改过的译文')
  })
  it('跨两段的批注，动了后一段也算', () => expect(coveredByTranslation(rows, [mark(shown, '增长。第二段', 'translated')], [1]).marks).toHaveLength(1))
  it('采纳改动：划中的那句变了才提醒，只动旁边的字不提醒', () => {
    const doc = 'Alpha beta gamma. Delta epsilon.\n\nSecond paragraph here.'
    const m = [mark(doc, 'beta gamma', 'source')]
    expect(coveredByEdit(doc, doc.replace('epsilon', 'zeta'), m).marks).toHaveLength(0)
    expect(coveredByEdit(doc, doc.replace('gamma', 'zeta'), m).marks).toHaveLength(1)
    expect(coveredByEdit(doc, 'Second paragraph here.', m).marks).toHaveLength(1)
  })
  it('取消高亮：有评论的留着，没有的整条去掉', () => {
    const talk = mark(shown, '说增长', 'translated', { comments: [{ id: 'c', by: 'me', text: 't', at: '' }] })
    expect(applyMark([talk, marks[2]], { type: 'patch', id: talk.id, patch: { color: undefined } })).toHaveLength(2)
    expect(applyMark([marks[2]], { type: 'patch', id: marks[2].id, patch: { color: undefined } })).toHaveLength(0)
  })
})
describe('按顺序对照', () => {
  const kinds = (a: string, b: string) => orderedDiff(a, b).map((s) => s.kind).join(' ')
  it('加、删、改、不变', () => {
    expect(kinds('a\n\nb', 'a\n\nnew\n\nb')).toBe('same add same')
    expect(kinds('a\n\nb\n\nc', 'a\n\nc')).toBe('same del same')
    expect(kinds('x\n\nthe old words here\n\ny', 'x\n\nthe new words here\n\ny')).toBe('same change same')
    expect(kinds('', 'a\n\nb')).toBe('add add')
    expect(kinds('a', 'a')).toBe('same')
  })
  it('只取中间不同的一截，不切开单词', () => {
    const m = middle('it rose slowly', 'it raised slowly')
    expect(['it rose slowly'.slice(...m.a), 'it raised slowly'.slice(...m.b)]).toEqual(['rose', 'raised'])
    const add = middle('需求下降', '需求明显下降')
    expect('需求明显下降'.slice(...add.b)).toBe('明显')
  })
})
