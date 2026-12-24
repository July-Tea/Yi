import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, test, vi } from 'vitest'
import { runDurable } from '../src/main/agent/durable'
import { RETRY } from '../src/main/agent/model'
import { uncertainTool } from '../src/main/agent/review'
import { runReviewWorkflow, runWorkflow, routeWorkflow, STOP } from '../src/main/agent/workflow'

const dirs: string[] = []
afterEach(async () => {
  vi.unstubAllGlobals()
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

const conf = { baseUrl: 'https://mock.invalid/v1', model: 'mock', apiKey: 'fake' }
function response(delta: object, reason = 'stop') {
  const chunk = (d: object, finish_reason: string | null) => 'data: ' + JSON.stringify({ id: 'test', model: 'mock', choices: [{ index: 0, delta: d, finish_reason }] }) + '\n\n'
  return new Response(chunk(delta, null) + chunk({}, reason) + 'data: [DONE]\n\n', { headers: { 'content-type': 'text/event-stream' } })
}

test('routes using the latest request without including document text', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => response({ content: 'both' })))
  expect(await routeWorkflow(conf, '核对整篇论文', '', false, new AbortController().signal)).toBe('both')
})

test('headless Goal continues and then accepts the real completion tool', async () => {
  const cwd = await mkdtemp(join(tmpdir(), 'yi-pi-test-'))
  dirs.push(cwd)
  await writeFile(join(cwd, 'doc.md'), 'Paper')
  const fetch = vi.fn(async (_url: unknown, _init?: RequestInit) => response({ content: 'First' }))
  let names: string[] = []
  fetch.mockImplementationOnce(async (_url, init) => {
    const body = JSON.parse(String(init?.body))
    names = body.tools.map((tool: { function: { name: string } }) => tool.function.name).sort()
    return response({ content: 'First' })
  })
  fetch.mockImplementationOnce(async () => response({ tool_calls: [{ index: 0, id: 'done', type: 'function', function: { name: 'update_goal', arguments: '{"status":"complete"}' } }] }, 'tool_calls'))
  fetch.mockImplementationOnce(async () => response({ content: 'Done' }))
  vi.stubGlobal('fetch', fetch)
  const result = await runWorkflow({ conf, cwd, store: join(cwd, 'run.sqlite'), system: 'Review', prompt: 'Start', objective: 'Check the paper', mode: 'goal', readable: ['doc.md'], editable: 'doc.md', tools: [], signal: new AbortController().signal })
  expect(names).toEqual(['edit', 'get_goal', 'read', 'update_goal', 'yi_blocked', 'yi_enable_tasks'])
  expect(result.stopped).toBeUndefined()
  expect(result.reply).toBe('Done')
  expect(result.toolCalls.update_goal).toBe(1)
  expect(fetch).toHaveBeenCalledTimes(3)
}, 15000)

function toolCall(name: string, args: object) {
  return response({ tool_calls: [{ index: 0, id: name, type: 'function', function: { name, arguments: JSON.stringify(args) } }] }, 'tool_calls')
}

test('Pi Tasks uses the configured model to assess and persist a plan', async () => {
  const cwd = await mkdtemp(join(tmpdir(), 'yi-pi-test-'))
  dirs.push(cwd)
  await writeFile(join(cwd, 'doc.md'), 'Paper')
  const judgment = <T>(value: T) => ({ value, confidence: 1 })
  const fetch = vi.fn(async () => response({ content: 'Waiting' }))
    .mockImplementationOnce(async () => toolCall('task_plan', { title: 'Review', objective: 'Check the paper', acceptance_criteria: ['Confirm title'], initial_steps: ['Verify title'] }))
    .mockImplementationOnce(async () => toolCall('submit_plan_semantic_assessment', { steps: [{ index: 0, specific: judgment(true), actionCount: judgment('one'), outputCount: judgment('one'), verificationCount: judgment('one'), hiddenSubtasks: judgment(false) }] }))
    .mockImplementationOnce(async () => toolCall('yi_blocked', {}))
  vi.stubGlobal('fetch', fetch)
  const store = join(cwd, 'run.sqlite')
  const result = await runWorkflow({ conf, cwd, store, system: 'Review', prompt: 'Start', objective: 'Check the paper', mode: 'tasks', readable: ['doc.md'], editable: 'doc.md', tools: [], signal: new AbortController().signal })
  expect(result.toolCalls.task_plan).toBe(1)
  const asked = JSON.parse(String((fetch.mock.calls as unknown as [unknown, RequestInit][])[1][1].body))
  expect(asked.tools.map((tool: { function: { name: string } }) => tool.function.name)).toEqual(['submit_plan_semantic_assessment'])
  let saved: string[] = []
  await runDurable({ conf, store, system: 'Review', prompt: '', tools: [], signal: new AbortController().signal, keep: true, ready: async (branch) => { saved = branch.map((entry) => entry.data?.type); return false } })
  expect(saved).toContain('task.created')
  expect(result.stopped).toBe('需要补充资料，任务已挂起')
}, 15000)

