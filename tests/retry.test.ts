import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, test, vi } from 'vitest'
import { runTurn } from '../src/main/agent/chat-core'
import { RETRY } from '../src/main/agent/model'
import { canRetry, retryWords } from '../src/main/reason'
import { grow, type LiveReply } from '../src/shared/live'

const waits = RETRY.chat
afterEach(() => { vi.unstubAllGlobals(); RETRY.chat = waits })

test('说清为什么在等、等多久、第几次；地址密钥额度不对的不重试', () => {
  expect(retryWords('terminated: read ECONNRESET', 5000, 1, 5)).toBe('连接断了，5 秒后接着做（第 1/5 次重试）')
  expect(retryWords('429 Rate limit reached', 120_000, 4, 5)).toBe('接口限流，2 分钟后接着做（第 4/5 次重试）')
  expect(retryWords('模型太久没有回应', 1, 1, 5)).toContain('模型太久没有回应，1 秒')
  expect(['terminated', '503 overloaded', '429 slow down'].map(canRetry)).toEqual([true, true, true])
  expect(['401 Invalid key', '402 Insufficient Balance', '400 bad', 'certificate altnames'].map(canRetry)).toEqual([false, false, false, false])
  expect([RETRY.chat.length, RETRY.review.length]).toEqual([5, 5])
})

test('对话说到一半断线：半截话收回，重新说的不会接在后面', async () => {
  RETRY.chat = [1]
  const chunk = (delta: object, finish_reason: string | null = null) => 'data: ' + JSON.stringify({ id: 't', model: 'm', choices: [{ index: 0, delta, finish_reason }] }) + '\n\n'
  const head = { headers: { 'content-type': 'text/event-stream' } }
  const answers = [
    new Response(new ReadableStream({ start(c) { c.enqueue(new TextEncoder().encode(chunk({ content: '论文认为' }))); setTimeout(() => c.error(new Error('terminated')), 5) } }), head),
    new Response(chunk({ content: '论文认为就业没有下降。' }) + chunk({}, 'stop') + 'data: [DONE]\n\n', head)
  ]
  vi.stubGlobal('fetch', vi.fn(async () => answers.shift()!))
  const dir = await mkdtemp(join(tmpdir(), 'yi-retry-'))
  try {
    let shown: LiveReply = {}
    const at = { id: 'd', mode: 'ask' as const }
    const r = await runTurn({ dir, conf: { baseUrl: 'https://mock.invalid/v1', model: 'm', apiKey: 'k' }, system: 'S', base: [], editable: false } as unknown as Parameters<typeof runTurn>[0], {
      req: { text: 'Paper', message: '结论是什么' } as Parameters<typeof runTurn>[1]['req'], signal: new AbortController().signal,
      onText: (delta) => { shown = grow(shown, { ...at, type: 'text', delta }) },
      onRetract: () => { shown = grow(shown, { ...at, type: 'retract' }) },
      onActivity: (activity) => { shown = grow(shown, { ...at, type: 'activity', activity }) }
    })
    expect(r.reply).toBe('论文认为就业没有下降。')
    expect(shown.parts!.flatMap((p) => (p.type === 'text' ? [p.text] : []))).toEqual(['论文认为就业没有下降。'])
    expect(shown.parts!.flatMap((p) => (p.type === 'activity' ? p.steps.map((s) => s.label) : []))).toContain('连接断了，1 秒后接着做（第 1/1 次重试）')
  } finally { await rm(dir, { recursive: true, force: true }) }
})
