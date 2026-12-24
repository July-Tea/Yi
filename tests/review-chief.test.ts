import type { AgentActivity, ReviewFlow } from '../src/shared/types'
import { describe, expect, it, vi } from 'vitest'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

vi.mock('../src/main/log', () => ({ logger: () => ({ info() {}, warn() {}, error() {}, debug() {} }) }))

import { findMissing } from '../src/main/coverage'
import { PageFinder } from '../src/main/figures'
import { compareTable, describeDiffs, findTable, locateTable, parseSheet, type TableEvidence } from '../src/main/table-diff'
import { normCell } from '../src/shared/questions'
import { gate, localGate } from '../src/main/agent/check'
import { dispatchTool, mergeOrders, swapRange, trimEnds, widen, type Fix } from '../src/main/agent/dispatch'
import { screenEnd } from '../src/main/agent/look'
import { reviewWithAgents } from '../src/main/agent/review'
import type { RunInput } from '../src/main/agent/run'

const T = '| Variable | Before | After |\n|---|---|---|\n| Income | 0.0382*** | 11.62 |\n| Schooling | 12.73 | 13.84 |\n| Observations | 1450 | 1450 |'
const PAGE = 'Variable Before After\nIncome 0.00382*** 11.62\nSchooling 12.73 13.84\nObservations 1450 1450'
const evidence = (reply: string, text = PAGE): TableEvidence => ({ grid: T.split('\n').filter((_, i) => i !== 1).map((l) => l.slice(2, -2).split(' | ')), spots: [{ page: 3, rect: { x: 0, y: 0, w: 1, h: 1 } }], blind: parseSheet(reply), text })
const says = (block: string, e: TableEvidence) => describeDiffs(compareTable(block, e))

describe('盲抄逐格比对', () => {
  it('写法不同内容相同的不报，星号、负号、小数点不同的要报', () => {
    expect(normCell('$-0.12^{***}$')).toBe(normCell('**−.12**∗∗∗'))
    expect(normCell('0.12**')).not.toBe(normCell('0.12***'))
    expect(normCell('-0.5')).not.toBe(normCell('0.5'))
    expect(says(T, evidence('```markdown\n' + T.replace('Income', '**Income**') + '\n```'))).toEqual([])
  })
  it('文字层支持抄录的标明；文字层支持稿子的是抄错了，不报', () => {
    expect(says(T, evidence(T.replace('0.0382', '0.00382')))).toEqual(['B2：稿子「0.0382***」，抄录「0.00382***」（PDF 文字层支持抄录）'])
    expect(says(T, evidence(T.replace('12.73', '12.78')))).toEqual([])
    expect(says(T, evidence(T.replace('12.73', '12.?')))).toEqual([])
  })
  it('整行缺失、列数不同、表头和合并不同都说得出来', () => {
    expect(says(T.replace('\n| Schooling | 12.73 | 13.84 |', ''), evidence(T))[0]).toContain('抄录里有这一行，稿子里没有：Schooling')
    expect(says(T, evidence(T.replace(/ \|$/gm, ' | x |').replace('|---|---|---|', '|---|---|---|---|')))[0]).toContain('稿子有 3 列，抄录有 4 列')
    expect(says(T, evidence(T + '\n<!-- table: header=2 -->')).join()).toContain('稿子的表头是 1 行，抄录是 2 行')
  })
  it('分两页抄的接成一张，重复的表头去掉', () => {
    const rows = T.split('\n')
    const sheet = parseSheet([...rows.slice(0, 3)].join('\n') + '\n\n' + [...rows.slice(0, 2), ...rows.slice(3)].join('\n'))
    expect(sheet?.grid.map((r) => r[0])).toEqual(['Variable', 'Income', 'Schooling', 'Observations'])
    expect(parseSheet('看不清')).toBeNull()
  })
  it('稿子改过也认得出是哪张表', () => {
    const e = evidence(T.replace('0.0382', '0.00382'))
    expect(findTable(['text', '| A | B |\n|---|---|\n| 1 | 2 |', T.replace('11.62', '11.63')], e)).toBe(2)
    expect(findTable(['text'], e)).toBe(-1)
  })
  it('跨页的表每页截一块', async () => {
    const rows = Array.from({ length: 10 }, (_, i) => [`Variable${i} label`, `${i}1.25`, `${i}7.38`])
    const md = [['Name', 'First', 'Second'], ['---', '---', '---'], ...rows].map((r) => `| ${r.join(' | ')} |`).join('\n')
    const put = (list: string[][]) => ({ width: 600, height: 800, runs: list.flatMap((r, y) => r.map((text, x) => ({ text, x: 0.1 + x * 0.3, y: 0.2 + y * 0.03, w: 0.2, h: 0.02 }))) })
    const pages = [put([['Something', 'else', 'entirely', 'here']]), put(rows.slice(0, 7)), put(rows.slice(7))]
    const spots = await locateTable(md, new PageFinder({ pages: 3, layout: async (n) => pages[n - 1] }))
    expect(spots.map((s) => s.page)).toEqual([2, 3])
    expect(spots[0].rect.w).toBeGreaterThan(0.9)
  })
})

