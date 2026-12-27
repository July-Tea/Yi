// 用 Codex 当模型：隔离、几段共用一个进程、工具照用、额度用完停下、停止、旧版不用。这里用假的 codex，不花额度。
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { Settings, TranslateEvent } from '@shared/types'
import type { AgentTool } from '../src/main/agent/run'
import type { DurableInput } from '../src/main/agent/durable'

type Ask = { thread: Record<string, unknown>; input: { type: string; text?: string; url?: string }[]; effort?: string; messages: { role: string; content: unknown }[]; tools: { name: string }[] }
type Answer = { calls?: { name: string; args: object }[]; late?: number; text?: string; quota?: boolean; error?: string; kind?: unknown; die?: boolean; used?: number; wait?: number }
let dir: string, server: Server, asked: Ask[], reply: (a: Ask) => Answer
let settings: Settings
vi.mock('../src/main/doclog', () => ({ docLogger: () => ({ debug() {}, info() {}, warn() {}, error() {} }) }))
vi.mock('../src/main/settings', () => ({ getSettings: async () => settings }))
vi.mock('../src/main/library', () => ({
  docPath: async (id: string, file?: string) => (file ? join(dir, id, file) : join(dir, id)),
  atomicWrite: async (path: string, text: string) => writeFileSync(path, text)
}))

/** 每条测试一套新的模块：进程、额度都从头来 */
const load = async () => {
  vi.resetModules()
  const [codex, stream, durable, agent, llm, models, reason, quota, translator] = await Promise.all([import('../src/main/codex/server'), import('../src/main/codex/stream'), import('../src/main/agent/durable'), import('../src/main/agent/model'), import('../src/main/llm'), import('../src/main/models'), import('../src/main/reason'), import('../src/main/quota'), import('../src/main/translator')])
  return { ...codex, ...stream, ...durable, ...agent, ...llm, ...models, ...reason, ...quota, translator }
}
const lines = () => (existsSync(join(dir, 'log')) ? readFileSync(join(dir, 'log'), 'utf8').trim().split('\n').map((l) => JSON.parse(l) as { argv?: string[]; env?: string[]; method?: string }) : [])
const starts = () => lines().filter((l) => l.argv)
const base = { agentBaseUrl: 'https://mock.invalid/v1', agentModel: 'mock', agentKey: 'k', baseUrl: '', model: '', apiKey: '', agentClaude: '', agentCodex: '', workerClaude: '', workerCodex: 'gpt-small', targetLanguage: '简体中文' } as Settings

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'yi-fake-codex-'))
  asked = []; settings = base; reply = () => ({ text: '完' })
  server = createServer((req, res) => { let b = ''; req.on('data', (d) => (b += d)).on('end', () => { const a = JSON.parse(b) as Ask; asked.push(a); const r = reply(a); setTimeout(() => res.end(JSON.stringify(r)), r.wait ?? 0) }) })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  vi.stubEnv('YI_CODEX_BIN', join(__dirname, 'fixtures/fake-codex.mjs'))
  vi.stubEnv('FAKE_CODEX_URL', `http://127.0.0.1:${(server.address() as AddressInfo).port}`)
  vi.stubEnv('FAKE_CODEX_LOG', join(dir, 'log'))
})
afterEach(() => { vi.unstubAllEnvs(); server.closeAllConnections(); server.close(); rmSync(dir, { recursive: true, force: true, maxRetries: 5 }) })

test('一问一答：要求、内容、图都到了，只取最后的回答；内容不上命令行，不带工具', async () => {
  const { Llm, workerOf, agentOf } = await load()
  reply = () => ({ text: ' 译文 ' })
  const llm = new Llm(workerOf(base))
  expect(await llm.chat({ system: '规矩', user: '论文里的秘密', images: ['data:image/png;base64,QUJD'] })).toBe('译文')
  expect(llm.outputTokens).toBe(3)
  expect(asked[0].thread).toMatchObject({ model: 'gpt-small', ephemeral: true, isolatedDynamicTools: true, dynamicTools: [], environments: [], developerInstructions: '规矩' })
  expect(asked[0].input).toMatchObject([{ type: 'text', text: '论文里的秘密' }, { type: 'image', url: 'data:image/png;base64,QUJD' }])
  expect(asked[0].effort).toBe('low')
  const [{ argv }] = starts()
  expect(argv!.join(' ')).not.toMatch(/秘密|规矩/)
  expect(agentOf(base)).toMatchObject({ model: 'mock' }) // Agent 不受影响
})

