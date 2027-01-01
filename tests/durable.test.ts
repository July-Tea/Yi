import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, test, vi } from 'vitest'
import type { AgentTool } from '../src/main/agent/run'
import { RETRY } from '../src/main/agent/model'
import { runDurable, type DurableInput } from '../src/main/agent/durable'

const dirs: string[] = []
afterEach(async () => { vi.unstubAllGlobals(); await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true }))) })

const conf = { baseUrl: 'https://mock.invalid/v1', model: 'mock', apiKey: 'fake' }
const say = (delta: object, reason = 'stop') => {
  const chunk = (d: object, finish_reason: string | null) => 'data: ' + JSON.stringify({ id: 't', model: 'mock', choices: [{ index: 0, delta: d, finish_reason }] }) + '\n\n'
  return new Response(chunk(delta, null) + chunk({}, reason) + 'data: [DONE]\n\n', { headers: { 'content-type': 'text/event-stream' } })
}
const call = (name: string) => say({ tool_calls: [{ index: 0, id: 'c1', type: 'function', function: { name, arguments: '{}' } }] }, 'tool_calls')
/** 按顺序回答；'hold' 是一直不回，直到被取消 */
function model(...answers: (Response | 'hold')[]) {
  const asked: { role: string; content: unknown }[][] = []
  vi.stubGlobal('fetch', vi.fn(async (_url: unknown, init?: RequestInit) => {
    asked.push(JSON.parse(String(init?.body)).messages)
    const next = answers.shift() ?? say({ content: '完' })
    if (next !== 'hold') return next
    return new Promise<Response>((_, reject) => init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError'))))
  }))
  return asked
}
const setup = async (more: Partial<DurableInput> = {}) => {
  const dir = await mkdtemp(join(tmpdir(), 'yi-durable-'))
  dirs.push(dir)
  return { conf, store: join(dir, 'x.sqlite'), system: 'S', tools: [], prompt: '问题', ...more }
}
const words = (messages: { content: unknown }[]) => JSON.stringify(messages)
const until = async (test: () => boolean) => { for (let i = 0; i < 200 && !test(); i++) await new Promise((r) => setTimeout(r, 10)); expect(test()).toBe(true) }

test('说过的话存着，下一次接着聊', async () => {
  const input = await setup()
  model(say({ content: '第一答' }))
  expect((await runDurable({ ...input, prompt: '第一问', signal: new AbortController().signal })).reply).toBe('第一答')
  const asked = model(say({ content: '第二答' }))
  expect((await runDurable({ ...input, prompt: '第二问', signal: new AbortController().signal })).reply).toBe('第二答')
  expect(asked[0].map((m) => m.role)).toEqual(['system', 'user', 'assistant', 'user'])
})

test('停在等模型的时候：留着的能接着答，不重复提问', async () => {
  const input = await setup()
  const asked = model('hold')
  const stop = new AbortController()
  const run = runDurable({ ...input, signal: stop.signal, keep: true })
  await until(() => asked.length === 1)
  stop.abort()
  await expect(run).rejects.toThrow()
  const again = model(say({ content: '答完了' }))
  const r = await runDurable({ ...input, resume: '', signal: new AbortController().signal })
  expect(r).toMatchObject({ reply: '答完了' })
  expect(r.stopped).toBeUndefined()
  expect(again[0].filter((m) => m.role === 'user')).toHaveLength(1)
})

test('停在工具里：会改东西的不重做，只看不改的重新看', async () => {
  for (const [name, runs] of [['change', 1], ['read', 2]] as const) {
    let ran = 0
    const tool: AgentTool = { name, label: name, description: name, parameters: { type: 'object', properties: {} }, execute: async (_id, _args, signal) => {
      if (++ran === 1) await new Promise((_, reject) => signal?.addEventListener('abort', () => reject(new Error('aborted'))))
      return { content: [{ type: 'text', text: '看到了' }], details: {} }
    } }
    const input = await setup({ tools: [tool] })
    model(call(name))
    const stop = new AbortController()
    const run = runDurable({ ...input, signal: stop.signal, keep: true })
    await until(() => ran === 1)
    stop.abort()
    await expect(run).rejects.toThrow()
    const asked = model(say({ content: '好了' }))
    expect((await runDurable({ ...input, resume: '', signal: new AbortController().signal })).reply).toBe('好了')
    expect(ran).toBe(runs)
    expect(asked[0].some((m) => m.role === 'tool')).toBe(true)
  }
})

test('真的停掉之后再问，是新的一问', async () => {
  const input = await setup()
  const asked = model('hold')
  const stop = new AbortController()
  const run = runDurable({ ...input, prompt: '不要了', signal: stop.signal })
  await until(() => asked.length === 1)
  stop.abort()
  await expect(run).rejects.toThrow()
  const next = model(say({ content: '新的' }))
  expect((await runDurable({ ...input, prompt: '新问题', signal: new AbortController().signal })).reply).toBe('新的')
  expect(words(next[0].slice(-1))).toContain('新问题')
  expect(next).toHaveLength(1)
})

test('还没来得及开始就断了：从原来的话做起', async () => {
  const input = await setup()
  const asked = model(say({ content: '好' }))
  await runDurable({ ...input, resume: '（补充）', signal: new AbortController().signal })
  expect(words(asked[0])).toContain('问题（补充）')
})

test('接口报错给出原因，再继续时重新要一次', async () => {
  const input = await setup()
  model(new Response('{"error":{"message":"Insufficient Balance"}}', { status: 402, headers: { 'content-type': 'application/json' } }))
  expect((await runDurable({ ...input, signal: new AbortController().signal, keep: true })).stopped).toMatch(/^模型接口出错：402 Insufficient Balance/)
  model(say({ content: '通了' }))
  const r = await runDurable({ ...input, resume: '', signal: new AbortController().signal })
  expect([r.reply, r.stopped]).toEqual(['通了', undefined])
})

test('轮数有上限', async () => {
  const tool: AgentTool = { name: 'look', label: 'look', description: 'look', parameters: { type: 'object', properties: {} }, execute: async () => ({ content: [{ type: 'text', text: 'x' }], details: {} }) }
  const input = await setup({ tools: [tool], store: undefined, maxTurns: 2 })
  model(call('look'), call('look'), call('look'))
  const r = await runDurable({ ...input, signal: new AbortController().signal })
  expect([r.turns, r.toolCalls.look, r.stopped]).toEqual([2, 2, '超过 2 轮'])
})

/** 开了头、说到一半就断线 */
const broken = (text: string) => new Response(new ReadableStream({ start(c) {
  c.enqueue(new TextEncoder().encode('data: ' + JSON.stringify({ id: 't', model: 'mock', choices: [{ index: 0, delta: { content: text }, finish_reason: null }] }) + '\n\n'))
  setTimeout(() => c.error(new Error('terminated: read ECONNRESET')), 5)
} }), { headers: { 'content-type': 'text/event-stream' } })
const busy = () => new Response('{"error":{"message":"overloaded"}}', { status: 503, headers: { 'content-type': 'application/json' } })
const counting = () => { const c = { ran: 0, tool: { name: 'change', label: 'change', description: 'change', parameters: { type: 'object', properties: {} }, execute: async () => { c.ran++; return { content: [{ type: 'text', text: '改好了' }], details: {} } } } as AgentTool }; return c }
const go = (input: DurableInput | Omit<DurableInput, 'signal'>) => runDurable({ signal: new AbortController().signal, ...input })

test('说到一半断线：从断的地方接着要，做过的不重做，也不重复提问', async () => {
  const c = counting()
  const waits: string[] = []
  const input = await setup({ tools: [c.tool], retry: [1, 1, 1, 1, 1], onEvent: (e) => { if (e.type === 'retry') waits.push(`${e.attempt}/${e.max} ${e.reason}`) } })
  const asked = model(call('change'), broken('半截'), say({ content: '答完了' }))
  const r = await go(input)
  expect(r).toMatchObject({ reply: '答完了' })
  expect(r.stopped).toBeUndefined()
  expect(c.ran).toBe(1)
  expect(waits).toEqual([expect.stringMatching(/^1\/5 .*ECONNRESET/)])
  expect(asked[2].filter((m) => m.role === 'user')).toHaveLength(1)
  expect(words(asked[2])).toContain('改好了')
  expect(words(asked[2])).not.toContain('半截')
})

test('最多重试五次；中间做成一步就重新数；密钥不对不重试', async () => {
  const c = counting()
  const input = await setup({ tools: [c.tool], retry: [1, 1, 1, 1, 1] })
  expect((await go({ ...input, ...(model(...Array.from({ length: 9 }, busy)), {}) })).stopped).toContain('overloaded')
  expect(fetch).toHaveBeenCalledTimes(6)
  const next = await setup({ tools: [c.tool], retry: [1, 1, 1, 1, 1] })
  model(...Array.from({ length: 4 }, busy), call('change'), ...Array.from({ length: 4 }, busy), say({ content: '好' }))
  expect(await go(next)).toMatchObject({ reply: '好' })
  expect(c.ran).toBe(1)
  // 总是做成一步又断：不能没完没了
  const rough = await setup({ tools: [c.tool], retry: [1, 1, 1, 1, 1] })
  model(...Array.from({ length: 60 }, (_, k) => (k % 2 ? call('change') : busy())))
  expect((await go(rough)).stopped).toContain('overloaded')
  expect(c.ran).toBe(11)
  model(new Response('{"error":{"message":"Invalid API key"}}', { status: 401, headers: { 'content-type': 'application/json' } }))
  expect((await go(await setup({ retry: [1] }))).stopped).toContain('Invalid API key')
  expect(fetch).toHaveBeenCalledTimes(1)
})

test('太久没有一点动静，当成断线重来；等着重试时可以取消', async () => {
  const stall = RETRY.stall
  RETRY.stall = 60
  try {
    const asked = model('hold', say({ content: '来了' }))
    expect(await go(await setup({ retry: [1] }))).toMatchObject({ reply: '来了' })
    expect(asked).toHaveLength(2)
    const stop = new AbortController()
    model(busy())
    const run = go({ ...await setup({ retry: [60_000], onEvent: (e) => { if (e.type === 'retry') setTimeout(() => stop.abort(), 5) } }), signal: stop.signal })
    await expect(run).rejects.toThrow()
  } finally { RETRY.stall = stall }
})

test('做着的时候插话：做完手头这一步就看到，只送一次；没在跑时抛错，留给下次', async () => {
  let steer: ((text: string) => Promise<void>) | undefined
  const tool: AgentTool = { name: 'read', label: 'read', description: 'read', parameters: { type: 'object', properties: {} }, execute: async () => {
    await steer!('用户说：甲')
    await steer!('用户说：乙')
    return { content: [{ type: 'text', text: '看到了' }], details: {} }
  } }
  const asked = model(call('read'), say({ content: '改好了' }))
  const input = await setup({ tools: [tool] })
  const r = await runDurable({ ...input, signal: new AbortController().signal, onLive: (fn) => { steer = fn } })
  expect(r.reply).toBe('改好了')
  expect(asked).toHaveLength(2)
  expect(words(asked[0])).not.toContain('甲')
  expect(words(asked[1]).split('甲')).toHaveLength(2)
  expect(words(asked[1]).split('乙')).toHaveLength(2)
  await expect(steer!('丙')).rejects.toThrow()
})
