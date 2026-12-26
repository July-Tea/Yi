// 用 Claude Code 当模型：工具照用、对话接得上、中途插话、额度用完停在原处。这里用假的 claude，不花额度。
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { Settings } from '@shared/types'
import type { AgentTool } from '../src/main/agent/run'
import { runDurable, type DurableInput } from '../src/main/agent/durable'
import { RETRY } from '../src/main/agent/model'
import { claudeEnv, claudeStatus, noteLimits, signIn } from '../src/main/claude/cli'
import { onUsage } from '../src/main/quota'
import { Llm } from '../src/main/llm'
import { parseEnv } from '../src/main/local-bin'
import { agentOf, normalizeModels, workerOf } from '../src/main/models'
import { canRetry, needsUser } from '../src/main/reason'

type Body = { messages: { role: string; content: unknown }[]; tools: { name: string }[]; model: string }
type Answer = { text?: string; calls?: { name: string; args: object }[]; quota?: boolean; die?: boolean; used?: number; refuse?: string }
let dir: string, server: Server, answers: Answer[], asked: Body[]
const waits = RETRY.chat
const starts = () => (existsSync(join(dir, 'log')) ? readFileSync(join(dir, 'log'), 'utf8').trim().split('\n').map((l) => JSON.parse(l) as { argv: string[]; env: string[] }) : [])

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'yi-fake-claude-'))
  answers = []; asked = []
  RETRY.chat = [1, 1]
  server = createServer((req, res) => { let b = ''; req.on('data', (d) => (b += d)).on('end', () => { asked.push(JSON.parse(b)); res.end(JSON.stringify(answers.shift() ?? { text: '完' })) }) })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  vi.stubEnv('YI_CLAUDE_BIN', join(__dirname, 'fixtures/fake-claude.mjs'))
  vi.stubEnv('FAKE_CLAUDE_URL', `http://127.0.0.1:${(server.address() as AddressInfo).port}`)
  vi.stubEnv('FAKE_CLAUDE_LOG', join(dir, 'log'))
  vi.stubEnv('ANTHROPIC_API_KEY', 'must-not-pass')
  vi.stubEnv('CLAUDE_CONFIG_DIR', dir) // 不看这台电脑上真的设置
  await signIn(process.env.YI_CLAUDE_BIN!, true)
  noteLimits({ unifiedWindows: { five_hour: { utilization: 0.1 } } })
})
afterEach(() => { RETRY.chat = waits; vi.unstubAllEnvs(); vi.unstubAllGlobals(); server.close(); rmSync(dir, { recursive: true, force: true }) })

const base = { agentBaseUrl: 'https://mock.invalid/v1', agentModel: 'mock', agentKey: 'k', baseUrl: '', model: '', apiKey: '', agentClaude: '', agentCodex: '', workerClaude: '', workerCodex: '' } as Settings
const claude = { ...base, agentClaude: 'opus', workerClaude: 'sonnet' }
const shots: string[] = []
const card: AgentTool = { name: 'open_card', label: '', description: '打开卡片', parameters: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] } as never,
  execute: async (_id, args) => { shots.push((args as { id: string }).id); return { content: [{ type: 'text', text: '卡片 ' + (args as { id: string }).id }, { type: 'image', data: 'QUJD', mimeType: 'image/png' }], details: {} } } }
const input = (more: Partial<DurableInput> = {}): DurableInput => ({ conf: agentOf(claude), store: join(dir, 'x.sqlite'), system: '说明', tools: [card], prompt: '问题', signal: new AbortController().signal, ...more })
const words = (b: { messages: unknown }) => JSON.stringify(b.messages)
/** 接口模型那一边 */
const api = (...list: object[]) => {
  const got: { messages: { role: string; content: unknown }[] }[] = []
  const real = globalThis.fetch
  vi.stubGlobal('fetch', async (url: string | URL | Request, init?: RequestInit) => {
    if (!String(url instanceof Request ? url.url : url).includes('mock.invalid')) return real(url as string, init)
    got.push(JSON.parse(String(init?.body)))
    const delta = list.shift() ?? { content: '接口答完' }
    const chunk = (d: object, finish_reason: string | null) => 'data: ' + JSON.stringify({ id: 't', model: 'mock', choices: [{ index: 0, delta: d, finish_reason }] }) + '\n\n'
    return new Response(chunk(delta, null) + chunk({}, 'tool_calls' in delta ? 'tool_calls' : 'stop') + 'data: [DONE]\n\n', { headers: { 'content-type': 'text/event-stream' } })
  })
  return got
}
const apiCall = (id: string) => ({ tool_calls: [{ index: 0, id: 'c' + id, type: 'function', function: { name: 'open_card', arguments: JSON.stringify({ id }) } }] })