test('几段同时翻：共用一个进程，各答各的', async () => {
  const { Llm, workerOf } = await load()
  reply = (a) => ({ text: '答' + a.input[0].text, wait: Math.random() * 30 })
  const llm = new Llm(workerOf(base))
  const got = await Promise.all(['1', '2', '3', '4', '5', '6'].map((user) => llm.chat({ system: 's', user })))
  expect(got).toEqual(['答1', '答2', '答3', '答4', '答5', '答6'])
  expect(starts()).toHaveLength(1)
})

test('中途退出了：另起一个再试', async () => {
  const { Llm, workerOf } = await load()
  reply = () => (asked.length === 1 ? { die: true } : { text: '接上了' })
  expect(await new Llm(workerOf(base), { backoffMs: [1] }).chat({ system: 's', user: 'u' })).toBe('接上了')
  expect(starts()).toHaveLength(2)
})

test('请求本身不对的不重试，临时出错的重试', async () => {
  const { Llm, workerOf } = await load()
  reply = () => ({ error: '{"error":{"message":"nope"}}', kind: 'badRequest' })
  await expect(new Llm(workerOf(base), { backoffMs: [1, 1] }).chat({ system: 's', user: 'u' })).rejects.toThrow('Codex 出错：400 nope')
  expect(asked).toHaveLength(1)
  reply = () => (asked.length === 2 ? { error: 'busy', kind: { httpConnectionFailed: { httpStatusCode: 503 } } } : { text: '好了' })
  expect(await new Llm(workerOf(base), { backoffMs: [1] }).chat({ system: 's', user: 'u' })).toBe('好了')
})

test('旧版没确认隔离：不把内容给它，也不重试', async () => {
  vi.stubEnv('FAKE_CODEX_OLD', '1')
  const { Llm, workerOf } = await load()
  await expect(new Llm(workerOf(base), { backoffMs: [1, 1] }).chat({ system: 's', user: 'u' })).rejects.toThrow('Codex 版本太旧')
  expect(asked).toHaveLength(0)
  expect(lines().filter((l) => l.method === 'thread/start')).toHaveLength(1)
})

test('没装：说清楚，要用户处理', async () => {
  vi.stubEnv('YI_CODEX_BIN', '/nonexistent/codex')
  const { askCodex, workerOf, codexStatus, needsUser } = await load()
  const why = await askCodex(workerOf(base), { system: 's', user: 'u' }).catch((e: Error) => e.message)
  expect(why).toContain('没有找到 Codex')
  expect(needsUser(String(why))).toBe(true)
  expect(await codexStatus(true)).toMatchObject({ installed: false, models: [] })
})

test('停止时马上停，让它也停下', async () => {
  const { askCodex, workerOf } = await load()
  reply = () => ({ text: '晚了', wait: 1000 })
  const stop = new AbortController()
  const t = Date.now()
  const run = askCodex(workerOf(base), { system: 's', user: 'u' }, stop.signal)
  while (!asked.length) await new Promise((r) => setTimeout(r, 10))
  stop.abort(new Error('停'))
  await expect(run).rejects.toThrow('停')
  expect(Date.now() - t).toBeLessThan(900)
  await vi.waitFor(() => expect(lines().map((l) => l.method)).toEqual(expect.arrayContaining(['turn/interrupt', 'thread/unsubscribe'])))
})