describe('反向查漏', () => {
  const p = (k: string) => `The ${k} analysis considers how regional firms adjusted their hiring plans after the policy reform was announced.`
  it('原页有、稿子没有的整句列出来，带页码和位置', () => {
    const found = findMissing(['# Title', p('first'), p('third')].join('\n\n'), [p('first') + '\nWorkers in smaller towns reported much slower wage growth than expected during this period.', p('third')])
    expect(found).toMatchObject([{ page: 1, after: 1, text: expect.stringContaining('smaller towns reported') }])
  })
  it('页眉页脚、断词换行、表格里换了顺序的字、目录都不报', () => {
    const head = 'Journal of Regional Labour Economics and Policy Studies'
    const pages = ['one', 'two', 'three', 'four'].map((k, i) => `${head} ${i + 1}\n${p(k).replace('considers', 'con-\nsiders')}`)
    expect(findMissing(['one', 'two', 'three', 'four'].map(p).join('\n\n'), pages)).toEqual([])
    expect(findMissing('| Average weekly working hours | Total household income level |\n|---|---|\n| 1 | 2 |', ['Average weekly Total household\nworking hours income level'])).toEqual([])
    expect(findMissing('x', ['Introduction and overview ........ 1\nData and research methods ........ 5\nMain empirical results ........ 9'])).toEqual([])
  })
})

describe('护栏认得原页', () => {
  const doc = Array.from({ length: 12 }, (_, i) => `Sentence ${i} describes the sample and the measures that were used in this part of the study.`).join('\n\n')
  it('照原页改对的数字不算编造；原页上没有的仍然算', () => {
    const [a, b] = [doc + '\n\nThe effect was 0.0382.', doc + '\n\nThe effect was 0.00382.']
    expect(gate(a, b, a).join()).toContain('00382')
    expect(gate(a, b, a, 'The effect was 0.00382.')).toEqual([])
  })
  it('小块更严：少几个词就拦；挪到别处的、原页没有的不算少', () => {
    const after = T.replace('| Schooling | 12.73 | 13.84 |\n', '')
    expect(localGate(T, after, { witness: PAGE }).join()).toContain('少了原页上有的内容')
    expect(localGate(T, after, { witness: PAGE, elsewhere: 'Schooling 12.73 13.84' })).toEqual([])
    expect(localGate(T, T.replace('0.0382', '0.00382'), { witness: PAGE })).toEqual([])
    expect(localGate(T, T.replace('11.62', '99.17'), { witness: PAGE }).join()).toContain('99')
  })
})

