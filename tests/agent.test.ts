import { describe, expect, it } from 'vitest'
import { mkdtempSync, readFileSync, writeFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { vi } from 'vitest'

vi.mock('../src/main/log', () => ({ logger: () => ({ info() {}, warn() {}, error() {}, debug() {} }) }))

import { checkReply, formatProblems, gate, splitParts } from '../src/main/agent/check'
import { describeStep, resumeSegments, reviewWithAgents } from '../src/main/agent/review'
import type { Runner, RunInput } from '../src/main/agent/run'

const TOPICS = ['creativity ratings', 'network centrality', 'leader support', 'rejection history', 'voice behaviour', 'team climate', 'idea novelty', 'measurement scales', 'attention checks', 'sample attrition', 'payment schedule', 'ethics approval']
const para = (i: number) => `Paragraph ${i} about ${TOPICS[i]} explains how ${TOPICS[i]} shaped outcomes for ${TOPICS[i]} during the ${TOPICS[i]} session.`
const doc = ['# Title', '> Authors', '# Introduction', ...Array.from({ length: 6 }, (_, i) => para(i)), '# Method', ...Array.from({ length: 6 }, (_, i) => para(i + 6))].join('\n\n') + '\n'
const pdf = { pages: 2, text: async (n: number) => (n === 2 ? para(7) : 'front page'), image: async () => 'data:image/jpeg;base64,AAAA' }
const base = () => ({ conf: { model: 'm', baseUrl: 'http://x', apiKey: 'k' }, pdf, raw: doc, workdir: join(mkdtempSync(join(tmpdir(), 'yi-agent-')), '.agent'), signal: new AbortController().signal })
/** 假的运行器：按给定函数直接改目标文件，相当于 Agent 调了 edit。 */
const editing = (change: (text: string, input: RunInput) => string | Promise<string>): Runner => async (input) => {
  const file = join(input.cwd, input.editable)
  writeFileSync(file, await change(readFileSync(file, 'utf8'), input))
  return { turns: 1, toolCalls: { edit: 1 } }
}

describe('分节', () => {
  it('各份拼起来与原文逐字相同，长文会分成多份', () => {
    const parts = splitParts(doc, 500)
    expect(parts.length).toBeGreaterThan(1)
    expect(parts.join('')).toBe(doc)
  })
})

describe('护栏', () => {
  it('删正文、编数字、改写都不收；删重复收', () => {
    expect(gate(doc, doc.replace(para(3) + '\n\n', ''), doc).join()).toMatch(/丢了/)
    expect(gate(doc, doc.replace(/Paragraph \d+ about[^\n]*\n\n/g, ''), doc).join()).toMatch(/丢了|消失/)
    expect(gate(doc, doc.replace('Paragraph 2', 'Paragraph 9999'), doc).join()).toMatch(/原文没有的数字/)
    const invented = 'Furthermore entirely novel fabricated sentences appear describing spectacular unrelated astronomical discoveries nobody wrote anywhere.'
    expect(gate(doc, doc + '\n' + invented, doc).join()).toMatch(/原文没有的词/)
    expect(gate(doc + '\n' + para(0), doc, doc)).toEqual([])
  })
  it('格式要求：引用块、脚注配对、联系方式', () => {
    expect(formatProblems(doc, doc)).toEqual([])
    const bad = doc.replace('> Authors', '> Authors\n\nsomething\n\n> More') + '\n[^2]: lonely note\n\n\\* Corresponding author.\n'
    const list = formatProblems(bad, doc).join('；')
    expect(list).toMatch(/引用块/)
    expect(list).toMatch(/脚注 2/)
    expect(list).toMatch(/通讯作者/)
  })
})

describe('图表题注要标明', () => {
  const at = (block: string) => formatProblems(doc + '\n' + block + '\n', doc).join('；')
  it('没标明的题注会提醒；正文里提到图表不算', () => {
    for (const c of ['**Fig. 1.** Model.', '**Table 1**\nMeans', 'FIGURE A1', 'Table 2. Estimates.', '图 1：框架']) expect(at(c)).toMatch(/题注没用/)
    expect(at('**Table 1.** Means\n<!-- caption: align=center -->')).not.toMatch(/题注没用/)
    for (const c of ['Table 1 shows the results.', '> **Table 1** Means', '表 1 显示了结果。']) expect(at(c)).not.toMatch(/题注没用/)
  })
  it('引言前的题注引用不算第二个文首引用块', () => {
    const md = doc.replace('# Introduction', '> **Figure 1.** Model.\n\n![f](a.png)\n\n> *Note.* n = 2.\n\n# Introduction')
    expect(formatProblems(md, doc).join()).not.toMatch(/引用块/)
  })
})

describe('reviewWithAgents', () => {
  it('界面能看到每个 Agent 在做什么', async () => {
    const seen: string[] = []
    await reviewWithAgents(doc, {
      ...base(),
      onProgress: (_d, _t, agents) => seen.push(agents.map((a) => `${a.name}:${a.doing}`).join('|')),
      run: async (input) => {
        input.onStep?.('view_page', { n: 3 })
        return { turns: 1, toolCalls: {} }
      }
    })
    expect(seen).toContain('第 1 部分:查看第 3 页')
    expect(seen.at(-1)).toBe('第 1 部分:完成，无需修改|终审:完成，无需修改')
    expect(describeStep('edit', { edits: [1, 2] })).toBe('修改 2 处')
  })
  it('分段并行处理，再终审全篇；改动被采纳，工作目录清掉', async () => {
    const big = doc.replace(/(Paragraph \d+)/g, '$1 ' + 'and more detail about the measures '.repeat(70))
    let running = 0
    let peak = 0
    const names: string[] = []
    const opt = { ...base(), raw: big }
    const r = await reviewWithAgents(big, {
      ...opt,
      run: editing(async (t, input) => {
        names.push(input.editable)
        peak = Math.max(peak, ++running)
        await new Promise((ok) => setTimeout(ok, 5))
        running--
        return t.replace(/^# Method/m, '## Method')
      })
    })
    expect(names.at(-1)).toBe('full.md')
    expect(names.length).toBeGreaterThan(2)
    expect(peak).toBeGreaterThan(1)
    expect(r.markdown).toContain('## Method')
    expect(r.markdown.length).toBe(big.length + 1)
    expect(r.agents.every((a) => a.accepted)).toBe(true)
    expect(existsSync(opt.workdir)).toBe(false)
  })
  it('终审交回空稿不收；运行出错也不影响文档', async () => {
    const wreck = await reviewWithAgents(doc, { ...base(), run: editing((t, input) => (input.editable === 'full.md' ? '\n' : t)) })
    expect(wreck.markdown).toBe(doc)
    expect(wreck.agents.map((a) => a.accepted)).toEqual([true, false])
    const boom = await reviewWithAgents(doc, { ...base(), run: async () => { throw new Error('502') } })
    expect(boom.markdown).toBe(doc)
  })
  it('过不过由 Agent 自己定：check 有疑点也只提醒，分段和终审的改动都照收；只有终审强制 Goal', async () => {
    let said = ''
    const goals: boolean[] = []
    const r = await reviewWithAgents(doc, { ...base(), run: editing(async (t, input) => {
      goals.push(!!input.goal)
      if (input.editable === 'full.md') return t.replace('Paragraph 5 about', 'Paragraph 654 about')
      const file = join(input.cwd, input.editable)
      const next = t.replace('Paragraph 3 about', 'Paragraph 987 about')
      writeFileSync(file, next)
      const out = await input.toolsFor!(file).find((x) => x.name === 'check')!.execute('1', {} as never)
      said = out.content.map((c) => (c.type === 'text' ? c.text : '')).join('')
      expect((out as { isError?: boolean }).isError).toBeFalsy()
      return next
    }) })
    expect(said).toMatch(/仅供参考[\s\S]*987/)
    expect(r.markdown).toContain('Paragraph 987 about')
    expect(r.markdown).toContain('Paragraph 654 about')
    expect(goals).toEqual([false, true])
    expect(r.agents.every((a) => a.accepted)).toBe(true)
  })
  it('工具：查页码、看页面、校验', async () => {
    const seen: string[] = []
    await reviewWithAgents(doc, {
      ...base(),
      run: async (input) => {
        if (input.editable !== 'full.md') return { turns: 1, toolCalls: {} }
        const call = async (name: string, params: object) => {
          const r = await [...input.tools, ...(input.toolsFor?.(join(input.cwd, input.editable)) ?? [])].find((t) => t.name === name)!.execute('1', params as never)
          const c = r.content[0]
          seen.push(c.type === 'text' ? c.text : c.mimeType)
        }
        await call('find_page', { text: para(7).slice(0, 40) })
        await call('view_page', { n: 2 })
        await call('check', {})
        return { turns: 3, toolCalls: {} }
      }
    })
    expect(seen).toEqual(['第 2 页', 'image/jpeg', '程序没看到疑点。过不过由你自己判断。'])
  })
  const big = doc.replace(/(Paragraph \d+)/g, '$1 ' + 'and more detail about the measures '.repeat(70))
  const ok = { turns: 1, toolCalls: {} }
  const down = { turns: 1, toolCalls: {}, stopped: '模型接口出错：The service is temporarily unavailable.' }

  it('接口断了由运行器接着做，这里不从头重来；等着的时候界面看得到', async () => {
    let calls = 0
    const seen = new Set<string>()
    const r = await reviewWithAgents(doc, { ...base(), onProgress: (_d, _t, agents) => agents.forEach((a) => a.retrying && seen.add(a.doing)), run: async (input) => {
      if (input.editable !== 'part-01.md') return ok
      calls++
      input.onRetry?.('连接断了，5 秒后接着做（第 1/5 次重试）')
      return down
    } })
    expect(calls).toBe(1)
    expect([...seen]).toEqual(['连接断了，5 秒后接着做（第 1/5 次重试）'])
    expect(r.pending?.parts.map((p) => p.n)).toEqual([1])
  })
  it('只补跑上次失败的部分，然后重新终审', async () => {
    const first = await reviewWithAgents(big, { ...base(), raw: big, run: async (input) => (input.editable === 'part-02.md' ? down : ok) })
    expect(first.pending?.parts.map((p) => p.n)).toEqual([2])
    const names: string[] = []
    const second = await reviewWithAgents(first.markdown, { ...base(), raw: big, resume: first.pending!, run: async (input) => (names.push(input.editable), ok) })
    expect(names).toEqual(['part-02.md', 'full.md'])
    expect(second.pending).toBeNull()
    expect(second.markdown).toBe(big)
  })
  it('只有终审失败时只跑终审', async () => {
    const first = await reviewWithAgents(doc, { ...base(), run: async (input) => (input.editable === 'full.md' ? down : ok) })
    expect(first.pending).toEqual({ total: 2, round: 1, parts: [], final: true, start: doc, again: [], seen: [] })
    // 存下来的稿子排版可能补过，终审仍从原来那份接着做
    const from: string[] = []
    await reviewWithAgents('# 补过标记\n\n' + doc, { ...base(), resume: first.pending!, run: async (input) => (from.push(input.editable, readFileSync(join(input.cwd, input.editable), 'utf8')), ok) })
    expect(from).toEqual(['full.md', doc])
    const names: string[] = []
    await reviewWithAgents(doc, { ...base(), resume: first.pending!, run: async (input) => (names.push(input.editable), ok) })
    expect(names).toEqual(['full.md'])
  })
  it('失败部分后来改得面目全非：放弃补跑', () => {
    expect(resumeSegments(doc, [{ n: 1, text: 'Completely unrelated sentence about ocean tides and lunar gravity cycles.\n\n' }])).toBeNull()
  })
})

describe('目录类内容', () => {
  const paper = '# Title\n\n## Contents\n\n1. Introduction ........ 3\n2. Methods ........ 5\n\n### List of Tables\n\nTable 1 ........ 7\n\n## Introduction\n\nThe study of dense retrieval has grown quickly over the past years and covers many settings.\n'
  it('stripDirectory：整段去掉标题与条目，遇到同级标题或长段正文就停', async () => {
    const { stripDirectory } = await import('../src/main/verify')
    const out = stripDirectory(paper)
    expect(out).not.toMatch(/Contents|Methods|List of Tables|Table 1/)
    expect(out).toMatch(/## Introduction[\s\S]*dense retrieval/)
    expect(stripDirectory('Contents\n\nThe study of dense retrieval has grown quickly. '.padEnd(260, 'x'))).toMatch(/dense retrieval/)
    expect(stripDirectory('# Title\n\n## Tables and results\n\nbody')).toContain('Tables and results')
  })
  it('gate：删掉目录不算丢正文；formatProblems：还有目录就报', () => {
    const cleaned = paper.replace(/## Contents[\s\S]*?(?=## Introduction)/, '')
    expect(gate(paper, cleaned, paper)).toEqual([])
    expect(formatProblems(paper, paper).join()).toMatch(/目录类/)
    expect(formatProblems(cleaned, paper).join()).not.toMatch(/目录类/)
  })
})

describe('公式里夹说明文字', () => {
  const bad = '# T\n\n- $\\alpha = \\ln(x) : \\text{log change in integrated effective task content on the retained domain. When } \\psi \\geq 0 \\text{ then it is positive.}$\n\n正文。\n'
  it('proseInMath：找出把整句说明塞进公式的行；短的 \\text 不算', async () => {
    const { proseInMath } = await import('../src/main/agent/check')
    expect(proseInMath(bad)).toEqual([{ line: 3, head: expect.stringContaining('\\alpha') }])
    expect(proseInMath('$x = 1 \\text{ if } y > 0$\n\n$$a = \\text{for all } b$$')).toEqual([])
    expect(proseInMath('$$\n\\text{This sentence is clearly prose and not a formula label at all.}\n$$')).toHaveLength(1)
  })
  it('formatProblems 报出来；拆开后通过；gate 不把拆分当成丢内容', () => {
    const fixed = '# T\n\n- $\\alpha = \\ln(x)$: log change in integrated effective task content on the retained domain. When $\\psi \\geq 0$ then it is positive.\n\n正文。\n'
    expect(formatProblems(bad, bad).join()).toMatch(/公式里夹着说明文字.*第 3 行/)
    expect(formatProblems(fixed, bad).join()).not.toMatch(/公式里夹着说明文字/)
    expect(gate(bad, fixed, bad)).toEqual([])
  })
})

it('proseInMath：underbrace 下的短标签不算说明文字', async () => {
  const { proseInMath } = await import('../src/main/agent/check')
  expect(proseInMath('$$\na = \\underbrace{b}_{\\text{type-specific shifter}} + \\underbrace{c}_{\\text{firm-specific scale term}}.\n$$')).toEqual([])
})

describe('表格版式只提醒', () => {
  const bad = '> Table 1. X\n\n| A | B |\n|---|---|\n| a | 1 |\n<!-- table: merge=A2:B2 -->'
  it('check 里说清楚是哪张表、错在哪，只供参考，也不进 formatProblems', () => {
    expect(checkReply([], bad)).toMatch(/仅供参考[\s\S]*Table 1\. X[\s\S]*A2:B2 无效/)
    expect(checkReply([], bad.replace(' merge=A2:B2', ' head=bold'))).toContain('没看到疑点')
    expect(checkReply([], bad.replace('\n<!--', '\n\n<!--'))).toContain('没有紧跟在表格后面')
    expect(formatProblems(bad, bad).join()).not.toContain('合并')
  })
  it('版式注释里的行号不算编出来的数字', () => {
    expect(gate(bad, bad.replace('merge=A2:B2', 'rules=12,37'), bad)).toEqual([])
  })
})

describe('分段之间交接', () => {
  const long = doc.replace(/(Paragraph \d+)/g, '$1 ' + 'and more detail about the measures '.repeat(140))
  const count = splitParts(long).length
  const handing = (input: RunInput, file: string, start: string, note: string) => input.toolsFor!(file).find((t) => t.name === 'hand_over')!.execute('1', { start, note } as never)
  /** 交出最后一段 */
  const lastPara = (t: string) => t.trimEnd().split('\n\n').at(-1)!

  it('接不全就一路往后交，最后交给终审；一个字不丢不重，标记不留在稿子里', async () => {
    expect(count).toBeGreaterThan(2)
    const names: string[] = []
    const prompts: Record<string, string> = {}
    const r = await reviewWithAgents(long, { ...base(), raw: long, run: async (input) => {
      names.push(input.editable)
      prompts[input.editable] = input.prompt
      const file = join(input.cwd, input.editable)
      const t = readFileSync(file, 'utf8')
      if (input.editable === 'part-01.md') await handing(input, file, lastPara(t).slice(0, 14), '句子断了 -->')
      if (input.editable.startsWith('relay-')) await handing(input, file, lastPara(t).slice(0, 14), '还缺后半截')
      return { turns: 1, toolCalls: {} }
    } })
    const relays = Array.from({ length: count - 1 }, (_, k) => `relay-0${k + 2}.md`)
    expect(names.slice(count)).toEqual([...relays, 'full.md'])
    expect(prompts['relay-02.md']).toContain('句子断了')
    expect(prompts['relay-03.md']).toContain('还缺后半截')
    expect(prompts['full.md']).toContain('还没接好')
    expect(r.markdown).toBe(long)
    expect(r.pending).toBeNull()
  })
  it('接缝的人看到的下一部分开头，算上刚交过去的那一块；结尾交过的说明不用再管', async () => {
    const prompts: Record<string, string> = {}
    let gone = ''
    await reviewWithAgents(long, { ...base(), raw: long, run: async (input) => {
      prompts[input.editable] = input.prompt
      const file = join(input.cwd, input.editable)
      const t = readFileSync(file, 'utf8')
      if (input.editable === 'part-02.md') gone = lastPara(t)
      if (/part-0[12]\.md/.test(input.editable)) await handing(input, file, lastPara(t).slice(0, 14), '断了')
      return { turns: 1, toolCalls: {} }
    } })
    expect(prompts['relay-02.md']).toContain('下一部分的开头是：\n' + gone.slice(0, 40))
    expect(prompts['relay-02.md']).toContain('结尾处不用再管')
    expect(prompts['relay-03.md']).not.toContain('结尾处不用再管')
  })
  it('接的人能把两边合成一段；没接成时原样保留，并告诉终审', async () => {
    const run = (broken: boolean): Runner => async (input) => {
      const file = join(input.cwd, input.editable)
      const t = readFileSync(file, 'utf8')
      if (input.editable === 'part-01.md') await handing(input, file, lastPara(t).slice(0, 14), '断了')
      if (input.editable === 'relay-02.md') {
        if (broken) return { turns: 1, toolCalls: {}, stopped: '没有取得新进展，任务已挂起' }
        writeFileSync(file, t.replace('\n\n', ' '))
      }
      if (input.editable === 'full.md') said = input.prompt
      return { turns: 1, toolCalls: {} }
    }
    let said = ''
    const good = await reviewWithAgents(long, { ...base(), raw: long, strictCompletion: true, run: run(false) })
    expect(good.markdown.split('\n\n').length).toBe(long.split('\n\n').length - 1)
    expect(good.markdown.replace(/\s+/g, ' ')).toBe(long.replace(/\s+/g, ' '))
    const bad = await reviewWithAgents(long, { ...base(), raw: long, strictCompletion: true, run: run(true) })
    expect(bad.markdown).toBe(long)
    expect(said).toContain('没接成')
  })
})
