import { describe, expect, it } from 'vitest'
import { anchorOf } from '@shared/marks'
import { readTwin, shownSpan, twinJobs, twinKey, twinLocal, twinNear, twinPaper, twinPrompt, type TwinJob } from '@shared/twin'
import type { PairRow } from '@shared/types'

const row = (index: number, source: string, translation: string | null, status: PairRow['status'] = 'done'): PairRow => ({ index, source, translation, status, verbatim: false })
const rows = [
  row(0, 'The role theory is old. We use role theory here.', '角色理论很老。我们在此使用角色理论。'),
  row(1, 'Set $d_k$ to 64. It works well.', '令 $d_k$ 为 64。效果很好。'),
  row(2, 'Not yet done.', null, 'pending')
]
const source = twinPaper(rows, 'source')
const translated = twinPaper(rows, 'translated')
const at = (text: string, quote: string, from = 0) => { const i = text.indexOf(quote, from); return anchorOf(text, i, i + quote.length) }
const job = (from: string, quote: string, to: string): TwinJob => { const start = from.indexOf(quote); return { row: 0, from, start, end: start + quote.length, to } }
const cut = (text: string, spans: [number, number][] | null) => spans?.map(([a, b]) => text.slice(a, b))

describe('划中的对到哪一段', () => {
  it('同一段里出现两次，认的是划的那一处', () => {
    const text = source.doc.text
    const [j] = twinJobs(source, translated, at(text, 'role theory', text.indexOf('We use')))!
    expect(j.start).toBe(rows[0].source.lastIndexOf('role theory'))
    expect(twinPrompt(j)).toContain('We use ⟦role theory⟧ here')
  })
  it('跨段的一段一处；从译文划也一样', () => {
    const jobs = twinJobs(source, translated, at(source.doc.text, 'We use role theory here.\n\nSet'))!
    expect(jobs.map((j) => [j.row, j.from.slice(j.start, j.end)])).toEqual([[0, 'We use role theory here.'], [1, 'Set']])
    expect(twinJobs(translated, source, at(translated.doc.text, '效果很好'))![0]).toMatchObject({ row: 1, to: rows[1].source })
  })
  it('没译的段两边显示的一样，原样对过去', () => {
    const [j] = twinJobs(source, translated, at(source.doc.text, 'Not yet'))!
    expect(twinLocal(j)).toEqual([[0, 7]])
  })
  it('半个公式补成整个', () => {
    const text = source.doc.text
    const i = text.indexOf('d_k')
    expect(twinJobs(source, translated, anchorOf(text, i, i + 3))![0]).toMatchObject({ start: 4, end: 9 })
  })
  it('稿子里没有的就是没有', () => expect(twinJobs(source, translated, at('Completely unrelated sentence', 'unrelated sentence'))).toBeNull())
})

describe('不问模型就准的', () => {
  it('公式、数字、整段', () => {
    const [a, b] = [rows[1].source, rows[1].translation!]
    expect(cut(b, twinLocal(job(a, '$d_k$', b)))).toEqual(['$d_k$'])
    expect(cut(b, twinLocal(job(a, '64', b)))).toEqual(['64'])
    expect(cut(b, twinLocal(job(a, 'Set $d_k$ to 64. It works well', b)))).toEqual([b])
    expect(twinLocal(job(a, 'works', b))).toBeNull()
  })
  it('长数字、长词里的一截不算', () => {
    expect(twinLocal(job('about 64 items', '64', '约 1640 项'))).toBeNull()
    expect(twinLocal(job('use net here', 'net', '用 internet'))).toBeNull()
  })
})

describe('先标着的句子', () => {
  it('句数一样标那句，不一样标整段', () => {
    const { source: a, translation: b } = rows[0]
    expect(cut(b!, [twinNear(job(a, 'We use', b!))])).toEqual(['我们在此使用角色理论。'])
    expect(twinNear(job(a, 'We use', '合成一句。'))).toEqual([0, 5])
  })
  it('表格标那一行', () => {
    const [a, b] = ['| A | B |\n|---|---|\n| cat | dog |', '| 甲 | 乙 |\n|---|---|\n| 猫 | 狗 |']
    expect(cut(b, [twinNear(job(a, 'dog', b))])).toEqual(['| 猫 | 狗 |'])
  })
})

describe('核对模型的回答', () => {
  const to = '角色理论很老。我们在此使用角色理论。'
  it('几处一样的凭前文认；分几截按先后排，挨着的并起来', () => {
    expect(readTwin({ parts: [{ text: '角色理论', before: '在此使用' }] }, to)).toEqual([[13, 17]])
    expect(readTwin({ parts: [{ text: '角色理论', before: '' }] }, to)).toEqual([[0, 4]])
    expect(cut(to, readTwin({ parts: [{ text: '使用' }, { text: '很老' }] }, to))).toEqual(['很老', '使用'])
    expect(cut(to, readTwin({ parts: [{ text: '我们' }, { text: '在此' }] }, to))).toEqual(['我们在此'])
  })
  it('编的、说不清哪一处的、不成样子的都不要', () => {
    expect(readTwin({ parts: [{ text: '角色 理论' }] }, to)).toEqual([])
    expect(readTwin({ parts: [{ text: '角色理论', before: '不存在' }] }, to)).toEqual([])
    expect(readTwin({ parts: [{ text: '很老' }, { text: '瞎编' }] }, to)).toEqual([])
    for (const v of [null, {}, { parts: 'x' }, { parts: [null] }]) expect(readTwin(v, to)).toEqual([])
  })
})

it('显示出来的文字里找得到：记号没了，重复的词按前后文认', () => {
  const piece = '**角色理论**很老。我们在此使用角色理论。'
  const from = piece.lastIndexOf('角色理论')
  expect(shownSpan('角色理论很老。我们在此使用角色理论。', piece, [from, from + 4])).toEqual({ start: 13, end: 17 })
})
it('段落、位置、译文变了，都不再是同一处', () => {
  const a = job('one two', 'two', '一二')
  expect(new Set([a, { ...a, to: '一贰' }, { ...a, start: 3 }, { ...a, from: 'one twO' }].map(twinKey)).size).toBe(4)
})
