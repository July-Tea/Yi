import { beforeEach, describe, expect, it, vi } from 'vitest'

// 用脚本化的假模型替换真实客户端：每次 chat 按调用方取出下一条回复。
const script = vi.hoisted(() => ({ worker: [] as (string | Error)[], agent: [] as (string | Error)[], calls: [] as { who: string; user: string; system: string; images?: string[] }[] }))
vi.mock('../src/main/llm', async (orig) => {
  const actual = await orig<typeof import('../src/main/llm')>()
  class FakeLlm {
    constructor(readonly conf: { model: string }) {}
    async chat(input: { user: string; system: string; images?: string[] }) {
      const who = this.conf.model
      script.calls.push({ who, user: input.user, system: input.system, images: input.images })
      const next = (script as unknown as Record<string, (string | Error)[]>)[who].shift()
      if (next === undefined) throw new Error('script exhausted: ' + who)
      if (next instanceof Error) throw next
      return next
    }
  }
  return { ...actual, Llm: FakeLlm }
})

import { MarkdownCleaner } from '../src/main/cleaner'
import { LlmError } from '../src/main/llm'

const P = [
  'The sample was drawn from a large panel of users who posted messages during the protests, and we tracked each of them for thirty days after the first mobilization took place.',
  'Activation times tell us the exact moment when users start emitting messages, and allow us to distinguish between activists leading the protests and those who reacted in later stages.',
  'Sociologists have long analyzed networks as the main recruitment channels through which social movements grow, with historical examples that include the civil rights campaigns.'
]
const raw = P.join('\n\n')
const echo = (user: string) => user.split('CURRENT CHUNK (output this only):\n')[1].split('\n\nVERIFIER FEEDBACK')[0]
const make = () =>
  new MarkdownCleaner({
    worker: { model: 'worker', baseUrl: 'http://x', apiKey: 'k' }
  })

beforeEach(() => {
  script.worker = []
  script.agent = []
  script.calls = []
})

describe('清洗 Agent：自检与修复回路', () => {
  it('一次通过：不重试', async () => {
    script.worker = [raw]
    const c = make()
    expect(await c.organize(raw)).toContain('Activation times')
    expect(script.calls).toHaveLength(1)
    expect(c.stats).toMatchObject({ chunks: 1, repaired: 0, fallback: 0 })
  })

  it('用户偏好追加在整理提示词后面；没有偏好时提示词不变', async () => {
    script.worker = [raw, raw]
    await make().organize(raw)
    const plain = script.calls[0].system
    expect(plain).not.toContain('个人偏好')
    await new MarkdownCleaner({ worker: { model: 'worker', baseUrl: 'http://x', apiKey: 'k' }, preferences: '\n\n用户的个人偏好：\n1. 规则 A' }).organize(raw)
    expect(script.calls[1].system).toBe(plain + '\n\n用户的个人偏好：\n1. 规则 A')
  })

  it('丢了一段：带着缺失内容的反馈让小模型重做', async () => {
    script.worker = [[P[0], P[2]].join('\n\n'), raw]
    const c = make()
    const out = await c.organize(raw)
    expect(out).toContain('Activation times')
    expect(script.calls).toHaveLength(2)
    expect(script.calls[1].user).toContain('VERIFIER FEEDBACK')
    expect(script.calls[1].user).toContain('Activation times tell us')
    expect(c.stats.repaired).toBe(1)
  })

  it('全都救不回来：保留原文，绝不静默丢内容', async () => {
    const lossy = [P[0], P[2]].join('\n\n')
    script.worker = [lossy, lossy]
    const c = make()
    const out = await c.organize(raw)
    expect(out).toContain('Activation times')
    expect(c.stats.fallback).toBe(1)
  })

  it('输出被截断：把块拆成两半各自重做', async () => {
    const raws = [P[0], P[1], P[2], P[0] + ' Appendix.']
    const text = raws.join('\n\n')
    script.worker = [new LlmError('truncated', 'length'), raws.slice(0, 2).join('\n\n'), raws.slice(2).join('\n\n')]
    const c = make()
    const out = await c.organize(text)
    expect(out).toContain('Appendix.')
    expect(c.stats.split).toBe(1)
    expect(script.calls[1].user).toContain('CURRENT CHUNK (output this only):\n' + raws.slice(0, 2).join('\n\n'))
  })

  it('网关超时：拆小重做；单段拆不动就保留原文，整篇照样完成', async () => {
    const timeout = () => new LlmError('524', 'timeout', 524)
    // 三段：整块超时 → 拆成 [P0,P1] 与 [P2]；[P0,P1] 再超时 → 拆成单段；P0 单段超时 → 保留原文；P1、P2 正常
    script.worker = [timeout(), timeout(), timeout(), P[1], P[2]]
    const c = make()
    const out = await c.organize(raw)
    for (const p of P) expect(out).toContain(p.slice(0, 40))
    expect(c.stats.split).toBeGreaterThanOrEqual(2)
    expect(c.stats.fallback).toBe(1) // P0 单段超时 → 原文
  })

  it('长块没过校验：拆成两半重做，而不是原样重试；后面的块随之变小', async () => {
    const long = (tag: string) => Array.from({ length: 60 }, (_, i) => `${tag}${i} alpha${tag}${i} beta${tag}${i} gamma${tag}${i}`).join(' ') + '.'
    const [a, b] = [long('one'), long('two')]
    const text = [a + ' ' + a, b + ' ' + b].join('\n\n')
    script.worker = [a + ' ' + a, a + ' ' + a, b + ' ' + b]
    const c = make()
    expect(await c.organize(text)).toContain('gammatwo59')
    expect(script.calls).toHaveLength(3)
    expect(script.calls.some((x) => x.user.includes('VERIFIER FEEDBACK'))).toBe(false)
    expect(c.stats).toMatchObject({ split: 1, repaired: 1, fallback: 0 })
  })

  it('超大表格：先按行拆开再发，结果仍是一张完整的表，且不会再抄进下一块', async () => {
    const rows = Array.from({ length: 700 }, (_, i) => `| name${i} | value${i} | extra${i} |`)
    const table = ['| Name | Value | Extra |', '|---|---|---|', ...rows].join('\n')
    script.worker = []
    const c = make()
    ;(c as unknown as { worker: { chat(i: { user: string }): Promise<string> } }).worker = { chat: async (i) => (script.calls.push({ who: 'w', system: '', user: i.user }), echo(i.user)) }
    const out = await c.organize(['Intro text.', table, P[0]].join('\n\n'))
    expect(out.match(/\| Name \| Value \| Extra \|/g)).toHaveLength(1)
    for (const i of [0, 349, 350, 699]) expect(out.split(`| name${i} |`)).toHaveLength(2)
    expect(echo(script.calls.at(-1)!.user)).not.toContain('name699')
    expect(script.calls.length).toBeGreaterThan(2)
  })

  it('接口鉴权失败等非内容错误：直接报错，不吞掉', async () => {
    script.worker = [Object.assign(new Error('401 bad key'), { status: 401 })]
    await expect(make().organize(raw)).rejects.toThrow('401')
  })

  it('修复时第二次调用遇到接口错误：用已有的最佳结果，不让整篇失败', async () => {
    const mostly = P.map((p, i) => (i === 1 ? p.slice(0, 40) : p)).join('\n\n')
    script.worker = [mostly, new LlmError('empty', 'empty')]
    const c = make()
    const out = await c.organize(raw)
    expect(out).toContain('Activation times') // 兜底回原文
    expect(echo(script.calls[0].user)).toBe(raw)
  })
})

