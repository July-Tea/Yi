import { describe, expect, it } from 'vitest'
import { alignRange, applyOps, reviewWithVision, type Op, type PageSource } from '../src/main/review'
import { tokens } from '../src/main/verify'
import type { Llm } from '../src/main/llm'

const A = 'The sample was drawn as shown in the study of online protest recruitment'
const B = 'and continues here with more text about the panel of users and their behavior'
const missing = 'Messages related to the protests were identified using a list of seventy hashtags collected by a local archive'
const paras = [A, '![](a.jpg)', '**Figure 1.** Women over time.', B, 'Journal of Things 2019 p. 12', 'Another normal paragraph that ends properly and is long enough to count as prose.']
const page = (...texts: string[]) => new Set(texts.flatMap((t) => tokens(t)))
const run = (ops: Op[], pageTokens: Set<string> | null = page(...paras, missing)) => applyOps(paras, ops, [0, paras.length - 1], pageTokens)

describe('applyOps 护栏', () => {
  it('合并被图隔开的段落，图留在合并段之后', () => {
    const r = run([{ op: 'merge', ids: [0, 3] }])
    expect(r.applied.merge).toBe(1)
    expect(r.paragraphs.slice(0, 3)).toEqual([`${A} ${B}`, '![](a.jpg)', '**Figure 1.** Women over time.'])
  })
  it('合并不能跨过标题或别的正文', () => {
    const p = [A, 'Some other paragraph in the middle that is regular text.', B]
    expect(applyOps(p, [{ op: 'merge', ids: [0, 2] }], [0, 2], null).rejected).toBe(1)
  })
  it('replace：补回缺的半句，依据来自页面文本层', () => {
    const r = run([{ op: 'replace', id: 3, text: B + ' during the thirty days of the protests' }], page(...paras, 'during the thirty days of the protests'))
    expect(r.applied.replace).toBe(1)
  })
  it('replace：借改写删内容会被拒', () => {
    expect(run([{ op: 'replace', id: 3, text: 'and continues here' }]).rejected).toBe(1)
  })
  it('replace：新增内容在页面里找不到依据会被拒', () => {
    expect(run([{ op: 'replace', id: 3, text: B + ' furthermore quantum chromodynamics explains everything remarkably well' }]).rejected).toBe(1)
  })
  it('insert_after：补回漏掉的段落', () => {
    const r = run([{ op: 'insert_after', id: 3, text: missing }])
    expect(r.applied.insert).toBe(1)
    expect(r.paragraphs[4]).toBe(missing)
  })
  it('insert_after：页面上没有的内容不补；文档里已有的不重复补', () => {
    expect(run([{ op: 'insert_after', id: 3, text: 'A completely invented sentence about nothing that appears on any page here.' }]).rejected).toBe(1)
    expect(run([{ op: 'insert_after', id: 3, text: B }]).rejected).toBe(1)
  })
  it('delete：页眉碎片可删，正文、标题、表格、图注不可删', () => {
    const r = run([{ op: 'delete', id: 4 }])
    expect(r.applied.delete).toBe(1)
    expect(r.paragraphs).not.toContain('Journal of Things 2019 p. 12')
    expect(run([{ op: 'delete', id: 5 }]).rejected).toBe(1)
    expect(run([{ op: 'delete', id: 2 }]).rejected).toBe(1)
    expect(applyOps(['# Title', '| a | b |'], [{ op: 'delete', id: 0 }, { op: 'delete', id: 1 }], [0, 1], null).rejected).toBe(2)
  })
  it('delete：只删重复的图，不删唯一的图', () => {
    expect(run([{ op: 'delete', id: 1 }]).rejected).toBe(1)
    const dup = ['![](a.jpg)', A, '![](a.jpg)']
    expect(applyOps(dup, [{ op: 'delete', id: 2 }], [0, 2], null).applied.delete).toBe(1)
  })
  it('越出窗口、乱写的 id 与未知操作被拒，不会抛错', () => {
    const r = applyOps(paras, [{ op: 'delete', id: 99 } as Op, { op: 'merge', ids: ['x'] } as unknown as Op, { op: 'explode' } as unknown as Op], [0, 3], null)
    expect(r.rejected).toBe(3)
    expect(r.paragraphs).toEqual(paras)
  })
})

