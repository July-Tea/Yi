import { describe, expect, it } from 'vitest'
import { mkdtempSync, readFileSync, writeFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { vi } from 'vitest'

vi.mock('../src/main/log', () => ({ logger: () => ({ info() {}, warn() {}, error() {}, debug() {} }) }))

import { formatProblems, gate, splitParts } from '../src/main/agent/check'
import { describeStep, reviewWithAgents } from '../src/main/agent/review'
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
  it('改坏了就退回改前版本；运行出错也不影响文档', async () => {
    const wreck = await reviewWithAgents(doc, { ...base(), run: editing(() => '# Title\n') })
    expect(wreck.markdown).toBe(doc)
    expect(wreck.agents.every((a) => !a.accepted)).toBe(true)
    const boom = await reviewWithAgents(doc, { ...base(), run: async () => { throw new Error('502') } })
    expect(boom.markdown).toBe(doc)
  })
  it('工具：查页码、看页面、校验', async () => {
    const seen: string[] = []
    await reviewWithAgents(doc, {
      ...base(),
      run: async (input) => {
        if (input.editable !== 'full.md') return { turns: 1, toolCalls: {} }
        const call = async (name: string, params: object) => {
          const r = await input.tools.find((t) => t.name === name)!.execute('1', params as never)
          const c = r.content[0]
          seen.push(c.type === 'text' ? c.text : c.mimeType)
        }
        await call('find_page', { text: para(7).slice(0, 40) })
        await call('view_page', { n: 2 })
        await call('check', {})
        return { turns: 3, toolCalls: {} }
      }
    })
    expect(seen).toEqual(['第 2 页', 'image/jpeg', '通过'])
  })
})
