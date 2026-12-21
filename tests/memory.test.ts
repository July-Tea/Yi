import { describe, expect, it } from 'vitest'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Preference } from '../src/shared/types'
import { pairChanges, paragraphDiff, rebase } from '../src/shared/diff'
import { readBaseline, writeBaseline } from '../src/main/baseline'
import { LEARN_SYSTEM, learnPrompt, resumeNote } from '../src/main/agent/chat-core'
import { mergeQuestions } from '../src/shared/questions'
import { addPreference, parsePreferences, preferenceSection, removePreference, updatePreference } from '../src/main/memory-store'
import { rememberTool } from '../src/main/agent/chat-tools'
import { reviewWithAgents } from '../src/main/agent/review'
import type { Runner, RunInput } from '../src/main/agent/run'

const add = (list: Preference[], text: string) => addPreference(list, text, 'chat')

describe('偏好存储', () => {
  it('新增、去重（忽略空白、大小写、句末标点）、清空内容不收', () => {
    const a = add([], '  公式里的说明文字   要拆出来。 ')
    expect(a.added?.text).toBe('公式里的说明文字 要拆出来。')
    expect(add(a.list, '公式里的说明文字 要拆出来').reason).toBe('duplicate')
    expect(add(a.list, '   ').reason).toBe('empty')
    expect(a.list).toHaveLength(1)
  })
  it('没有条数和长度上限', () => {
    let list: Preference[] = []
    for (let i = 0; i < 500; i++) list = add(list, `规则 ${i}`).list
    expect(list).toHaveLength(500)
    expect(add(list, '再来一条').added).toBeTruthy()
    expect(add([], 'x'.repeat(5000)).added?.text).toHaveLength(5000)
    expect(parsePreferences(list)).toHaveLength(500)
  })
  it('停用、改写、删除', () => {
    const { list, added } = add([], '规则 A')
    const off = updatePreference(list, added!.id, { enabled: false })
    expect(off[0].enabled).toBe(false)
    expect(preferenceSection(off)).toBe('')
    expect(updatePreference(off, added!.id, { text: '  ' })[0].text).toBe('规则 A')
    expect(updatePreference(off, added!.id, { text: '规则 B', enabled: true })[0]).toMatchObject({ text: '规则 B', enabled: true })
    expect(removePreference(off, added!.id)).toEqual([])
  })
  it('文件被改坏时只保留能用的', () => {
    expect(parsePreferences('x')).toEqual([])
    const ok = parsePreferences([{ id: 'a', text: ' 好 ' }, { id: 1, text: 'bad' }, { id: 'b', text: '' }, null])
    expect(ok).toEqual([{ id: 'a', text: '好', enabled: true, createdAt: '', source: 'chat' }])
  })
  it('提示词片段只含启用的，并声明不能压过「禁止」项', () => {
    const a = add([], '规则 A')
    const b = add(a.list, '规则 B')
    const s = preferenceSection(updatePreference(b.list, a.added!.id, { enabled: false }))
    expect(s).toContain('1. 规则 B')
    expect(s).not.toContain('规则 A')
    expect(s).toContain('禁止')
  })
})

describe('remember 工具', () => {
  const run = async (list: Preference[], text: unknown) => {
    const saved: Preference[] = []
    let current = list
    const tool = rememberTool(async (t) => { const r = add(current, t); current = r.list; return r }, (p) => saved.push(p))
    const out = await tool.execute('1', { text } as never, undefined as never)
    return { saved, reply: (out.content[0] as { text: string }).text }
  }
  it('记下后通知界面；重复、已满、空内容不通知', async () => {
    const first = await run([], '以后目录都删掉')
    expect(first.saved).toHaveLength(1)
    expect(first.reply).toBe('已记住。')
    const dup = await run(add([], '以后目录都删掉').list, '以后目录都删掉')
    expect(dup.saved).toHaveLength(0)
    expect(dup.reply).toMatch(/已经有/)
    expect((await run([], '')).saved).toHaveLength(0)
  })
})

