import { describe, expect, it } from 'vitest'
import { hasImageNear, looksLikeChart } from '../src/shared/charts'
import { PageFinder, figureAbove, needsRestore, regionOf, residueLines, restoreFigures, type FigureShot } from '../src/main/figures'
import { describe as explain, locate, stillThere } from '../src/main/unresolved'
import { verify } from '../src/main/verify'
import type { PdfTextPage } from '../src/shared/pdf-location'

const CHART = ['| Headcount | | | | Date | | |', '|---|---|---|---|---|---|---|', '| 0.8 | | | | | | |', '| 0.9 | | | | | | |', '| 1.0 | | | | | | |', '| | 2021 2022 | 2023 2024 | | | | |'].join('\n')
const REGRESSION = ['| | (1) | (2) |', '|---|---|---|', '| Exposure | 0.12*** | 0.10** |', '| | (0.03) | (0.04) |', '| Observations | 1200 | 1200 |'].join('\n')

const run = (text: string, x: number, y: number, w = text.length * 0.008, h = 0.014) => ({ text, x, y, w, h })
/** 一页：正文、一张图（刻度与轴标签）、图下题注 */
const page = (label: string, body: string): PdfTextPage => ({
  width: 600, height: 800,
  runs: [
    run(body, 0.12, 0.1, 0.76), run('Headcount', 0.15, 0.3, 0.06, 0.01), run('0.8', 0.22, 0.46, 0.02, 0.01), run('0.9', 0.22, 0.38, 0.02, 0.01), run('1.0', 0.22, 0.3, 0.02, 0.01),
    run('2021', 0.3, 0.5, 0.03, 0.01), run('2022', 0.4, 0.5, 0.03, 0.01), run('2023', 0.5, 0.5, 0.03, 0.01), run('2024', 0.6, 0.5, 0.03, 0.01), run('Date', 0.45, 0.52, 0.03, 0.01),
    run(`${label}: Employment changes by age and exposure quintile for all workers.`, 0.12, 0.58, 0.76), run('7', 0.5, 0.95, 0.01)
  ]
})
const finderOf = (...pages: PdfTextPage[]) => new PageFinder({ pages: pages.length, layout: async (n) => pages[n - 1] })
const BODY = ['The first page explains how the sample was drawn from payroll records across many firms.', 'The second page turns to robustness checks that drop computer occupations from the sample.', 'The third page repeats the exercise for firms outside of the technology sector entirely.']
const PAGES = [page('Figure C.3', BODY[0]), page('Figure C.4', BODY[1]), page('Figure C.5', BODY[2])]
const cap = (n: string) => `Figure C.${n}: Employment changes by age and exposure quintile for all workers.`

describe('认出被抽成表格的图', () => {
  it('格子里夹着一串等距刻度、图注旁的森林图：是图；紧挨 Table 题注的置信区间表：不是', () => {
    const ticks = '| Effect on wages −0.2 −0.1 0.0 0.1 0.2 | |\n|---|---|\n| | Months to treatment |'
    const forest = '| Study | Estimate [95% CI] |\n|---|---|\n| Chile | 0.60 [0.55, 0.66] |\n| Peru | 0.58 [0.52, 0.63] |'
    expect(looksLikeChart(['(d) Wages', ticks, 'Text.'], 1)).toBe(true)
    expect(looksLikeChart(['Figure 3: Estimates by country', forest], 1)).toBe(true)
    expect(looksLikeChart(['Table 3: Estimates by country', forest, 'Figure 4: Trends'], 1)).toBe(false)
  })
  it('时间轴的轴名落在表身里：是图；第一列叫 Year 的正常表：不是', () => {
    const axis = '| | (a) Employment | (b) Share |\n|---|---|---|\n| Estimate | | 0.0025 |\n| | 2021 2022 Date | 2021 2022 Date |\n| −0.06 | | |'
    const real = '| Year | Firms | Workers |\n|---|---|---|\n| 2021 | 120 | 3400 |\n| 2022 | 131 | 3520 |'
    expect(looksLikeChart(['Figure 7: Trends', axis, 'Notes: x.'], 1)).toBe(true)
    expect(looksLikeChart(['Text.', real, 'Figure 7: Trends'], 1)).toBe(false)
    expect(looksLikeChart(['Figure 7: Trends', REGRESSION.replace('| Observations', '| R2 | 0.1 | 0.2 |\n| Observations'), 'Notes: x.'], 1)).toBe(false)
  })
  it('一连几张图：隔着各自图注的图片不算同一张，紧挨着的才算', () => {
    const list = ['Figure 1: Alpha', '![](assets/a.png)', 'Notes: first.', 'Figure 2: Beta', CHART, 'Notes: second.']
    expect(hasImageNear(list, 4)).toBe(false)
    expect(hasImageNear(['Figure 1: Alpha', '![](assets/a.png)', CHART, 'Notes: first.'], 2)).toBe(true)
    expect(needsRestore(list.join('\n\n'))).toBe(true)
  })
  it('「Figure 5 shows…」是正文，不会和真图注混淆', async () => {
    const pages = [page('Figure 1', BODY[0]), { ...PAGES[1], runs: [...PAGES[1].runs, run('Figure 1 shows how employment changes by age and exposure quintile for all workers.', 0.12, 0.7, 0.76)] }]
    expect((await finderOf(...pages).caption('Figure 1: Employment changes by age and exposure quintile for all workers.'))?.page).toBe(1)
    expect(await finderOf(...pages).caption('Figure 1 shows how employment changes.')).toBeUndefined()
  })
  it('坐标轴和年份散在空格子里：是图；回归表、挨着表题的：不是', () => {
    expect(looksLikeChart([CHART, 'Figure 1: Trends'], 0)).toBe(true)
    expect(looksLikeChart([REGRESSION, 'Figure 1: Trends'], 0)).toBe(false)
    expect(looksLikeChart(['Table 2: Trends', CHART, 'Figure 1: Trends'], 1)).toBe(false)
  })

  it('旁边已有图片的不用截，只标成可删的残留', () => {
    const raw = ['![](assets/a.png)', CHART, cap('3')].join('\n\n')
    expect(needsRestore(raw)).toBe(false)
    expect(residueLines(raw).has('| 0.9 | | | | | | |')).toBe(true)
    expect(needsRestore([CHART, cap('3')].join('\n\n'))).toBe(true)
    expect(residueLines([CHART, cap('3')].join('\n\n')).size).toBe(0)
  })
})

