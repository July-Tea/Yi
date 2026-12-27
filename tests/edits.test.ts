import { describe, expect, it } from 'vitest'
import { editsOf, withoutEdits } from '@shared/edits'
import { patchOf, sectionAt, headingAt, insertUnder, flipPatch } from '@shared/notes'
import { groupWrote, wroteChange } from '@shared/wrote'
import type { Wrote } from '@shared/types'

const md = (...p: string[]) => p.join('\n\n') + '\n'
const base = md('# 题目', '摘要里有 transducton 一词。', '## 1 引言', 'have been firmly establish as state of the art', 'Attention mechanism have become common here', '## 2 方法', 'We employ three types of regularisaton during training', '旧的一段，后面要整段删掉的内容。')
const after = md('# 题目', '摘要里有 transduction 一词。', '## 1 引言', 'have been firmly established as state of the art', 'Attention mechanisms have become common here', '## 2 方法', 'We employ three types of regularization during training', '## 3 结论', '全新的结论。')

describe('稿子的改动一处处看', () => {
  it('按标题归拢，大标题不算一节', () => {
    const { edits } = editsOf(base, after)
    expect(edits.map((e) => e.at)).toEqual(['', '1 引言', '1 引言', '2 方法', '3 结论', '3 结论'])
  })
  it('去掉几处，其余的照样改；全去掉就是原稿，一处不去就是原样的改后稿', () => {
    expect(withoutEdits(base, after, [])).toBe(after)
    const n = editsOf(base, after).edits.length
    expect(withoutEdits(base, after, Array.from({ length: n }, (_, i) => i))).toBe(base)
    expect(withoutEdits(base, after, [1])).toBe(after.replace('firmly established', 'firmly establish'))
    // 随便去掉哪几处，剩下的正好是没去掉的那些
    for (let mask = 0; mask < 1 << n; mask++) {
      const off = Array.from({ length: n }, (_, i) => i).filter((i) => mask & (1 << i))
      const left = editsOf(base, withoutEdits(base, after, off)).edits
      expect(left.flatMap((e) => e.after ?? []).sort()).toEqual(editsOf(base, after).edits.filter((_, i) => !off.includes(i)).flatMap((e) => e.after ?? []).sort())
    }
  })
  it('并排、挪段落、调图片大小算排版；去掉放进并排里的图，并排一起收拾', () => {
    const a = md('# T', '第一段说的是甲。', '第二段讲的是乙丙丁。', '![](a.png)\n<!-- image: width=40% -->')
    const b = md('# T', '<!-- columns: 1 1 -->', '第一段说的是甲。', '<!-- column -->', '![](new.png)', '<!-- /columns -->', '第二段讲的是乙丙丁。', '![](a.png)\n<!-- image: width=60% -->')
    const { edits } = editsOf(a, b)
    expect(edits.map((e) => e.kind)).toEqual(['text', 'look', 'order'])
    expect(edits[2].groups).toHaveLength(1)
    expect(withoutEdits(a, b, [0])).toBe(md('# T', '第一段说的是甲。', '第二段讲的是乙丙丁。', '![](a.png)\n<!-- image: width=60% -->'))
    expect(withoutEdits(a, b, [2])).toBe(b.replace(/<!-- (?:\/?columns?).*?-->\n\n/g, ''))
    const moved = editsOf(md('甲甲甲', '乙乙乙', '丙丙丙'), md('乙乙乙', '丙丙丙', '甲甲甲')).edits
    expect(moved.map((e) => [e.kind, e.n])).toEqual([['order', 1]])
  })
  it('换成别的东西的，删和加算一处', () => {
    const a = md('前文', '| 1 | 2 |\n| --- | --- |\n| 3 | 4 |', '图 1 说明'); const b = md('前文', '![](assets/pdf-p1-1.png)', '图 1 说明')
    expect(editsOf(a, b).edits).toMatchObject([{ kind: 'text', swap: true }])
  })
})

/** 照顺序写进笔记，记下每一处 */
function write(note: string, steps: [string, (n: string) => string][]) {
  const wrote: Wrote[] = []
  for (const [text, fn] of steps) { const next = fn(note); const patch = patchOf(note, next); wrote.push({ what: 'note', text, under: headingAt(next, patch), within: sectionAt(next, patch), patch }); note = next }
  return { note, wrote }
}
describe('写进笔记的几处', () => {
  const start = '# 笔记\n\n## 背景\n\n循环网络很慢，主要靠注意力。\n\n## 结果\n\n待补。\n'
  const { note, wrote } = write(start, [
    ['### 为什么\n\n新写的一段。', (n) => insertUnder(n, '### 为什么\n\n新写的一段。', '背景').text],
    ['只靠注意力', (n) => n.replace('主要靠注意力', '只靠注意力')],
    ['## 训练\n\n句对很多。', (n) => n.replace('## 结果', '## 训练\n\n句对很多。\n\n## 结果')],
    ['', (n) => n.replace('待补。\n', '')]
  ])
  it('按大节归拢', () => {
    expect(groupWrote(wrote).map((g) => [g.title, g.list])).toEqual([['背景', [0, 1]], ['训练', [2]], ['结果', [3]]])
    expect(wrote[0].under).toBe('为什么')
  })
  it('整段新写的没有「改之前」，改写的补到整段，删掉的没有「改之后」', () => {
    expect(wroteChange(wrote[0], note)).toEqual({ after: '### 为什么\n\n新写的一段。' })
    expect(wroteChange(wrote[1], note)).toEqual({ before: '循环网络很慢，主要靠注意力。', after: '循环网络很慢，只靠注意力。' })
    expect(wroteChange(wrote[1], null)).toEqual({ before: '循环网络很慢，主要靠注意力。', after: '循环网络很慢，只靠注意力。' })
    expect(wroteChange(wrote[2], note)).toEqual({ after: '## 训练\n\n句对很多。' })
    expect(wroteChange(wrote[3], note)).toEqual({ before: '待补。' })
  })
  it('随便撤哪一处都不碰别的，再恢复回来一字不差', () => {
    wrote.forEach((w, i) => { const gone = flipPatch(note, w.patch!)!; expect(gone, JSON.stringify([i, w.patch, note])).not.toBeNull(); expect(flipPatch(gone, w.patch!, true), JSON.stringify([i, w.patch, gone])).toBe(note) })
  })
  it('全在一个大节里，就按小标题分', () => {
    const r = write('# 笔记\n\n## 总\n\n### 甲\n\na\n\n### 乙\n\nb\n', [['a1', (n) => n.replace('\na\n', '\na1 又\n')], ['b1', (n) => n.replace('\nb\n', '\nb1 又\n')]])
    expect(groupWrote(r.wrote).map((g) => g.title)).toEqual(['甲', '乙'])
  })
})