test('几步工具用同一个进程做完，图也传得过去；一步里用几个也行', async () => {
  shots.length = 0
  answers = [{ text: '先看', calls: [{ name: 'open_card', args: { id: 'a' } }, { name: 'open_card', args: { id: 'b' } }] }, { calls: [{ name: 'open_card', args: { id: 'c' } }] }, { text: '看完了' }]
  let typed = ''
  const run = await runDurable(input({ onEvent: (e) => { if (e.type === 'delta' && e.event.type === 'text_delta') typed += e.event.delta } }))
  expect(run).toMatchObject({ reply: '看完了', turns: 3, toolCalls: { open_card: 3 } })
  expect(run.stopped).toBeUndefined()
  expect(typed).toBe('先看看完了')
  expect(shots).toEqual(['a', 'b', 'c'])
  expect(starts()).toHaveLength(1)
  expect(words(asked[1])).toContain('QUJD')
})

test('隔离：不带自带工具、用户设置和 API Key，内容不出现在命令行上', async () => {
  await runDurable(input({ prompt: '论文里的秘密' }))
  const [{ argv, env }] = starts()
  expect(argv.slice(argv.indexOf('--tools'), argv.indexOf('--tools') + 2)).toEqual(['--tools', ''])
  expect(argv.slice(argv.indexOf('--setting-sources'), argv.indexOf('--setting-sources') + 2)).toEqual(['--setting-sources', ''])
  expect(argv).toContain('--strict-mcp-config')
  expect(argv).toContain('--no-session-persistence')
  expect(argv.join(' ')).not.toMatch(/秘密|说明/)
  expect(env).not.toContain('ANTHROPIC_API_KEY')
  expect(claudeEnv('/x/claude').PATH).toMatch(/^\/x:/)
  expect(asked[0].tools.map((t) => t.name)).toEqual(['open_card'])
})

test('说完再开口：重开后带着以前的记录', async () => {
  answers = [{ calls: [{ name: 'open_card', args: { id: 'a' } }] }, { text: '第一答' }]
  await runDurable(input({ prompt: '第一问' }))
  answers = [{ text: '第二答' }]
  expect((await runDurable(input({ prompt: '第二问' }))).reply).toBe('第二答')
  const last = words(asked.at(-1)!)
  for (const part of ['第一问', '第一答', '卡片 a', 'QUJD', '第二问']) expect(last).toContain(part)
})

test('做到一半插话：另起一个带着完整记录接着做，工具不重跑', async () => {
  shots.length = 0
  let steer: ((text: string) => Promise<void>) | undefined
  const tool: AgentTool = { ...card, execute: async (...a) => { await steer!('用户说：改成乙'); return card.execute(...a) } }
  answers = [{ calls: [{ name: 'open_card', args: { id: 'a' } }] }, { text: '改好了' }]
  const run = await runDurable(input({ tools: [tool], onLive: (fn) => { steer = fn } }))
  expect(run).toMatchObject({ reply: '改好了', turns: 2 })
  expect(shots).toEqual(['a'])
  expect(words(asked[1]).split('改成乙')).toHaveLength(2)
  expect(words(asked[1])).toContain('卡片 a')
})

test('额度用完：停在原处，说清楚什么时候恢复；换回接口从那里接着做', async () => {
  answers = [{ calls: [{ name: 'open_card', args: { id: 'a' } }] }, { quota: true }]
  const run = await runDurable(input({ keep: true }))
  expect(run.stopped).toMatch(/Claude Code 的 5 小时额度用完了，.*恢复/)
  expect(needsUser(run.stopped!)).toBe(true)
  expect(canRetry(run.stopped!)).toBe(false)
  expect(asked).toHaveLength(2) // 没有白白重试
  const got = api()
  expect((await runDurable(input({ conf: agentOf(base), resume: '' }))).reply).toBe('接口答完')
  expect(words(got[0])).toContain('卡片 a')
})

