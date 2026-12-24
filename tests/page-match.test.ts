import { mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'

vi.mock('../src/main/log', () => ({ logger: () => ({ info() {}, warn() {}, error() {}, debug() {} }) }))
import { comparePageTool } from '../src/main/agent/look'
import { leanImages, shedImages } from '../src/main/agent/model'
import { splitForLook, splitForParts } from '../src/main/agent/review'
import { createEditTool } from '@earendil-works/pi-coding-agent'
import { basename, dirname } from 'node:path'
import { matchPages, pagesOfParts, pagesWith } from '../src/main/page-match'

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
  it('每一页至少有一段管，两段相接的页两边都看；能挑出某些段落所在的页', () => {
    const texts = [A, B + '\n' + C, D, '']
    expect(pagesOfParts([`${A}\n\n${B}\n\n`, `${C}\n\n${D}\n`], texts)).toEqual([[1, 2, 4], [2, 3, 4]]) // 第 4 页是空白的：靠估，两段都带上
    expect(pagesWith([A, B, C, D].join('\n\n'), texts, (b) => b === D)).toEqual([3])
    expect(new Set(pagesOfParts([`${A}\n\n${B}\n\n`, `${C}\n\n${D}\n`], ['', '', '', '']).flat())).toEqual(new Set([1, 2, 3, 4]))
  })
  it('目录页上有每一章的标题，也只归挨着它的那一段', () => {
    const names = ['Early Evidence on Machine Adoption', 'Matching Firms with Payroll Records', 'Hiring Slows after Large Purchases', 'What Remains for Future Work']
    const words = 'amber birch cedar dune ember fjord grove heath inlet jetty knoll larch maple north ocean plume quartz ridge slate thorn umber vale willow yarrow'.split(' ')
    const body = (n: number) => Array.from({ length: 30 }, (_, i) => words[(i * (n + 3) + n) % words.length] + n).join(' ')
    const parts = names.map((name, i) => `# ${name}\n\n${body(2 * i)}\n\n${body(2 * i + 1)}\n\n`)
    const texts = ['Contents\n' + names.join('\n'), ...names.flatMap((name, i) => [`${name}\n${body(2 * i)}`, body(2 * i + 1)])]
    expect(pagesOfParts(parts, texts)).toEqual([[1, 2, 3], [4, 5], [6, 7], [8, 9]])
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
  let left = 1
  const strict = comparePageTool(file, { texts: [A, B, C], image: async () => 'data:image/jpeg;base64,P', render: async () => ['data:image/jpeg;base64,R'], room: () => left-- > 0 })
  await strict.execute('1', { n: 1 } as never)
  await expect(strict.execute('2', { n: 2 } as never)).rejects.toThrow('一步最多看 2 页')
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

it('分段的 compare_page 只管自己那几页，按自己的页报进度', async () => {
  const file = join(await mkdtemp(join(tmpdir(), 'yi-page-')), 'part-02.md')
  await writeFile(file, `${C}\n\n${D}\n`)
  const seen: string[] = []
  const tool = comparePageTool(file, { texts: [A, B, C, D], pages: [3, 4], image: async () => 'data:image/jpeg;base64,P', render: async () => ['data:image/jpeg;base64,R'], onLook: (...x) => seen.push(x.join('/')) })
  const said = (await tool.execute('1', { n: 4 } as never)).content.at(-1) as { text: string }
  expect(said.text).toContain(D)
  expect(said.text).not.toContain(C)
  expect(said.text).toContain('还没看过的页：3')
  expect(seen).toEqual(['4/1/2'])
  await expect(tool.execute('1', { n: 1 } as never)).rejects.toThrow('第 3–4 页')
})

it('复核时只带最近几次看的图：早的连源码一起略去，刚拿到的和文字结果不动', () => {
  const look = (k: number) => [{ role: 'assistant', content: [] }, { role: 'toolResult', content: [{ type: 'image', data: 'x', mimeType: 'image/jpeg' }, { type: 'text', text: `原页第 ${k} 页\n\n说明\n\n${'源码'.repeat(300)}` }] }]
  const of = (n: number) => ({ messages: [{ role: 'user', content: 'go' }, { role: 'assistant', content: [] }, { role: 'toolResult', content: [{ type: 'text', text: 'whole file' }] }, ...Array.from({ length: n }, (_, k) => look(k)).flat()] }) as never
  const kept = (n: number) => (leanImages(of(n)) as unknown as { messages: { role: string; content: { type: string }[] }[] }).messages.filter((m) => m.role === 'toolResult').slice(1).map((m) => m.content[0].type === 'image')
  expect(leanImages(of(6))).toEqual(of(6))
  expect(kept(7)).toEqual([false, false, false, true, true, true, true])
  expect(kept(9).filter((x) => !x)).toHaveLength(3) // 成批略，中间几步的历史一字不变，缓存才用得上
  expect(kept(10).filter((x) => !x)).toHaveLength(6)
  const lean = JSON.stringify(leanImages(of(30)))
  expect(lean).toContain('whole file')
  expect(lean).toContain('原页第 0 页') // 看过哪页还记得
  expect(lean.split('源码源码').length).toBeLessThan(5 * 300)
})

it('compare_page 能先改再看；改不进去时说清楚，稿子不动', async () => {
  const file = join(await mkdtemp(join(tmpdir(), 'yi-page-')), 'part-01.md')
  await writeFile(file, `${A}\n\n${B}\n`)
  const tool = comparePageTool(file, { texts: [A, B], image: async () => 'data:image/jpeg;base64,P', render: async () => ['data:image/jpeg;base64,R'], edit: (edits) => createEditTool(dirname(file)).execute('e', { path: basename(file), edits } as never) })
  const said = async (args: object) => ((await tool.execute('1', args as never)).content.at(-1) as { text: string }).text
  const word = A.split(' ')[3]
  const ok = await said({ n: 1, edits: [{ oldText: A.slice(0, 40), newText: 'CHANGED ' + A.slice(0, 40) }] })
  expect(ok).toContain('改动已写进稿子'); expect(ok).toContain('CHANGED')
  const now = await readFile(file, 'utf8')
  expect(now).toContain('CHANGED')
  expect(await said({ n: 2, edits: JSON.stringify([{ oldText: 'not there at all', newText: word }]) })).toContain('改动没写进去')
  expect(await readFile(file, 'utf8')).toBe(now)
})

it('复查分块：拼起来逐字相同，要看的页都有人看，并排的标记不切开', () => {
  const body = (p: number, k: number) => `Topic ${p}-${k} ` + Array.from({ length: 40 }, (_, i) => `w${p}k${k}i${i}`).join(' ')
  const pages = Array.from({ length: 60 }, (_, p) => [1, 2, 3, 4].map((k) => body(p, k)))
  const md = pages.map((p, i) => (i % 5 ? p.join('\n\n') : ['<!-- columns: 1 1 -->', ...p.slice(0, 2), '<!-- column -->', ...p.slice(2), '<!-- /columns -->'].join('\n\n'))).join('\n\n') + '\n'
  const wanted = pages.map((_, i) => i + 1).filter((n) => n % 3)
  const out = splitForLook(md, pages.map((p) => p.join('\n')), wanted)
  expect(out.map((b) => b.text).join('')).toBe(md)
  expect([...new Set(out.flatMap((b) => b.look))].sort((a, b) => a - b)).toEqual(wanted)
  expect(out.length).toBeGreaterThan(2)
  // 分段：字少页多的切细，拼起来仍逐字相同
  const thin = Array.from({ length: 40 }, (_, p) => `Figure ${p} shows cohort${p} trend${p} for group${p} area${p} zone${p}.\n\n![](assets/f${p}.png)`)
  const parts = splitForParts(thin.join('\n\n') + '\n', thin)
  expect(parts.join('')).toBe(thin.join('\n\n') + '\n')
  expect(parts.length).toBeGreaterThan(2)
  for (const b of out) {
    expect(b.text.match(/<!-- columns:/g)?.length ?? 0).toBe(b.text.match(/<!-- \/columns -->/g)?.length ?? 0)
    expect(b.look.length).toBeLessThanOrEqual(18)
  }
})
