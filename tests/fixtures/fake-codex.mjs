#!/usr/bin/env node
// 假的 Codex：按真的 app-server 那样说话（一行一个 JSON），答什么由 FAKE_CODEX_URL 决定。
import { appendFileSync } from 'node:fs'
import { createInterface } from 'node:readline'
const argv = process.argv.slice(2)
const { FAKE_CODEX_URL: url, FAKE_CODEX_LOG: log, FAKE_CODEX_ACCOUNT: account = 'chatgpt', FAKE_CODEX_OLD: old } = process.env
if (argv[0] === '--version') { console.log('codex-cli 9.9.9'); process.exit() }
const note = (o) => { if (log) appendFileSync(log, JSON.stringify(o) + '\n') }
note({ argv, env: Object.keys(process.env) })
const say = (o) => process.stdout.write(JSON.stringify(o) + '\n')
const window = (usedPercent, windowDurationMins) => ({ usedPercent, windowDurationMins, resetsAt: Math.floor(Date.now() / 1000) + 3600 })
const model = (id, displayName, isDefault = false, hidden = false) => ({ id, model: id, displayName, isDefault, hidden, supportedReasoningEfforts: [{ reasoningEffort: 'low' }, { reasoningEffort: 'high' }] })
const threads = new Map()
const waiting = new Map() // 问出去的工具，等结果
let rpcs = 0
const stops = new Map() // 停下时断开正在等的请求
let n = 0, used = 21
const limits = () => ({ limitId: 'codex', primary: window(used, 300), secondary: window(69, 10080) })
const jobs = {
  initialize: () => ({ userAgent: 'fake' }),
  'account/read': () => ({ account: account === 'chatgpt' ? { type: 'chatgpt', email: 'someone@example.com', planType: 'plus', workspaceName: null } : null, requiresOpenaiAuth: account !== 'own' }),
  'account/rateLimits/read': () => ({ rateLimits: limits() }),
  'model/list': () => ({ data: [model('gpt-top', 'GPT Top', true), model('gpt-small', 'GPT Small'), model('gpt-secret', 'Secret', false, true)], nextCursor: null }),
  'config/read': () => ({ config: { model: 'gpt-small', model_reasoning_effort: 'high' } }),
  'thread/start': (p) => { const id = `t${++n}`; threads.set(id, { ...p, messages: [{ role: 'system', content: p.developerInstructions }] }); return { thread: { id }, model: p.model, ...(old ? {} : { isolatedDynamicTools: true }) } },
  'turn/start': (p) => { setImmediate(answer, p); return { turn: { id: `turn-${p.threadId}` } } },
  'turn/interrupt': (p) => { stops.get(p.threadId)?.abort(); return {} },
  'thread/unsubscribe': (p) => { threads.delete(p.threadId); return {} }
}
async function answer({ threadId, input, effort }) {
  const { messages, ...thread } = threads.get(threadId)
  if (input) messages.push({ role: 'user', content: input })
  const stop = new AbortController()
  stops.set(threadId, stop)
  const a = await fetch(url, { signal: stop.signal, method: 'POST', body: JSON.stringify({ thread, input, effort, messages, tools: thread.dynamicTools, model: thread.model }) }).then((r) => r.json(), () => null)
  if (!a) return
  if (a.die) process.exit(3)
  const send = (method, params) => say({ method, params: { threadId, turnId: `turn-${threadId}`, ...params } })
  const end = (status, error = null) => send('turn/completed', { turn: { id: `turn-${threadId}`, status, error, items: [] } })
  if (a.quota) { used = 100; return end('failed', { message: 'You have hit your usage limit.', codexErrorInfo: 'usageLimitExceeded' }) }
  if (a.error) return end('failed', { message: a.error, codexErrorInfo: a.kind ?? 'other' })
  used = a.used ?? used
  if (!thread.dynamicTools.length) send('item/completed', { item: { type: 'agentMessage', id: 'm0', text: '我先看看', phase: 'commentary' } })
  if (a.text) {
    const id = `m${++n}`
    send('item/started', { item: { type: 'agentMessage', id, text: '', phase: null } })
    send('item/agentMessage/delta', { itemId: id, delta: a.text.slice(0, 2) })
    send('item/completed', { item: { type: 'agentMessage', id, text: a.text, phase: a.calls?.length ? 'commentary' : 'final_answer' } })
    messages.push({ role: 'assistant', content: a.text })
  }
  if (a.calls?.length) {
    const results = await Promise.all(a.calls.map((c, i) => new Promise((done) => setTimeout(() => {
      const id = 1000 + ++rpcs
      waiting.set(id, done)
      say({ id, method: 'item/tool/call', params: { threadId, turnId: `turn-${threadId}`, callId: `call_${process.pid}_${rpcs}`, namespace: null, tool: c.name, arguments: c.args } })
    }, i * (a.late ?? 0)))))
    results.forEach((r) => messages.push({ role: 'tool', content: r.contentItems }))
    send('thread/tokenUsage/updated', { tokenUsage: { last: { inputTokens: 10, cachedInputTokens: 0, outputTokens: 3 } } })
    return answer({ threadId, effort })
  }
  send('thread/tokenUsage/updated', { tokenUsage: { last: { inputTokens: 10, cachedInputTokens: 0, outputTokens: 3 } } })
  say({ method: 'account/rateLimits/updated', params: { rateLimits: limits() } })
  end('completed')
}
for await (const line of createInterface({ input: process.stdin })) {
  const m = JSON.parse(line)
  if (m.id === undefined) continue
  if (!m.method) { waiting.get(m.id)?.(m.result); waiting.delete(m.id); continue }
  note({ method: m.method })
  const job = jobs[m.method]
  say(job ? { id: m.id, result: job(m.params) } : { id: m.id, error: { code: -32601, message: 'no such method' } })
}
process.exit()
