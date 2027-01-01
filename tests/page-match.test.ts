import { mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'

vi.mock('../src/main/log', () => ({ logger: () => ({ info() {}, warn() {}, error() {}, debug() {} }) }))
import { leanImages, shedImages } from '../src/main/agent/model'
import { basename, dirname } from 'node:path'
import { matchPages } from '../src/main/page-match'

const A = 'Regional surveys describe how farmers adapted their planting calendar after several unusually dry winters.'
const B = 'Household interviews suggest that credit access mattered far more than advice from extension officers did.'
const C = 'Robustness checks replace the rainfall index with satellite readings and reach nearly identical estimates.'
const D = 'Limitations include recall bias together with attrition among younger respondents who moved to cities.'
const md = ['# Dry Winters', A, '![](assets/a.png)', B, '$$x = y$$', C, D].join('\n\n') + '\n'
const cut = B.indexOf('mattered')

describe('原页对应稿子的哪几段', () => {
  it('跨页的段落两页都有；图片、公式跟着前后走；页眉不干扰', () => {
    const head = 'Journal of Rural Studies volume twelve\n'
    const r = matchPages(md, [head + 'Dry Winters\n' + A + '\n' + B.slice(0, cut), head + B.slice(cut), head + C + '\n' + D])
    expect(r.map((p) => p.rows)).toEqual([[0, 1, 2, 3], [3, 4], [4, 5, 6]])
    expect(r.every((p) => !p.guessed)).toBe(true)
  })
  it('扫描件按篇幅估，每一段都有页、每一页都标明是估的', () => {
    const r = matchPages(md, ['', '', ''])
    expect(new Set(r.flatMap((p) => p.rows)).size).toBe(7)
    expect(r.every((p) => p.guessed && p.rows.length)).toBe(true)
    expect(r[0].rows[0]).toBe(0)
    expect(r[2].rows.at(-1)).toBe(6)
  })
  it('估的那一页前后放宽，能对上的页不放宽', () => {
    const list = Array.from({ length: 12 }, (_, k) => `Section ${k} covers topic${k} using method${k} within region${k} during period${k} under regime${k}.`)
    const r = matchPages(list.join('\n\n'), [list.slice(0, 4).join('\n'), '', list.slice(8).join('\n')])
    expect(r.map((p) => p.guessed)).toEqual([false, true, false])
    expect(r[1].rows[0]).toBeLessThan(4)
    expect(r[1].rows.at(-1)).toBeGreaterThan(7)
    expect(r[1].rows).toEqual(expect.arrayContaining([4, 5, 6, 7]))
    const far = matchPages(list.join('\n\n'), [list.slice(0, 11).join('\n'), 'Unrelated scribbles nobody could match anywhere', list[11]])
    expect(far[1].guessed).toBe(true)
    expect(far[1].rows).toEqual([8, 9, 10, 11])
  })
  it('并排的一组不拆开', () => {
    const doc = [A, '<!-- columns: 1 1 -->', '![](assets/a.png)', '<!-- column -->', '![](assets/b.png)', '<!-- /columns -->', B].join('\n\n')
    expect(matchPages(doc, [A, B]).map((p) => p.rows)).toEqual([[0, 1, 2, 3, 4, 5], [1, 2, 3, 4, 5, 6]])
  })
})

it('历史图片太多时成批略去最早的，最近的留着；没超就原样', () => {
  const shot = (k: number) => ({ role: 'toolResult', content: [{ type: 'image', data: String(k).repeat(1_000_000), mimeType: 'image/jpeg' }, { type: 'text', text: 'p' + k }] })
  const of = (count: number) => ({ messages: Array.from({ length: count }, (_, k) => shot(k % 10)) }) as never
  const kept = (count: number) => (shedImages(of(count)) as unknown as { messages: { content: { type: string }[] }[] }).messages.map((m) => m.content[0].type === 'image')
  const small = of(12)
  expect(shedImages(small)).toBe(small)
  expect(kept(13)).toEqual([...Array(6).fill(false), ...Array(7).fill(true)])
  expect(kept(18).filter((x) => !x)).toHaveLength(6)
  expect(kept(19).filter((x) => !x)).toHaveLength(12)
})

it('复核时只带最近几次看的图：早的连源码一起略去，刚拿到的和文字结果不动', () => {
  const look = (k: number) => [{ role: 'assistant', content: [] }, { role: 'toolResult', content: [{ type: 'image', data: 'x', mimeType: 'image/jpeg' }, { type: 'text', text: `原页第 ${k} 页\n\n说明\n\n${'源码'.repeat(300)}` }] }]
  const of = (n: number) => ({ messages: [{ role: 'user', content: 'go' }, { role: 'assistant', content: [] }, { role: 'toolResult', content: [{ type: 'text', text: 'whole file' }] }, ...Array.from({ length: n }, (_, k) => look(k)).flat()] }) as never
  const kept = (n: number) => (leanImages(of(n)) as unknown as { messages: { role: string; content: { type: string }[] }[] }).messages.filter((m) => m.role === 'toolResult').slice(1).map((m) => m.content[0].type === 'image')
  expect(leanImages(of(24))).toEqual(of(24))
  expect(kept(25)).toEqual([...Array(18).fill(false), ...Array(7).fill(true)])
  expect(kept(42).filter((x) => !x)).toHaveLength(18) // 成批略，中间几步的历史一字不变，缓存才用得上
  expect(kept(43).filter((x) => !x)).toHaveLength(36)
  const lean = JSON.stringify(leanImages(of(30)))
  expect(lean).toContain('whole file')
  expect(lean).toContain('原页第 0 页') // 看过哪页还记得
  expect(lean.split('源码源码').length).toBeLessThan(13 * 300)
  // 倒出来的全文：和略去的图同时期的截短，之后的不动
  const dump = (at: number) => JSON.stringify(leanImages({ messages: (of(30) as { messages: object[] }).messages.toSpliced(at, 0, { role: 'toolResult', content: [{ type: 'text', text: '全'.repeat(5000) }] }) } as never)).split('全').length
  expect(dump(2)).toBeLessThan(700)
  expect(dump(55)).toBe(5001)
})