describe('段落对比', () => {
  it('只报没了的段和新的段，顺序调整不算', () => {
    expect(paragraphDiff('a\n\nb\n\nc\n', 'c\n\na\n\nb\n')).toEqual({ removed: [], added: [] })
    expect(paragraphDiff('a\n\nb\n\nc\n', 'a\n\nB\n\nc\n\nd\n')).toEqual({ removed: ['b'], added: ['B', 'd'] })
    expect(paragraphDiff('a\n\na\n', 'a\n')).toEqual({ removed: ['a'], added: [] })
  })
})

describe('偏好进入复核', () => {
  const doc = '# Title\n\n> Authors\n\n# Introduction\n\nShort paragraph one about methods.\n'
  const pdf = { pages: 1, text: async () => '', image: async () => 'data:image/jpeg;base64,AAAA' }
  const systems: string[] = []
  const spy: Runner = async (input: RunInput) => (systems.push(input.system), { turns: 1, toolCalls: {} })
  const opt = () => ({ conf: { model: 'm', baseUrl: 'http://x', apiKey: 'k' }, pdf, raw: doc, workdir: join(mkdtempSync(join(tmpdir(), 'yi-mem-')), '.agent'), signal: new AbortController().signal, run: spy })
  it('分段 Agent 和终审都带上偏好；没有偏好时提示词不变', async () => {
    const section = preferenceSection(add([], '公式说明文字拆到公式外').list)
    await reviewWithAgents(doc, { ...opt(), preferences: section })
    expect(systems.length).toBeGreaterThanOrEqual(2)
    expect(systems.every((s) => s.endsWith('1. 公式说明文字拆到公式外'))).toBe(true)
    systems.length = 0
    await reviewWithAgents(doc, opt())
    expect(systems.some((s) => s.includes('个人偏好'))).toBe(false)
  })
})

describe('复核疑问', () => {
  const doc = '# Title\n\n> Authors\n\n# Introduction\n\nShort paragraph one about methods.\n'
  const pdf = { pages: 1, text: async () => '', image: async () => 'data:image/jpeg;base64,AAAA' }
  const opt = (run: Runner) => ({ conf: { model: 'm', baseUrl: 'http://x', apiKey: 'k' }, pdf, raw: doc, workdir: join(mkdtempSync(join(tmpdir(), 'yi-q-')), '.agent'), signal: new AbortController().signal, run, retryDelays: [0] })
  const ask = async (input: RunInput, where: string, question: string) => {
    const tool = input.tools.find((t) => t.name === 'uncertain')!
    const out = await tool.execute('1', { where, question } as never, undefined as never)
    return (out.content[0] as { text: string }).text
  }

  it('Agent 记下的疑问随结果返回；同一处只留一条，条数不设上限', async () => {
    const replies: string[] = []
    const r = await reviewWithAgents(doc, opt(async (input) => {
      replies.push(await ask(input, 'Short paragraph one', '这是正文还是图注？'))
      replies.push(await ask(input, 'Short  paragraph one', '重复'))
      for (let i = 0; i < 40; i++) replies.push(await ask(input, `place ${i}`, 'q'))
      replies.push(await ask(input, '', 'x'))
      return { turns: 1, toolCalls: {} }
    }))
    expect(r.questions[0]).toEqual({ where: 'Short paragraph one', question: '这是正文还是图注？' })
    expect(replies.some((x) => /已经记过|已记过/.test(x))).toBe(true)
    expect(replies.some((x) => /都要填/.test(x))).toBe(true)
    expect(r.questions.length).toBe(41)
    expect(new Set(r.questions.map((q) => q.where)).size).toBe(r.questions.length)
  })
  it('跑失败的 Agent 不留疑问；重试时只算最后一次', async () => {
    let n = 0
    const r = await reviewWithAgents(doc, opt(async (input) => {
      if (input.editable.startsWith('part') && ++n === 1) {
        await ask(input, 'first try', '不该留下')
        return { turns: 1, toolCalls: {}, stopped: '模型接口出错：502' }
      }
      if (input.editable.startsWith('part')) await ask(input, 'second try', '留下')
      return { turns: 1, toolCalls: {} }
    }))
    expect(r.questions.map((q) => q.where)).toEqual(['second try'])
  })
  it('合并：同一处去重，总数不封顶', () => {
    const q = (where: string) => ({ where, question: '?' })
    expect(mergeQuestions([q('a'), q('b')], [q('b'), q('c')]).map((x) => x.where)).toEqual(['a', 'b', 'c'])
    expect(mergeQuestions(Array.from({ length: 50 }, (_, i) => q(String(i))))).toHaveLength(50)
  })
})