describe('在原页上找图', () => {
  it('框住刻度和轴标签，不压到正文和题注', () => {
    const r = regionOf([CHART], PAGES[0])!
    expect(r.y).toBeGreaterThan(0.114)
    expect(r.y).toBeLessThan(0.3)
    expect(r.y + r.h).toBeGreaterThan(0.53)
    expect(r.y + r.h).toBeLessThan(0.58)
    expect(r.x).toBeLessThan(0.15)
  })

  it('几页的图标签一模一样时按图号认页，各归各的', async () => {
    const shots: FigureShot[] = []
    const raw = [CHART, cap('4'), CHART.replace('1.0', '1.0 '), cap('5')].join('\n\n')
    const r = await restoreFigures(raw, finderOf(...PAGES), async (s) => (shots.push(s), `assets/chart-p${s.page}-1.png`))
    expect(shots.map((s) => s.page)).toEqual([2, 3])
    expect(r).toMatchObject({ restored: 2, missed: 0 })
    expect(r.markdown).toBe(['![](assets/chart-p2-1.png)', cap('4'), '![](assets/chart-p3-1.png)', cap('5')].join('\n\n') + '\n')
  })

  it('没有图号、几页又一样像：不猜，保持原样', async () => {
    const raw = ['Some words.', CHART, '![](assets/far.png)'].join('\n\n').replace('![](assets/far.png)', 'Figure: Trends 2020')
    const r = await restoreFigures(raw, finderOf(...PAGES), async () => 'x.png')
    expect(r.markdown).toBe(raw)
    expect(r.restored).toBe(0)
  })

  it('没截成（整块空白）也保持原样', async () => {
    const raw = [CHART, cap('4')].join('\n\n')
    expect(await restoreFigures(raw, finderOf(...PAGES), async () => null)).toMatchObject({ markdown: raw, restored: 0, missed: 1 })
  })
})

describe('校验：图表残留与原页', () => {
  const prose = 'Employment rose steadily for every group in the sample over the whole period that we study here.'
  const source = [prose, '![](assets/a.png)', CHART].join('\n\n')
  it('残留删掉、留着都算通过；没标成残留的表格不能删', () => {
    const optional = new Set(CHART.split('\n'))
    const without = [prose, '![](assets/a.png)'].join('\n\n')
    expect(verify(source, without).ok).toBe(false)
    expect(verify(source, without, { optional }).ok).toBe(true)
    expect(verify(source, source, { optional }).ok).toBe(true)
  })
  it('截回来的图不能丢', () => {
    expect(verify('![](assets/chart-p2-1.png)\n\n' + prose, prose).issues.map((i) => i.kind)).toContain('image')
  })
  it('照原页补回来的词不算编造，原页也没有的才算', () => {
    const extra = 'alpha bravo charlie delta echo foxtrot golf hotel india juliet kilo lima'
    const kinds = (known?: string) => verify(prose, `${prose} ${extra}`, { known }).issues.map((i) => i.kind)
    expect(kinds()).toContain('added')
    expect(kinds(extra)).not.toContain('added')
  })
})

describe('待确认的地方', () => {
  const [a, b] = ['The first paragraph stays complete in the output with all of its words intact.', 'The second paragraph reports 4512 workers in 318 firms across 27 states in 2024.']
  it('指到缺数字的那一段，摘抄能在稿子里原样找到', () => {
    const final = [a, b.replace('4512', '').replace('318', '').replace('27', '')].join('\n\n')
    const q = explain([a, b].join('\n\n'), final, verify([a, b].join('\n\n'), final))!
    expect(q).toMatchObject({ from: 'clean', question: '有几个数字和提取稿对不上' })
    expect(final).toContain(q.where)
    expect(q.where).toContain('second paragraph')
  })
  it('只是缺几个词的不打扰用户', () => {
    expect(explain(a, a, { ok: false, issues: [{ kind: 'coverage', detail: '' }], lost: [] })).toBeNull()
  })
  it('找到原 PDF 的页码与位置；稿子里没有了的剔除', async () => {
    const md = [cap('3'), BODY[1]].join('\n\n')
    const q = { where: 'second page turns to robustness', question: '?', from: 'clean' as const }
    const [hit] = await locate(md, [q], finderOf(...PAGES))
    expect(hit.page).toBe(2)
    expect(hit.rect!.y).toBeCloseTo(0.1)
    expect(stillThere('别的内容', [q])).toEqual([])
  })
})

describe('按题注估计图的范围', () => {
  it('从上一段正文下沿到题注上沿，图里的刻度都在内', () => {
    const r = figureAbove(PAGES[0], 0.58)!
    expect(r.y).toBeGreaterThan(0.11)
    expect(r.y).toBeLessThan(0.3)
    expect(r.y + r.h).toBeGreaterThan(0.53)
    expect(r.y + r.h).toBeLessThan(0.58)
  })
  it('那个高度没有题注：不猜', () => expect(figureAbove(PAGES[0], 0.2)).toBeNull())
})