test('额度剩不到 10%：清洗、翻译在用时每少 1% 提醒一次，用到底也不提前停', async () => {
  const lows: string[] = []
  let shown = 0
  onUsage(({ limits, low }) => { shown = limits.find((l) => l.name === '每周')!.percent; lows.push(...low.map((l) => `${l.name} ${100 - l.percent}`)) })
  const use = (weekly: number, remind: boolean) => noteLimits({ unifiedWindows: { seven_day: { utilization: weekly / 100, resetsAt: Date.now() / 1000 + 86400 } } }, remind)
  for (const n of [89, 90, 91, 91, 92]) use(n, true)
  expect(lows).toEqual(['每周 9', '每周 8'])
  use(94, false) // 复核在用：只更新显示
  expect([shown, lows.length]).toEqual([94, 2])
  use(94, true); use(3, true); use(91, true)
  expect(lows).toEqual(['每周 9', '每周 8', '每周 6', '每周 9'])
  use(97, true)
  expect((await runDurable(input())).reply).toBe('完')
  expect(agentOf(claude).remind).toBeUndefined()
  expect(workerOf(claude).remind).toBe(true)
  onUsage(() => {})
  use(0, true)
})

test('两组模型各选各的：没填的清洗与翻译跟着 Agent，填了的不受影响', () => {
  const own = { ...base, agentClaude: 'opus', agentModel: '', agentKey: '', model: 'flash', apiKey: 'kw', baseUrl: 'http://w' }
  expect(workerOf(normalizeModels(own))).toEqual({ model: 'flash', apiKey: 'kw', baseUrl: 'http://w' })
  expect(workerOf({ ...base, agentClaude: 'opus' })).toMatchObject({ baseUrl: 'claude-code', model: 'opus' })
  expect(workerOf({ ...base, workerClaude: 'haiku' })).toMatchObject({ baseUrl: 'claude-code', model: 'haiku' })
  expect(agentOf({ ...base, workerClaude: 'haiku' })).toMatchObject({ model: 'mock' })
})

test('中途退出了：另起一个从断的地方接着，工具不重跑', async () => {
  shots.length = 0
  answers = [{ calls: [{ name: 'open_card', args: { id: 'a' } }] }, { die: true }, { text: '接上了' }]
  const run = await runDurable(input())
  expect(run.reply).toBe('接上了')
  expect(shots).toEqual(['a'])
  expect(starts()).toHaveLength(2)
})

test('停止时马上停，不留下进程和临时文件', async () => {
  vi.stubEnv('TMPDIR', dir)
  const stop = new AbortController()
  const slow: AgentTool = { ...card, execute: async () => { setTimeout(() => stop.abort(), 20); await new Promise((r) => setTimeout(r, 200)); return { content: [], details: {} } } }
  answers = [{ calls: [{ name: 'open_card', args: { id: 'a' } }] }]
  await runDurable(input({ tools: [slow], signal: stop.signal, keep: true })).catch(() => {})
  expect(readdirSync(dir).filter((n) => /^yi-claude-/.test(n))).toEqual([])
})

test('整理和翻译也能用，登录与额度看得到，账号信息不带出来', async () => {
  answers = [{ text: ' 译文 ' }]
  expect(await new Llm(workerOf(claude)).chat({ system: 's', user: 'u', images: ['data:image/png;base64,QUJD'] })).toBe('译文')
  expect(words(asked[0])).toContain('QUJD')
  const status = await claudeStatus(true)
  expect(status).toMatchObject({ installed: true, version: '9.9.9', signedIn: true, plan: 'pro', limits: [{ name: '5 小时', percent: 21 }, { name: '每周', percent: 69 }] })
  expect(JSON.stringify(status)).not.toContain('example.com')
  vi.stubEnv('FAKE_CLAUDE_SIGNED', '0')
  expect(await claudeStatus(true)).toMatchObject({ installed: true, signedIn: false, limits: [] })
})

test('接口模型正等着回话时退出，重开后换成 Claude Code：同一句接着答，不重做', async () => {
  shots.length = 0
  api(apiCall('a'))
  const stop = new AbortController()
  const real = globalThis.fetch
  let n = 0
  vi.stubGlobal('fetch', (u: string, i?: RequestInit) => (++n === 2 ? new Promise((_, no) => { i?.signal?.addEventListener('abort', () => no(new Error('aborted'))); setTimeout(() => stop.abort(), 20) }) : real(u, i)))
  await runDurable(input({ conf: { ...agentOf(base), model: 'some-old-model' }, signal: stop.signal, keep: true })).catch(() => {})
  answers = [{ text: '接着答完' }]
  expect(await runDurable(input({ resume: '' }))).toMatchObject({ reply: '接着答完' })
  expect(shots).toEqual(['a'])
  expect(words(asked[0])).toContain('卡片 a')
})