describe('总控派工', () => {
  const blocks = ['# Title', 'Alpha paragraph text.', '> Table 1. Outcomes', T, '> Note: standard errors.', 'Beta paragraph text.', 'Gamma paragraph text.']
  it('范围扩到整张表；重叠的合成一件，不重叠的分开', () => {
    expect(widen(blocks, [3, 3])).toEqual([2, 4])
    expect(mergeOrders([{ range: [5, 6], problems: ['c'] }, { range: [2, 4], problems: ['a'] }, { range: [4, 5], problems: ['b'] }])).toEqual([{ range: [2, 6], problems: ['a', 'b', 'c'] }])
    expect(mergeOrders([{ range: [1, 1], problems: ['a'] }, { range: [2, 4], problems: ['b'] }])).toHaveLength(2)
    // 「从第 2 节到第 3 节」「从第 3 节到第 4 节」只碰到标题：各做各的，不会一路接成整篇
    const chain = trimEnds(['# 2', 'x', '# 3', 'y', '# 4'], [{ range: [0, 2], problems: ['a'] }, { range: [2, 4], problems: ['b'] }])
    expect(mergeOrders(chain).map((o) => o.range)).toEqual([[0, 1], [2, 4]])
    // 真重叠、合起来又太大的：先不派，不硬合
    const later: number[] = []
    expect(mergeOrders([{ range: [0, 3], problems: ['a'] }, { range: [2, 6], problems: ['b'] }, { range: [8, 9], problems: ['c'] }], ([f, t]) => t - f < 5, (o) => later.push(o.range[0])).map((o) => o.range)).toEqual([[0, 3], [8, 9]])
    expect(later).toEqual([2])
  })
  it('换不准位置就不换', () => {
    expect(swapRange('A\n\nB\n\nC\n', 'B\n', 'B2\n\nB3')).toBe('A\n\nB2\n\nB3\n\nC\n')
    expect(swapRange('B\n\nB\n', 'B', 'X')).toBeNull()
    expect(swapRange('A\n', 'B', 'X')).toBeNull()
  })
  const desk = (run: (piece: string, order: string) => string) => {
    const file = join(mkdtempSync(join(tmpdir(), 'yi-dispatch-')), 'full.md')
    writeFileSync(file, blocks.join('\n\n') + '\n')
    const history: Fix[] = []
    const calls: { piece: string; order: string }[] = []
    const tool = dispatchTool({ file, history, run: async (piece, order) => (calls.push({ piece, order }), { after: run(piece, order), said: '改好了' }) })
    const send = async (tasks: unknown) => { const r = await tool.execute('1', { tasks } as never); return r.content[0].type === 'text' ? r.content[0].text : '' }
    return { file, calls, send }
  }
  it('两个问题碰到同一张表，只派一个人；各处改完放回原位', async () => {
    const d = desk((piece) => piece.replace('0.0382', '0.00382').replace('Gamma', 'GAMMA'))
    const reply = await d.send([{ start: 'Table 1. Outcomes', problem: '数字错' }, { start: 'Note: standard', problem: '注释错' }, { start: 'Gamma paragraph', problem: '大小写' }, { start: '不存在的一段', problem: 'x' }])
    expect(d.calls).toHaveLength(2)
    expect(d.calls[0].order).toMatch(/数字错[\s\S]*注释错/)
    expect(reply).toContain('2 个问题合并处理')
    expect(reply).toContain('没派出去')
    expect(readFileSync(d.file, 'utf8')).toBe(blocks.join('\n\n').replace('0.0382', '0.00382').replace('Gamma', 'GAMMA') + '\n')
  })
  it('同一处再派时带上之前的来龙去脉', async () => {
    const d = desk((piece) => piece.replace('0.0382', '0.00382'))
    await d.send([{ start: 'Table 1. Outcomes', problem: '数字错' }])
    await d.send([{ start: 'Table 1. Outcomes', problem: '表头还是不对' }])
    expect(d.calls[1].order).toMatch(/之前改过[\s\S]*数字错[\s\S]*改好了/)
  })
  it('一屏不拆开并排的一组', () => {
    const list = ['x'.repeat(3000), '<!-- columns: 1 1 -->', 'y'.repeat(300), '<!-- column -->', 'z'.repeat(400), '<!-- /columns -->', 'end']
    expect(screenEnd(list, 0)).toBe(1)
    expect(screenEnd(list, 1)).toBe(7)
  })
})

