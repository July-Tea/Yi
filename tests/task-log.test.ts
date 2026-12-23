import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, test, vi } from 'vitest'
import { SessionManager } from '@earendil-works/pi-coding-agent'
import { createTaskRuntimeStore, snapshotState } from '../src/main/agent/vendor/pi-tasks/src/store.js'
import { nextItemId } from '../src/main/agent/vendor/pi-tasks/src/ids.js'
import { extensionFailure, runWorkflow } from '../src/main/agent/workflow'

type Entry = { type: string; customType?: string; data: any }
const at = (n: number) => new Date(Date.UTC(2026, 0, 1) + n * 1000).toISOString()
const event = (n: number, type: string, more: object) => ({ version: 1, id: `e${n}`, type, taskId: 'T1', createdAt: at(n), source: 'tool', ...more })
const evidence = (id: string, summary: string, passed: boolean | 'unknown' = true, supersedes?: string[]) => ({
  id, type: 'review', level: 'static_read', summary, passed, references: ['p1'], ...(supersedes ? { supersedes } : {}),
  quality: { source: 'pdf', reproducible: true, verifier: 'agent', command: 'view', artifactRefs: ['p1'], observedOutput: summary }
})
const created = (steps = 3) => event(0, 'task.created', {
  title: 'Check', objective: 'Check figures', acceptanceCriteria: ['A', 'B'], activate: true,
  planSteps: Array.from({ length: steps }, (_, i) => ({
    text: `Step ${i}`, expectedOutput: 'ok', criterionIds: ['T1-AC1'], evidenceRequired: true, allowedActions: ['read'], decompositionStatus: 'atomic',
    granularityCheck: { isAtomic: true, reason: 'one', canBeDoneInOneAgentAction: true, hasSingleObservableOutput: true, hasSingleVerificationMethod: true, hasNoHiddenSubtasks: true }
  }))
})
const entry = (data: object): Entry => ({ type: 'custom', customType: 'pi-tasks:event', data })
const snapshot = (n: number, state: any) => event(n, 'task.snapshot', { state: snapshotState(state), resume: {}, reason: 'compaction' })

test('停下再继续后重复的证据编号，载入时改好，后面的引用跟着走', () => {
  const store = createTaskRuntimeStore()
  const step = (s: any) => s.tasks.T1.planSteps[0]
  const log = [created(), event(1, 'task.evidence_added', { evidence: evidence('E1', 'first'), criterionIds: ['T1-AC1'], stepIds: ['T1-S1'] }),
    event(2, 'task.evidence_added', { evidence: evidence('E1', 'second', false), criterionIds: ['T1-AC2'], stepIds: [] }),
    event(3, 'task.evidence_added', { evidence: evidence('E2', 'third', true, ['E1']), criterionIds: ['T1-AC2'], stepIds: [] }),
    event(4, 'task.decision_recorded', { decision: { id: 'D1', question: 'q', decision: 'a', decidedBy: 'agent' } }),
    event(5, 'task.decision_recorded', { decision: { id: 'D1', question: 'r', decision: 'b', decidedBy: 'agent' } }),
    event(6, 'task.updated', { stepId: 'T1-S1', stepStatus: 'done', stepEvidenceIds: ['E1'] })].map(entry)
  const result = store.replay(log)
  expect(result.malformedEvents).toEqual([])
  expect(result.repaired).toBe(true)
  const task = result.state.tasks.T1
  expect(task.evidence.map((e: any) => [e.id, e.summary, e.supersedes])).toEqual([['E1', 'first', undefined], ['E2', 'second', undefined], ['E3', 'third', ['E2']]])
  expect(task.decisions.map((d: any) => d.id)).toEqual(['D1', 'D2'])
  expect(step(result.state).evidenceIds).toEqual(['E1', 'E2'])
  // 改好的样子存成快照后，再载入就不用改了，之后的编号按字面理解
  const saved = [...log, entry(snapshot(7, result.state)), entry(event(8, 'task.updated', { stepId: 'T1-S2', stepStatus: 'done', stepEvidenceIds: ['E1'] }))]
  const again = createTaskRuntimeStore().replay(saved)
  expect([again.repaired, again.malformedEvents]).toEqual([false, []])
  expect(again.state.tasks.T1.planSteps[1].evidenceIds).toEqual(['E1'])
})