describe('对照原页重做', () => {
  const lossy = [P[0], P[2]].join('\n\n')
  const conf = (model: string) => ({ model, baseUrl: 'http://x', apiKey: 'k' })
  const setup = (over: Partial<{ find(t: string): Promise<number[]> }> = {}) => {
    const seen: [number | undefined, number][] = []
    const c = new MarkdownCleaner({
      worker: conf('worker'),
      original: { agent: conf('agent'), find: async () => [7], image: async (n) => 'data:page' + n, text: async () => raw, ...over },
      onRescue: (page, fixed) => seen.push([page, fixed])
    })
    return { c, seen }
  }
  const refused = () => Object.assign(new Error('no images'), { status: 400 })

  it('怎么都不过的块带着原页图片交给 Agent 模型，修好就不留疑问', async () => {
    script.worker = [lossy, lossy]
    script.agent = [raw]
    const { c, seen } = setup()
    expect(await c.organize(raw)).toContain('Activation times')
    const call = script.calls.at(-1)!
    expect(call).toMatchObject({ who: 'agent', images: ['data:page7'] })
    expect(call.user).toContain('Activation times tell us')
    expect(c.stats).toMatchObject({ rescued: 1, fallback: 0 })
    expect(c.unresolved).toEqual([])
    expect(seen[0]).toEqual([7, 0])
    expect(seen.at(-1)).toEqual([undefined, 1])
  })

  it('一次就过的块不惊动 Agent 模型', async () => {
    script.worker = [raw]
    const { c } = setup()
    await c.organize(raw)
    expect(script.calls.map((x) => x.who)).toEqual(['worker'])
  })

  it('仍修不好：保留原文，并记下是哪里', async () => {
    script.worker = [lossy, lossy]
    script.agent = [lossy]
    const { c } = setup()
    const out = await c.organize(raw)
    expect(out).toContain('Activation times')
    expect(c.stats).toMatchObject({ rescued: 0, fallback: 1 })
    expect(c.unresolved).toHaveLength(1)
    expect(c.unresolved[0].from).toBe('clean')
    expect(P[1]).toContain(c.unresolved[0].where)
  })

  it('模型不接受图片：改用原页文字，之后不再发图片', async () => {
    script.worker = [lossy, lossy]
    script.agent = [refused(), raw]
    const { c } = setup()
    await c.organize(raw)
    const calls = script.calls.filter((x) => x.who === 'agent')
    expect(calls.map((x) => !!x.images)).toEqual([true, false])
    expect(calls[1].user).toContain('ORIGINAL PAGE TEXT')
    expect(c.stats.rescued).toBe(1)
  })

  it('找不到页、打不开 PDF、密钥失效都不影响整理', async () => {
    for (const find of [async () => [], async () => { throw new Error('boom') }]) {
      script.worker = [lossy, lossy]
      expect(await setup({ find }).c.organize(raw)).toContain('Activation times')
    }
    script.worker = [lossy, lossy]
    script.agent = [Object.assign(new Error('bad key'), { status: 401 })]
    const { c } = setup()
    expect(await c.organize(raw)).toContain('Activation times')
    expect(script.calls.filter((x) => x.who === 'agent')).toHaveLength(1)
  })

  it('取消时立刻停下，不当成重做失败', async () => {
    const stop = new AbortController()
    script.worker = [lossy, lossy]
    const c = new MarkdownCleaner({ worker: conf('worker'), signal: stop.signal, original: { agent: conf('agent'), find: async () => { stop.abort(); throw new Error('aborted') }, image: async () => '', text: async () => '' } })
    await expect(c.organize(raw)).rejects.toThrow('aborted')
  })
})