/* ── 用自己配的接口 ── */

const bin = () => process.env.YI_CLAUDE_BIN!

test('接了三方接口：读得到用户设置里的地址，钩子关掉；没有额度，也不提醒', async () => {
  vi.stubEnv('FAKE_CLAUDE_OWN', '1')
  const heard: unknown[] = []
  expect(await claudeStatus(true)).toMatchObject({ installed: true, signedIn: true, own: true, limits: [] })
  onUsage((u) => heard.push(u))
  answers = [{ calls: [{ name: 'open_card', args: { id: 'a' } }] }, { text: '好了' }]
  expect((await runDurable(input({ conf: { baseUrl: 'claude-code', model: 'default', apiKey: 'local', remind: true } }))).reply).toBe('好了')
  const { argv } = starts().at(-1)!
  expect(argv[argv.indexOf('--setting-sources') + 1]).toBe('user')
  expect(argv[argv.indexOf('--settings') + 1]).toContain('"disableAllHooks":true')
  expect(argv[argv.indexOf('--tools') + 1]).toBe('')
  expect(argv).toContain('--strict-mcp-config')
  expect(argv).not.toContain('--model') // 默认：用它自己设的模型
  expect(argv).not.toContain('--safe-mode') // 会把 Yi 的工具也关掉
  expect(heard).toEqual([])
  onUsage(() => {})
})

test('三方接口限流不当成额度用完，等一等接着要；密钥不对就停下', async () => {
  vi.stubEnv('FAKE_CLAUDE_OWN', '1')
  await signIn(bin(), true)
  answers = [{ refuse: 'rate_limit', text: 'busy' }, { text: '好了' }]
  expect((await runDurable(input())).reply).toBe('好了')
  answers = [{ refuse: 'authentication_failed', text: 'bad key' }]
  const run = await runDurable(input({ store: join(dir, 'y.sqlite'), keep: true }))
  expect(run.stopped).toMatch(/接口不认它的密钥/)
  expect(run.stopped).not.toMatch(/额度/)
  expect(needsUser(run.stopped!)).toBe(true)
})

test('登录着订阅又换了地址：看设置里的地址认出来', async () => {
  writeFileSync(join(dir, 'settings.json'), JSON.stringify({ env: { ANTHROPIC_BASE_URL: 'https://api.anthropic.com' } }))
  expect((await signIn(bin(), true)).own).toBe(false)
  writeFileSync(join(dir, 'settings.json'), JSON.stringify({ env: { ANTHROPIC_BASE_URL: 'https://third.example/anthropic', ANTHROPIC_API_KEY: 'k' } }))
  const who = await signIn(bin(), true)
  expect(who.own).toBe(true)
  expect(JSON.stringify(who.args)).not.toContain('third.example')
})

test('环境变量里配的：换了地址、用云厂商的才给它；单有 API Key 不顶掉订阅', () => {
  expect(claudeEnv('/x/claude', { ANTHROPIC_API_KEY: 'k' })).not.toHaveProperty('ANTHROPIC_API_KEY')
  expect(claudeEnv('/x/claude', { ANTHROPIC_API_KEY: 'k', ANTHROPIC_BASE_URL: 'https://api.anthropic.com' })).not.toHaveProperty('ANTHROPIC_API_KEY')
  expect(claudeEnv('/x/claude', { ANTHROPIC_AUTH_TOKEN: 'k', ANTHROPIC_BASE_URL: 'https://third.example', CLAUDECODE: '1', CLAUDE_CODE_SESSION_ID: 'x' })).toMatchObject({ ANTHROPIC_AUTH_TOKEN: 'k', ANTHROPIC_BASE_URL: 'https://third.example' })
  const cloud = claudeEnv('/x/claude', { CLAUDE_CODE_USE_BEDROCK: '1', CLAUDE_CODE_SESSION_ID: 'x' })
  expect(cloud.CLAUDE_CODE_USE_BEDROCK).toBe('1')
  expect(cloud).not.toHaveProperty('CLAUDE_CODE_SESSION_ID')
})

test('从登录 shell 取环境变量：启动脚本打印的东西不混进来，值里可以有换行和等号', () => {
  expect(parseEnv('欢迎\nA=假的\0--yi-env--A=1\0B=x=y\nz\0')).toEqual({ A: '1', B: 'x=y\nz' })
  expect(parseEnv('没跑起来')).toEqual({})
})