/** 复核里的一次运行；goal 是终审那样的强制 Goal */
async function reviewRun(fetch: ReturnType<typeof vi.fn>, goal = false) {
  const cwd = await mkdtemp(join(tmpdir(), 'yi-pi-test-'))
  dirs.push(cwd)
  await writeFile(join(cwd, 'part-01.md'), 'Paper')
  vi.stubGlobal('fetch', fetch)
  const root = join(cwd, '.pi-review')
  // 每次都从同一份原稿开始，和复核编排一样
  const again = async () => (await writeFile(join(cwd, 'part-01.md'), 'Paper'), runReviewWorkflow({ conf, cwd, system: 'Review', prompt: 'Start', goal, readable: ['part-01.md'], editable: 'part-01.md', tools: [], maxTurns: 20, timeoutMs: 60_000, signal: new AbortController().signal }, root, ''))
  return { result: await again(), root, again }
}
const says = (content = 'Looks right') => vi.fn(async (_url: unknown, _init?: RequestInit) => response({ content }))
const offered = (fetch: ReturnType<typeof says>, call: number): string[] => JSON.parse(String(fetch.mock.calls[call][1]!.body)).tools.map((t: { function: { name: string } }) => t.function.name)

test('按需：不定目标也不拆任务，说做完就是做完；断开后再来直接沿用，不重跑', async () => {
  const fetch = says('No change needed')
  const { result, again } = await reviewRun(fetch)
  expect(result).toMatchObject({ reply: 'No change needed', turns: 1 })
  expect(result.stopped).toBeUndefined()
  expect(offered(fetch, 0)).toEqual(expect.arrayContaining(['create_goal', 'yi_enable_tasks']))
  expect(offered(fetch, 0)).not.toContain('update_goal')
  expect(await again()).toMatchObject({ turns: 0, reply: 'No change needed' })
  expect(fetch).toHaveBeenCalledTimes(1)
}, 15000)

test('按需：自己定了目标，就要做到宣布完成才收工', async () => {
  const fetch = says('Done')
  fetch.mockImplementationOnce(async () => toolCall('create_goal', { objective: 'Match the page' }))
  for (let i = 0; i < 4; i++) fetch.mockImplementationOnce(async () => response({ content: 'Still looking' }))
  fetch.mockImplementationOnce(async () => toolCall('update_goal', { status: 'complete' }))
  const { result } = await reviewRun(fetch)
  expect(result.stopped).toBeUndefined()
  expect(result.reply).toBe('Done')
  expect(offered(fetch, 1)).toContain('update_goal')
  expect(result.toolCalls).toEqual({ create_goal: 1, update_goal: 1 })
}, 15000)

test('终审：一开始就有目标；启用了任务却没列计划，也能自己宣布完成', async () => {
  const fetch = says('Done')
  fetch.mockImplementationOnce(async () => toolCall('yi_enable_tasks', {}))
  fetch.mockImplementationOnce(async () => toolCall('update_goal', { status: 'complete' }))
  const { result } = await reviewRun(fetch, true)
  expect(offered(fetch, 0)).toEqual(expect.arrayContaining(['update_goal', 'yi_enable_tasks']))
  expect(offered(fetch, 0)).not.toContain('create_goal')
  expect(offered(fetch, 1)).toContain('task_plan')
  expect(result.stopped).toBeUndefined()
}, 15000)

test('有目标却一直只说话：换人再试，还是没进展才停；副本留在原处，再来时换一段新对话', async () => {
  const fetch = says('Hmm')
  const { result, root, again } = await reviewRun(fetch, true)
  expect(result.stopped).toBe(STOP.stuck)
  expect(fetch).toHaveBeenCalledTimes(18)
  const [kept] = await readdir(root)
  expect(await readdir(join(root, kept))).toEqual(['part-01.md', 'stopped.sqlite'])
  fetch.mockImplementationOnce(async () => toolCall('update_goal', { status: 'complete' }))
  expect((await again()).stopped).toBeUndefined()
}, 15000)

