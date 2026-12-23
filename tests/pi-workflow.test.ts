import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, test, vi } from 'vitest'
import { runDurable } from '../src/main/agent/durable'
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

/** 分段复核那样的一次运行 */
async function reviewRun(fetch: ReturnType<typeof vi.fn>) {
  const cwd = await mkdtemp(join(tmpdir(), 'yi-pi-test-'))
  dirs.push(cwd)
  await writeFile(join(cwd, 'part-01.md'), 'Paper')
  vi.stubGlobal('fetch', fetch)
  const root = join(cwd, '.pi-review')
  const result = await runReviewWorkflow({ conf, cwd, system: 'Review', prompt: 'Start', light: true, readable: ['part-01.md'], editable: 'part-01.md', tools: [], maxTurns: 20, timeoutMs: 60_000, signal: new AbortController().signal }, root, '')
  return { result, root }
}

test('分段复核：不改稿、中间只说话几轮，也能自己宣布完成；没有列计划的工具', async () => {
  const fetch = vi.fn(async (_url: unknown, _init?: RequestInit) => response({ content: 'No change needed' }))
  for (let i = 0; i < 4; i++) fetch.mockImplementationOnce(async () => response({ content: 'Looks right' }))
  fetch.mockImplementationOnce(async () => toolCall('update_goal', { status: 'complete' }))
  const { result, root } = await reviewRun(fetch)
  expect(result.stopped).toBeUndefined()
  const first = JSON.parse(String(fetch.mock.calls[0][1]!.body))
  expect(first.tools.map((t: { function: { name: string } }) => t.function.name)).not.toContain('yi_enable_tasks')
  expect(JSON.stringify(first.messages)).not.toContain('yi_enable_tasks')
  expect(await readdir(root)).not.toContain('failed')
}, 15000)

test('一直只说话才算卡住；没跑成的记录挪到 failed，不会被接着用', async () => {
  const fetch = vi.fn(async (_url: unknown, _init?: RequestInit) => response({ content: 'Hmm' }))
  const { result, root } = await reviewRun(fetch)
  expect(result.stopped).toBe(STOP.stuck)
  expect(fetch).toHaveBeenCalledTimes(5)
  expect(await readdir(root)).toEqual(['failed'])
  expect(await readdir(join(root, 'failed', 'part-01.md'))).toContain('session.sqlite')
}, 15000)
