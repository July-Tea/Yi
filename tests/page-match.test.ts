import { mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'

vi.mock('../src/main/log', () => ({ logger: () => ({ info() {}, warn() {}, error() {}, debug() {} }) }))
import { comparePageTool } from '../src/main/agent/look'
import { shedImages } from '../src/main/agent/model'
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

it('compare_page：原页在前、成品在后，附源码和没看过的页；改完再看是改后的', async () => {
  const file = join(await mkdtemp(join(tmpdir(), 'yi-page-')), 'full.md')
  await writeFile(file, md)
  const drawn: string[] = []
  const make = () => comparePageTool(file, { texts: ['Dry Winters\n' + A, B, C + '\n' + D], image: async (n) => `data:image/jpeg;base64,PAGE${n}`, render: async (m) => (drawn.push(m), ['data:image/jpeg;base64,DRAWN']) })
  const open = async (n: number) => (await make().execute('1', { n } as never)).content.map((c) => (c.type === 'text' ? c.text : c.data))
  const first = await open(1)
  expect(first.slice(0, 2)).toEqual(['PAGE1', 'DRAWN'])
  expect(first[2]).toContain(A)
  expect(first[2]).not.toContain(C)
  expect(first[2]).toContain('还没看过的页：2–3')
  await writeFile(file, (await readFile(file, 'utf8')).replace('unusually dry', 'very dry'))
  expect((await open(1))[2]).toContain('very dry winters')
  expect(drawn.at(-1)).toContain('very dry winters')
  await open(2)
  expect((await open(3)).at(-1)).toContain('3 页都看过了')
  await expect(open(4)).rejects.toThrow('1–3')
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