describe('整条流程', () => {
  const para = (k: number) => (k === 1 ? 'Paragraph 1 describes the setting of the regional survey in enough words to count as a real one.' : 'Paragraph 2 explains why younger households responded differently once housing subsidies had expired.')
  const doc = ['# Title', '> Authors', para(1), '> Table 1. Outcomes', T, para(2)].join('\n\n') + '\n'
  it('分段 → 单表 → 总控；总控派出去的改动合进终稿，没跑成的保持原样', async () => {
    const names: string[] = []
    const prompts: Record<string, string> = {}
    const all = PAGE + '\n' + para(1) + '\n' + para(2)
    const r = await reviewWithAgents(doc, {
      conf: { model: 'm', baseUrl: 'http://x', apiKey: 'k' }, raw: doc, witness: all, signal: new AbortController().signal,
      workdir: join(mkdtempSync(join(tmpdir(), 'yi-chief-')), '.agent'),
      pdf: { pages: 3, text: async () => all, image: async () => 'data:image/jpeg;base64,AAAA', photo: async () => 'data:image/jpeg;base64,AAAA' },
      render: async () => ['data:image/jpeg;base64,BBBB'],
      tables: async () => [evidence(T.replace('0.0382', '0.00382'))],
      run: async (input: RunInput) => {
        names.push(input.editable)
        prompts[input.editable] = input.prompt
        const file = join(input.cwd, input.editable)
        const tools = [...input.tools, ...(input.toolsFor?.(file) ?? [])]
        const call = async (name: string, args = {}) => { const x = await tools.find((t) => t.name === name)!.execute('1', args as never); return x.content.map((c) => (c.type === 'text' ? c.text : c.mimeType)).join('|') }
        const swap = (a: string, b: string) => writeFileSync(file, readFileSync(file, 'utf8').replace(a, b))
        if (input.editable.startsWith('table-')) {
          expect(await call('view_original')).toContain('image/jpeg|原页第 3 页')
          expect(await call('check')).toContain('抄录「0.00382***」')
          swap('0.0382', '0.00382')
          expect(await call('check')).toContain('没看到疑点')
        }
        if (input.editable === 'full.md') {
          expect(await call('view_render')).toContain('已经到末尾')
          expect(await call('dispatch', { tasks: [{ start: 'Paragraph 1', problem: '标题' }, { start: 'Paragraph 2', problem: '断句' }] })).toMatch(/改了[\s\S]*没有改动。没做完：超时/)
        }
        if (input.editable === 'fix-01.md') swap('Paragraph 1', '**Paragraph 1**')
        if (input.editable === 'fix-02.md') return { turns: 1, toolCalls: { edit: 0 }, stopped: '超时', reply: '' }
        return { turns: 1, toolCalls: { edit: 1 }, reply: '好了' }
      }
    })
    // 派出去的两份同时开工，谁先谁后不一定
    expect([...names.slice(0, 3), ...names.slice(3).sort()]).toEqual(['part-01.md', 'table-01.md', 'full.md', 'fix-01.md', 'fix-02.md'])
    expect(prompts['table-01.md']).toContain('PDF 文字层支持抄录')
    expect(r.markdown).toBe(doc.replace('0.0382', '0.00382').replace('Paragraph 1', '**Paragraph 1**'))
    expect(r.questions).toEqual([])
    expect(r.pending).toBeNull()
  })
  it('分段拿到自己的页，终审只拿到要重看的页；抄录表格和准备终审都有进度', async () => {
    const prompts: Record<string, string> = {}
    const seen = new Set<string>()
    const tools: Record<string, string[]> = {}
    const turns: Record<string, number> = {}
    let last!: { agents: AgentActivity[]; flow: ReviewFlow }
    await reviewWithAgents(doc, {
      conf: { model: 'm', baseUrl: 'http://x', apiKey: 'k' }, raw: doc, witness: PAGE, signal: new AbortController().signal,
      workdir: join(mkdtempSync(join(tmpdir(), 'yi-chief-')), '.agent'),
      pdf: { pages: 3, text: async () => '', image: async () => 'data:image/jpeg;base64,AAAA' },
      pageTexts: ['Title\n' + para(1), PAGE, para(2), ...Array(12).fill('')],
      render: async () => ['data:image/jpeg;base64,BBBB'],
      tables: async (_md, onProgress) => { onProgress?.(0, 2); onProgress?.(1, 2); onProgress?.(2, 2); return [] },
      onProgress: (_d, _t, agents, flow) => { agents.forEach((a) => seen.add(`${a.name}：${a.doing}`)); last = { agents, flow } },
      run: async (input: RunInput) => {
        prompts[input.editable] = input.prompt
        turns[input.editable] = input.maxTurns
        const file = join(input.cwd, input.editable)
        const list = input.toolsFor?.(file) ?? []
        tools[input.editable] = list.map((t) => t.name)
        await list.find((t) => t.name === 'compare_page')!.execute('1', { n: 3 } as never)
        if (input.editable === 'part-01.md') writeFileSync(file, readFileSync(file, 'utf8').replace('younger households', 'young households'))
        return { turns: 1, toolCalls: {} }
      }
    })
    expect(prompts['part-01.md']).toContain('你负责原页第 1、2、3、')
    expect(turns['part-01.md']).toBe(45) // 15 页：轮数跟着页数走
    expect(prompts['full.md']).toContain('前面改动过：第 3 页')
    expect(tools['part-01.md']).toEqual(expect.arrayContaining(['compare_page', 'hand_over']))
    // 界面按这些画：阶段的先后、哪些页看过、终审重看哪几页
    expect(last.agents.map((a) => a.stage)).toEqual(['part', 'copy', 'final'])
    expect(last.flow).toMatchObject({ pages: 15, looked: [3], again: [{ page: 3, why: '前面改动过' }], rechecked: [3] })
    expect(last.flow.mine).toHaveLength(15)
    expect([...seen]).toEqual(expect.arrayContaining(['第 1 部分：对照第 3 页（1/15）', '重录表格：照 PDF 录 1/2', '重录表格：完成，录了 2 张', '终审：准备中：挑出要复查的页', '终审：对照第 3 页（1/1）']))
  })
})