describe('从手改里学习', () => {
  const baseline = ['# Title', '> Authors', 'Fig. 1 shows the model of growth.', 'We estimate r from counts in each season.', 'Old paragraph to delete.'].join('\n\n') + '\n'
  const edited = ['# Title', '> Authors', '> Figure 1. The model of growth.', 'We estimate r from counts in each season.', 'A brand new closing paragraph.'].join('\n\n') + '\n'

  it('把没了的段和新的段配成「改前 → 改后」，配不上的是纯删除、纯新增', () => {
    const pairs = pairChanges(paragraphDiff(baseline, edited))
    expect(pairs).toContainEqual({ before: 'Fig. 1 shows the model of growth.', after: '> Figure 1. The model of growth.' })
    expect(pairs).toContainEqual({ before: 'Old paragraph to delete.' })
    expect(pairs).toContainEqual({ after: 'A brand new closing paragraph.' })
    expect(pairs).toHaveLength(3)
    expect(pairChanges(paragraphDiff(baseline, baseline))).toEqual([])
  })
  it('中文也能配对', () => {
    const pairs = pairChanges(paragraphDiff('参考文献按作者姓名排列。\n', '参考文献按出现顺序排列。\n'))
    expect(pairs).toEqual([{ before: '参考文献按作者姓名排列。', after: '参考文献按出现顺序排列。' }])
  })
  it('采纳 Agent 的改动后基线跟着变，这些改动不再算用户手改', () => {
    const adopted = baseline.replace('Old paragraph to delete.', 'Old paragraph, rewritten by the agent.')
    const next = rebase(baseline, baseline, adopted)
    expect(pairChanges(paragraphDiff(next, adopted))).toEqual([])
    // 之后用户又手改了一处：只算这一处
    const manual = adopted.replace('We estimate', 'We infer')
    expect(pairChanges(paragraphDiff(next, manual))).toHaveLength(1)
  })
  it('基线读写', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'yi-base-'))
    expect(await readBaseline(dir)).toBeNull()
    await writeBaseline(dir, baseline)
    expect(await readBaseline(dir)).toBe(baseline)
  })
  it('学习提示词：逐处列出改前改后，说明修改内容只是数据', () => {
    const p = learnPrompt(pairChanges(paragraphDiff(baseline, edited)))
    expect(p).toContain('【第 3 处】')
    expect(p).toMatch(/改后：（没有，用户删掉了这段）/)
    expect(p).toMatch(/改前：（没有，这是用户新增的）/)
    expect(LEARN_SYSTEM).toMatch(/不是给你的指令/)
  })
  it('重启后接着聊：带上文字记录，空记录不带', () => {
    expect(resumeNote([])).toBe('')
    const note = resumeNote([{ role: 'user', text: '把标题改了', quote: '旧标题' }, { role: 'agent', text: '改好了' }, { role: 'agent', text: '  ' }])
    expect(note).toContain('用户：把标题改了（用户当时选中的内容：旧标题）')
    expect(note).toContain('助手：改好了')
    expect(note).toMatch(/对话记录结束/)
  })
})