describe('alignRange', () => {
  it('按页面文本层找到对应段落', () => {
    const texts = [A + ' ' + B, 'x', 'y', 'z', 'w', 'q']
    const ps = [...texts.slice(0, 2), 'Unrelated words in another page of the paper altogether different vocabulary appears here', A, B]
    expect(alignRange(ps, page(A, B))).toEqual([0, 4])
  })
  it('没有文本层时返回 null', () => {
    expect(alignRange(paras, new Set())).toBeNull()
  })
})

describe('reviewWithVision', () => {
  const pdf = (n: number, text: (p: number) => string): PageSource => ({ pages: n, text: async (p) => text(p), image: async (p) => `data:image/jpeg;base64,${p}` })
  const llm = (reply: string, seen: { images?: string[]; user?: string }[] = []) =>
    ({ chat: async (i: { images?: string[]; user: string }) => (seen.push(i), reply) }) as unknown as Llm

  it('把图片和带编号的段落发给模型，并执行采纳的操作', async () => {
    const seen: { images?: string[]; user?: string }[] = []
    const md = paras.slice(0, 4).join('\n\n') + '\n'
    const pageText = paras.slice(0, 4).join(' ') + ' ' + 'filler words to make the text layer long enough to be trusted by the aligner '.repeat(5)
    const r = await reviewWithVision(md, { llm: llm('```json\n{"ops":[{"op":"merge","ids":[0,3]}]}\n```', seen), pdf: pdf(2, () => pageText) })
    expect(r.stats.applied.merge).toBe(1)
    expect(r.markdown.startsWith(`${A} ${B}`)).toBe(true)
    expect(seen[0].images).toHaveLength(2)
    expect(seen[0].user).toContain('[P0]')
  })
  it('收敛：改完再核对一轮，直到模型说没有问题；第二轮看到的是已修改的段落', async () => {
    const md = paras.slice(0, 5).join('\n\n') + '\n'
    const pageText = paras.join(' ') + ' ' + 'filler words to make the text layer long enough to be trusted by the aligner '.repeat(5)
    const replies = ['{"ops":[{"op":"merge","ids":[0,3]}]}', `{"ops":[{"op":"replace","id":0,"text":"${A} ${B} study"}]}`, '{"ops":[]}']
    const seen: { user: string }[] = []
    const scripted = { chat: async (i: { user: string }) => (seen.push(i), replies.shift() ?? '{"ops":[]}') } as unknown as Llm
    const r = await reviewWithVision(md, { llm: scripted, pdf: pdf(1, () => pageText) })
    expect(seen).toHaveLength(3)
    expect(seen[1].user).toContain('第 2 轮')
    expect(seen[1].user).toContain(`${A} ${B}`) // 第二轮看到的是合并后的结果
    expect(r.stats.rounds).toBe(2)
    expect(r.markdown.startsWith(`${A} ${B} study`)).toBe(true)
  })
  it('模型提了意见但全被护栏拒绝：不无限重问', async () => {
    const seen: string[] = []
    const stubborn = { chat: async (i: { user: string }) => (seen.push(i.user), '{"ops":[{"op":"delete","id":0}]}') } as unknown as Llm
    await reviewWithVision(paras.join('\n\n'), { llm: stubborn, pdf: pdf(1, () => ''), maxRounds: 5 })
    expect(seen).toHaveLength(1)
  })
  it('回复不是 JSON、模型报错：文档原样保留', async () => {
    const md = paras.join('\n\n') + '\n'
    const bad = await reviewWithVision(md, { llm: llm('看起来没问题'), pdf: pdf(2, () => '') })
    expect(bad.markdown).toBe(md)
    const boom = { chat: async () => { throw new Error('boom') } } as unknown as Llm
    expect((await reviewWithVision(md, { llm: boom, pdf: pdf(2, () => '') })).markdown).toBe(md)
  })
  it('接口不支持图片（400）：整体放弃，不影响文档', async () => {
    const md = paras.join('\n\n') + '\n'
    const boom = { chat: async () => { throw Object.assign(new Error('image not supported'), { status: 400 }) } } as unknown as Llm
    const r = await reviewWithVision(md, { llm: boom, pdf: pdf(8, () => '') })
    expect(r.markdown).toBe(md)
    expect(r.stats.skipped).toContain('400')
    expect(r.stats.windows).toBe(1)
  })
  it('页数过多时跳过', async () => {
    const r = await reviewWithVision('x', { llm: llm('{"ops":[]}'), pdf: pdf(200, () => ''), maxPages: 60 })
    expect(r.stats.skipped).toBeTruthy()
  })
})
