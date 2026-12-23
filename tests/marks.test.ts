import { describe, expect, it } from 'vitest'
import { anchorOf, applyMark, haystack, locateMark, plainQuote, readMarks, type Mark } from '@shared/marks'
import { editNote } from '@shared/notes'
import { captureTools, describeMarks, markFor, studyTools } from '../src/main/agent/study-tools'

const doc = 'Alpha beta gamma delta. The same words appear here. Something else in between. The same words appear here. The end of the paper is near.'
const at = (text: string, quote: string, from = 0) => { const i = text.indexOf(quote, from); return anchorOf(text, i, i + quote.length) }
const found = (text: string, a: Parameters<typeof locateMark>[1]) => { const h = locateMark(haystack(text), a); return h && text.slice(h.start, h.end) }

describe('批注的位置', () => {
  it('同一句话出现两次，按前后文认出划的是哪一处', () => {
    const second = doc.lastIndexOf('The same words')
    expect(locateMark(haystack(doc), at(doc, 'The same words appear here', second))!.start).toBe(second)
    const moved = 'New opening paragraph. ' + doc
    expect(locateMark(haystack(moved), at(doc, 'The same words appear here', second))!.start).toBe(second + 23)
  })
  it('空白、标点和大小写变了也找得到', () => {
    expect(found(doc.replace('gamma delta', 'gamma,\n delta'), at(doc, 'beta gamma delta'))).toBe('beta gamma,\n delta')
  })
  it('中间改了几个字，按两头和前后文找', () => {
    const quote = 'The same words appear here. Something else in between'
    expect(found(doc.replace('Something else', 'Some other thing'), at(doc, quote))).toBe('The same words appear here. Some other thing in between')
    expect(found(doc.replace('Something else in between', 'Rewritten'), at(doc, 'Something else in between'))).toBe('Rewritten')
  })
  it('整段没了就是没了，不乱指', () => {
    expect(found('Completely different content now.', at(doc, 'Something else in between'))).toBeNull()
  })
  it('只划了符号也能标', () => {
    expect(found('a → b', at('a → b', '→'))).toBe('→')
  })
})

describe('批注的存取', () => {
  const mark: Mark = { id: 'a', side: 'source', color: 'yellow', quote: 'q', prefix: '', suffix: '', pos: 0, by: 'me', at: '', comments: [] }
  it('加评论、删评论；没颜色也没评论的自动消失', () => {
    const talk = { ...mark, color: undefined, comments: [{ id: 'c', by: 'me' as const, text: 'hi', at: '' }] }
    expect(applyMark([talk], { type: 'uncomment', id: 'a', comment: 'c' })).toEqual([])
    expect(applyMark([mark], { type: 'comment', id: 'a', comment: talk.comments[0] })[0].comments).toHaveLength(1)
  })
  it('坏条目丢掉，好的留下', () => {
    expect(readMarks([null, {}, { id: 1 }, { ...mark, color: 'red' }, mark]).map((m) => m.id)).toEqual(['a'])
    expect(readMarks('x')).toEqual([])
  })
})

describe('Agent 的批注与笔记工具', () => {
  it('引文带 Markdown 记号也对得上，对不上就不标', () => {
    const source = 'The **growth** rate follows [Smith](#fn) closely.'
    expect(markFor(source, 'The **growth** rate', { id: 'x', color: 'green', comments: [] })?.quote).toBe('The growth rate')
    expect(markFor(source, 'invented sentence', { id: 'x', color: 'green', comments: [] })).toBeNull()
    expect(plainQuote(source)).toBe('The growth rate follows Smith closely.')
  })
  it('写笔记：默认追加；替换要唯一', async () => {
    let note = 'mine\n'
    const tools = studyTools({ id: () => 'i', doc: async () => doc, marks: async () => [], addMark: async () => {}, notes: async () => note, editNotes: async (e) => { const r = editNote(note, e); if ('error' in r) throw new Error(r.error); note = r.text } })
    const write = tools.find((t) => t.name === 'write_notes')!
    await write.execute('1', { text: 'more' })
    expect(note).toBe('mine\n\nmore\n')
    await write.execute('2', { text: 'yours', find: 'mine' })
    expect(note).toBe('yours\n\nmore\n')
    await expect(write.execute('3', { text: 'x', find: 'nope' })).rejects.toThrow(/没有这段/)
    expect(describeMarks([])).toMatch(/还没有/)
  })
  it('截图：范围不合法时说清原因，不去截', async () => {
    let shots = 0
    const capture = captureTools({ ready: async () => ({ pages: 3 }), find: async () => null, shoot: async () => { shots++; return null }, onCaptured: () => {} }).find((t) => t.name === 'capture_figure')!
    const ok = { page: 1, x: 0.1, y: 0.1, width: 0.5, height: 0.5 }
    await expect(capture.execute('1', { ...ok, page: 9 })).rejects.toThrow(/1–3/)
    await expect(capture.execute('1', { ...ok, x: 120 })).rejects.toThrow(/不是像素/)
    expect(shots).toBe(0)
    await capture.execute('1', ok)
    expect(shots).toBe(1)
  })
})