test('回头再看几遍不算卡住；反复做同一件事先提醒，再换人，改好的都在', async () => {
  const fetch = says('Done')
  const look = async () => toolCall('read', { path: 'part-01.md' })
  fetch.mockImplementationOnce(async () => toolCall('edit', { path: 'part-01.md', edits: [{ oldText: 'Paper', newText: 'Fixed paper' }] }))
  for (let i = 0; i < 9; i++) fetch.mockImplementationOnce(look)
  const { result, root } = await reviewRun(fetch)
  expect(result.stopped).toBeUndefined()
  const bodies = fetch.mock.calls.map((c) => String(c[1]!.body))
  expect(bodies[3]).not.toContain('再做也是同样的结果')
  expect(bodies[6]).toContain('再做也是同样的结果')
  expect(bodies.at(-1)).toContain('你是接着做的')
  expect(await readFile(join(root, '..', 'part-01.md'), 'utf8')).toBe('Fixed paper')
}, 15000)

test('密钥失效：对话也留在原处，换好了从断的地方接着做', async () => {
  const fetch = says('Done')
  fetch.mockImplementationOnce(async () => toolCall('edit', { path: 'part-01.md', edits: [{ oldText: 'Paper', newText: 'Fixed paper' }] }))
  fetch.mockImplementationOnce(async () => new Response('{"error":{"message":"invalid api key"}}', { status: 401, headers: { 'content-type': 'application/json' } }))
  const { result, again } = await reviewRun(fetch)
  expect(result.stopped).toContain('401')
  expect(fetch).toHaveBeenCalledTimes(2)
  expect((await again()).stopped).toBeUndefined()
  expect(String(fetch.mock.calls[2][1]!.body)).toContain('Fixed paper')
}, 15000)

test('接口一直不通：半成品留在原处，下次从断的地方接着做', async () => {
  const waits = RETRY.review
  RETRY.review = [1, 1]
  try {
    const down = async () => new Response('{"error":{"message":"overloaded"}}', { status: 503, headers: { 'content-type': 'application/json' } })
    const fetch = says('Done')
    fetch.mockImplementationOnce(async () => toolCall('edit', { path: 'part-01.md', edits: [{ oldText: 'Paper', newText: 'Fixed paper' }] }))
    for (let i = 0; i < 3; i++) fetch.mockImplementationOnce(down)
    const { result, root, again } = await reviewRun(fetch)
    expect(result.stopped).toContain('overloaded')
    expect(fetch).toHaveBeenCalledTimes(4)
    expect(await readdir(root)).toEqual([expect.stringMatching(/^part-01\.md-/)])
    const second = await again()
    expect(second).toMatchObject({ reply: 'Done', turns: 1 })
    expect(second.stopped).toBeUndefined()
    expect(await readFile(join(root, '..', 'part-01.md'), 'utf8')).toBe('Fixed paper')
    expect(String(fetch.mock.calls[4][1]!.body)).toContain('Fixed paper')
  } finally { RETRY.review = waits }
}, 15000)

test('终审换了说法、稿子没变：接着上次的做；记下的疑问断开后也还在', async () => {
  const waits = RETRY.review
  RETRY.review = [1]
  try {
    const down = async () => new Response('{"error":{"message":"overloaded"}}', { status: 503, headers: { 'content-type': 'application/json' } })
    const cwd = await mkdtemp(join(tmpdir(), 'yi-pi-test-'))
    dirs.push(cwd)
    const fetch = says('Done')
    for (const answer of [async () => toolCall('uncertain', { where: 'Paper', question: '对吗' }), down, down, async () => toolCall('update_goal', { status: 'complete' })]) fetch.mockImplementationOnce(answer)
    vi.stubGlobal('fetch', fetch)
    const go = async (prompt: string) => {
      await writeFile(join(cwd, 'full.md'), 'Paper')
      const asked: { where: string; question: string }[] = []
      const result = await runReviewWorkflow({ conf, cwd, system: 'Review', prompt, goal: true, readable: ['full.md'], editable: 'full.md', tools: [uncertainTool(asked)], asked, maxTurns: 20, timeoutMs: 60_000, signal: new AbortController().signal }, join(cwd, '.pi-review'), 'raw')
      return { result, asked }
    }
    const kept = [{ where: 'Paper', question: '对吗' }]
    expect((await go('Start')).result.stopped).toContain('overloaded')
    const second = await go('Start, other hints')
    expect(second.result.stopped).toBeUndefined()
    expect(second.asked).toEqual(kept)
    expect(String(fetch.mock.calls[3][1]!.body)).not.toContain('other hints')
    const calls = fetch.mock.calls.length
    expect(await go('Third')).toMatchObject({ result: { turns: 0 }, asked: kept })
    expect(fetch).toHaveBeenCalledTimes(calls)
  } finally { RETRY.review = waits }
}, 15000)