describe('图被误认成表格', () => {
  it('程序没能换回的，分段和终审都点名让 Agent 对照原页；真表格不点', async () => {
    const heat = '| 1.1 | | | | |\n|---|---|---|---|---|\n| 1.0 | | | | |\n| 0.9 | | | | |\n| 0.8 | | | | |\n| | 2021 | 2022 | 2023 | 2024 |\n| | | Date | | |'
    const prompts = new Map<string, string>()
    await reviewWithAgents(['# Title', 'Opening words for the paper.', heat, '> Figure 1: Headcount by month.', '> Table 1: Results', T].join('\n\n') + '\n', {
      conf: { model: 'm', baseUrl: 'http://x', apiKey: 'k' }, raw: '', signal: new AbortController().signal, workdir: mkdtempSync(join(tmpdir(), 'yi-heat-')),
      pdf: { pages: 1, text: async () => '', image: async () => 'data:image/jpeg;base64,AAAA' },
      run: async (input) => { prompts.set(input.editable, input.prompt); return { turns: 1, toolCalls: {} } }
    })
    for (const name of ['part-01.md', 'full.md']) {
      expect(prompts.get(name)).toContain('误认成了表格')
      expect(prompts.get(name)).toContain('「| 1.1 |')
      expect(prompts.get(name)).not.toContain('「| Variable')
    }
  })
})