test('状态：模型、额度看得到，账号信息不带出来；配了自己的服务，不登录也能用', async () => {
  const { codexStatus } = await load()
  const status = await codexStatus(true)
  expect(status).toMatchObject({ installed: true, version: '9.9.9', signedIn: true, own: false, plan: 'plus', preferred: 'gpt-small', models: [{ id: 'gpt-top', name: 'GPT Top' }, { id: 'gpt-small', name: 'GPT Small' }], limits: [{ name: '5 小时', percent: 21 }, { name: '每周', percent: 69 }] })
  expect(JSON.stringify(status)).not.toContain('example.com')
  vi.stubEnv('FAKE_CODEX_ACCOUNT', 'own')
  expect(await codexStatus(true)).toMatchObject({ signedIn: true, own: true, limits: [] })
  vi.stubEnv('FAKE_CODEX_ACCOUNT', 'none')
  expect(await codexStatus(true)).toMatchObject({ signedIn: false, own: false, limits: [] })
})

/* ── 当 Agent 用 ── */

const shots: string[] = []
const card: AgentTool = { name: 'open_card', label: '', description: '打开卡片', parameters: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] } as never,
  execute: async (_id, args) => { shots.push((args as { id: string }).id); return { content: [{ type: 'text', text: '卡片 ' + (args as { id: string }).id }, { type: 'image', data: 'QUJD', mimeType: 'image/png' }], details: {} } } }
const open = (id: string) => ({ name: 'open_card', args: { id } })
const words = (a: Ask) => JSON.stringify(a.messages)
const agent = async (list: Answer[]) => {
  const m = await load()
  m.RETRY.chat = [1, 1]
  shots.length = 0
  reply = () => list.shift() ?? { text: '完' }
  const conf = m.agentOf({ ...base, agentCodex: 'gpt-top' })
  return { m, run: (more: Partial<DurableInput> = {}) => m.runDurable({ conf, store: join(dir, 'x.sqlite'), system: '说明', tools: [card], prompt: '问题', signal: new AbortController().signal, ...more }) }
}

test('几步工具在同一段对话里做完，图传得过去，一步里用几个也行；思考按用户设的', async () => {
  const { run } = await agent([{ text: '先看', calls: [open('a'), open('b')] }, { calls: [open('c')] }, { text: '看完了' }])
  let typed = ''
  const done = await run({ onEvent: (e) => { if (e.type === 'delta' && e.event.type === 'text_delta') typed += e.event.delta } })
  expect(done).toMatchObject({ reply: '看完了', turns: 3, toolCalls: { open_card: 3 } })
  expect(done.stopped).toBeUndefined()
  expect(typed).toBe('先看看完了')
  expect(shots).toEqual(['a', 'b', 'c'])
  expect(lines().filter((l) => l.method === 'thread/start')).toHaveLength(1)
  expect(words(asked[1])).toContain('data:image/png;base64,QUJD')
  expect(asked[0]).toMatchObject({ effort: 'high', thread: { isolatedDynamicTools: true, environments: [], dynamicTools: [{ type: 'function', name: 'open_card' }] } })
})

test('同一步里晚到的工具算下一步，不丢也不重做', async () => {
  const { run } = await agent([{ calls: [open('a'), open('b')], late: 600 }, { text: '好了' }])
  expect(await run()).toMatchObject({ reply: '好了', toolCalls: { open_card: 2 } })
  expect(shots).toEqual(['a', 'b'])
  expect(lines().filter((l) => l.method === 'thread/start')).toHaveLength(1)
})

test('做到一半插话、中途退出：另起一段带着完整记录接着做，工具不重跑', async () => {
  const { run } = await agent([{ calls: [open('a')] }, { die: true }, { text: '改好了' }])
  let steer: ((text: string) => Promise<void>) | undefined
  const tool: AgentTool = { ...card, execute: async (...a) => { await steer!('用户说：改成乙'); return card.execute(...a) } }
  expect(await run({ tools: [tool], onLive: (fn) => { steer = fn } })).toMatchObject({ reply: '改好了' })
  expect(shots).toEqual(['a'])
  const last = words(asked.at(-1)!)
  expect(last.split('改成乙')).toHaveLength(2)
  expect(last).toContain('卡片 a')
  expect(starts()).toHaveLength(2)
})

