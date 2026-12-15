import { beforeEach, describe, expect, it, vi } from 'vitest'

// 用脚本化的假模型替换真实客户端：每次 chat 按调用方（worker/supervisor）取出下一条回复。
const script = vi.hoisted(() => ({ worker: [] as (string | Error)[], supervisor: [] as (string | Error)[], calls: [] as { who: string; user: string }[] }))
vi.mock('../src/main/llm', async (orig) => {
  const actual = await orig<typeof import('../src/main/llm')>()
  class FakeLlm {
    constructor(readonly conf: { model: string }) {}
    async chat(input: { user: string }) {
      const who = this.conf.model
      script.calls.push({ who, user: input.user })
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
const make = (supervisor = false) =>
  new MarkdownCleaner({
    worker: { model: 'worker', baseUrl: 'http://x', apiKey: 'k' },
    supervisor: supervisor ? { model: 'supervisor', baseUrl: 'http://x', apiKey: 'k' } : undefined,
    chunkParagraphs: 10
  })

beforeEach(() => {
  script.worker = []
  script.supervisor = []
  script.calls = []
})

describe('清洗 Agent：自检与修复回路', () => {
  it('一次通过：不重试', async () => {
    script.worker = [raw]
    const c = make()
    expect(await c.organize(raw)).toContain('Activation times')
    expect(script.calls).toHaveLength(1)
    expect(c.stats).toMatchObject({ chunks: 1, repaired: 0, escalated: 0, fallback: 0 })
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

  it('小模型两次都丢：交给主管模型', async () => {
    const lossy = [P[0], P[2]].join('\n\n')
    script.worker = [lossy, lossy]
    script.supervisor = [raw]
    const c = make(true)
    expect(await c.organize(raw)).toContain('Activation times')
    expect(c.stats.escalated).toBe(1)
    expect(script.calls.map((x) => x.who)).toEqual(['worker', 'worker', 'supervisor'])
  })

  it('全都救不回来：保留原文，绝不静默丢内容', async () => {
    const lossy = [P[0], P[2]].join('\n\n')
    script.worker = [lossy, lossy]
    script.supervisor = [lossy]
    const c = make(true)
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