test('随机穿插记录、停下继续和压缩：编号不重、快照总能存、重新载入后一模一样', () => {
  let seed = 7
  const rnd = (n: number) => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return (seed >> 8) % n }
  for (let round = 0; round < 150; round++) {
    const log: Entry[] = []
    let store = createTaskRuntimeStore()
    const add = (data: any) => store.append(data, (_: string, d: object) => log.push(entry(structuredClone(d))))
    add(created(4))
    let counter = 0 // 旧版本：继续之后从头数
    const old = round % 2 === 0
    for (let n = 1; n < 40; n++) {
      const task = store.getState().tasks.T1
      const open = task.planSteps.find((s: any) => s.status !== 'done')
      const what = rnd(old && n < 20 ? 3 : 6)
      if (what <= 1) {
        const data = event(n, 'task.evidence_added', { evidence: evidence(old && n < 20 ? `E${++counter}` : nextItemId('E', task.evidence), `s${rnd(12)}`, rnd(3) > 0), criterionIds: ['T1-AC1'], stepIds: open ? [open.id] : [] })
        if (old && n < 20) log.push(entry(data)) // 旧版本不拦重复编号
        else add(data)
      } else if (what === 2) { // 停下再继续
        store = createTaskRuntimeStore()
        const r = store.replay(log)
        counter = 0
        expect(r.malformedEvents).toEqual([])
        if (r.repaired) add(snapshot(n, store.getState()))
      } else if (what === 3) add(snapshot(n, store.getState()))
      else if (what === 4) add(event(n, 'task.decision_recorded', { decision: { id: nextItemId('D', task.decisions), question: 'q', decision: 'a', decidedBy: 'agent' } }))
      else if (open?.evidenceIds.length) add(event(n, 'task.updated', { stepId: open.id, stepStatus: 'done', stepEvidenceIds: [open.evidenceIds[0]] }))
      if (old && n === 19) { store = createTaskRuntimeStore(); if (store.replay(log).repaired) add(snapshot(n, store.getState())) }
    }
    const now = store.getState().tasks.T1
    expect(new Set(now.evidence.map((e: any) => e.id)).size).toBe(now.evidence.length)
    const again = createTaskRuntimeStore().replay(log)
    expect(again.malformedEvents).toEqual([])
    expect(again.state.tasks).toEqual(store.getState().tasks)
  }
})

test('扩展报错：备份没存成就继续，别的才停；日志不带原文', () => {
  expect(extensionFailure({ event: 'session_before_compact', error: 'x' })).toBeUndefined()
  expect(extensionFailure({ event: 'turn_end', error: 'secret paper text', stack: 'Error: secret\n    at a (/x/y/z.js:1:2)' })).toBe('Pi 扩展执行出错')
})

const dirs: string[] = []
afterEach(async () => { vi.unstubAllGlobals(); await Promise.all(dirs.splice(0).map((d) => rm(d, { recursive: true, force: true }))) })

test('接着做一份编号重复、对话已经很长的旧任务：真的压缩一次，不再中断', async () => {
  const cwd = await mkdtemp(join(tmpdir(), 'yi-log-test-'))
  dirs.push(cwd)
  await writeFile(join(cwd, 'doc.md'), 'Paper')
  const sessionFile = join(cwd, 'run.jsonl')
  const manager = SessionManager.open(sessionFile, cwd, cwd)
  for (const e of [created(), event(1, 'task.evidence_added', { evidence: evidence('E1', 'first'), criterionIds: ['T1-AC1'], stepIds: ['T1-S1'] }), event(2, 'task.evidence_added', { evidence: evidence('E1', 'second'), criterionIds: ['T1-AC1'], stepIds: ['T1-S1'] })]) manager.appendCustomEntry('pi-tasks:event', e)
  const usage = { input: 5_000_000, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 5_000_001, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } }
  for (let i = 0; i < 6; i++) {
    manager.appendMessage({ role: 'user', content: 'word '.repeat(40_000), timestamp: Date.now() } as never)
    manager.appendMessage({ role: 'assistant', content: [{ type: 'text', text: 'ok' }], api: 'openai-completions', provider: 'yi', model: 'mock', usage, stopReason: 'stop', timestamp: Date.now() } as never)
  }
  const reply = (delta: object, reason: string) => { const c = (d: object, f: string | null) => 'data: ' + JSON.stringify({ id: 't', model: 'mock', choices: [{ index: 0, delta: d, finish_reason: f }] }) + '\n\n'; return new Response(c(delta, null) + c({}, reason) + 'data: [DONE]\n\n', { headers: { 'content-type': 'text/event-stream' } }) }
  vi.stubGlobal('fetch', vi.fn(async (_u: unknown, init?: RequestInit) => JSON.parse(String(init?.body)).tools?.length
    ? reply({ tool_calls: [{ index: 0, id: 'b', type: 'function', function: { name: 'yi_blocked', arguments: '{}' } }] }, 'tool_calls') : reply({ content: 'Summary' }, 'stop')))
  const result = await runWorkflow({ conf: { baseUrl: 'https://mock.invalid/v1', model: 'mock', apiKey: 'fake' }, cwd, sessionFile, system: 'Review', prompt: 'Start', objective: 'Check', mode: 'tasks', readable: ['doc.md'], editable: 'doc.md', tools: [], signal: new AbortController().signal })
  const after = SessionManager.open(sessionFile, cwd, cwd).getBranch()
  expect(after.some((e) => e.type === 'compaction')).toBe(true)
  expect(after.filter((e) => e.type === 'custom' && (e.data as any)?.type === 'task.snapshot').length).toBeGreaterThanOrEqual(2)
  expect(result.stopped).toBe('需要补充资料，任务已挂起') // 是模型自己要求停下，不是扩展出错
}, 20000)