test('额度用完停在原处，不重试；接着做时从断的地方来', async () => {
  const { m, run } = await agent([{ calls: [open('a')] }, { quota: true }, { text: '接上了' }])
  const stopped = await run({ keep: true })
  expect(stopped.stopped).toMatch(/Codex 的 5 小时额度用完了，.*恢复/)
  expect(m.needsUser(stopped.stopped!)).toBe(true)
  expect(asked).toHaveLength(2)
  expect((await run({ resume: '' })).reply).toBe('接上了')
  expect(shots).toEqual(['a'])
  expect(words(asked.at(-1)!)).toContain('卡片 a')
})

test('用自己配的服务：没有额度这回事，不提醒', async () => {
  vi.stubEnv('FAKE_CODEX_ACCOUNT', 'own')
  const { m } = await agent([{ text: '译', used: 97 }])
  const heard: unknown[] = []
  m.onUsage((u) => heard.push(u))
  await m.askCodex(m.workerOf(base), { system: 's', user: 'u' })
  await new Promise((r) => setTimeout(r, 50))
  expect(heard).toEqual([])
})

test('Agent 选了 Codex：没单独填的翻译跟着它，填了的不受影响', async () => {
  const m = await load()
  const s = { ...base, agentCodex: 'gpt-top', workerCodex: '' }
  expect(m.agentOf(s)).toEqual({ baseUrl: 'codex', model: 'gpt-top', apiKey: 'local' })
  expect(m.workerOf(s)).toMatchObject({ baseUrl: 'codex', model: 'gpt-top', remind: true })
  expect(m.workerOf(m.normalizeModels({ ...s, agentModel: '', agentKey: '', model: 'flash', apiKey: 'kw', baseUrl: 'http://w' }))).toEqual({ model: 'flash', apiKey: 'kw', baseUrl: 'http://w' })
  expect(m.modelName(m.agentOf(s))).toBe('Codex（gpt-top）')
})

/* ── 正文翻译 ── */

const translate = async (m: Awaited<ReturnType<typeof load>>, paras: number, indices?: number[]) => {
  if (!existsSync(join(dir, 'd'))) { mkdirSync(join(dir, 'd')); writeFileSync(join(dir, 'd', 'a.md'), Array.from({ length: paras }, (_, i) => `Paragraph number ${i} of the paper.`).join('\n\n') + '\n') }
  const events: TranslateEvent[] = []
  await m.translator.start('d', 'a.md', (e) => events.push(e), indices)
  await vi.waitFor(() => expect(events.at(-1)?.type).toBe('end'), 5000)
  return events.at(-1) as Extract<TranslateEvent, { type: 'end' }>
}
const chinese = (a: Ask) => '译文：' + (JSON.parse(a.input[0].text!).source_markdown as string).replace(/[a-z]/gi, '字')

test('正文翻译真的走 Codex，译文落盘；额度少了提醒', async () => {
  const m = await load()
  const lows: string[] = []
  m.onUsage(({ source, low }) => lows.push(...low.map((l) => `${source} ${l.name} ${100 - l.percent}`)))
  reply = (a) => ({ text: chinese(a), used: 93 })
  expect(await translate(m, 5)).toMatchObject({ cancelled: false, failed: 0 })
  expect(asked).toHaveLength(5)
  expect((await m.translator.load('d', 'a.md')).rows.every((r) => r.status === 'done')).toBe(true)
  expect(lows).toEqual(['codex 5 小时 7'])
})

test('额度用完：停下，剩下的留着没译，恢复后接着译', async () => {
  const m = await load()
  reply = (a) => (asked.length > 3 ? { quota: true } : { text: chinese(a) })
  const end = await translate(m, 20)
  expect(end.reason).toMatch(/Codex 的 5 小时额度用完了，.*恢复/)
  expect(asked.length).toBeLessThanOrEqual(6)
  expect(end.failed! + end.left!).toBe(17)
  asked = []; reply = (a) => ({ text: chinese(a) })
  expect(await translate(m, 20)).toMatchObject({ failed: 0 })
  expect(asked).toHaveLength(17)
})
