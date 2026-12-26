#!/usr/bin/env node
// 假的 Claude Code：按真的那样说话（stream-json + MCP），答什么由 FAKE_CLAUDE_URL 决定。
import { appendFileSync, readFileSync } from 'node:fs'
import { createInterface } from 'node:readline'
const argv = process.argv.slice(2)
const after = (name) => { const i = argv.indexOf(name); return i < 0 ? '' : argv[i + 1] }
const say = (o) => process.stdout.write(JSON.stringify(o) + '\n')
const { FAKE_CLAUDE_URL: url, FAKE_CLAUDE_LOG: log, FAKE_CLAUDE_SIGNED: signed = '1', FAKE_CLAUDE_OWN: own } = process.env
if (argv[0] === '--version') { console.log('9.9.9 (Claude Code)'); process.exit() }
if (argv[0] === 'auth' && own) { console.log(JSON.stringify({ loggedIn: true, authMethod: 'oauth_token' })); process.exit() }
if (argv[0] === 'auth') { console.log(JSON.stringify({ loggedIn: signed === '1', email: 'someone@example.com', subscriptionType: 'pro' })); process.exit(signed === '1' ? 0 : 1) }
if (argv.at(-1) === '/usage') { console.error('Error: Input must be provided'); process.exit(1) } // 真的会被 --tools 吞掉
if (argv[1] === '/usage') {
  say({ type: 'result', usage_report: { rate_limits: { limits: [{ kind: 'session', percent: 21, resets_at: new Date(Date.now() + 3600e3).toISOString() }, { kind: 'weekly_all', percent: 69, resets_at: new Date(Date.now() + 4 * 86400e3).toISOString() }] } } })
  process.exit()
}
if (log) appendFileSync(log, JSON.stringify({ argv, env: Object.keys(process.env) }) + '\n')
const system = readFileSync(after('--system-prompt-file'), 'utf8')
const mcp = after('--mcp-config') ? JSON.parse(readFileSync(after('--mcp-config'), 'utf8')).mcpServers.yi : null
let rpcs = 0
const rpc = async (method, params) => (await (await fetch(mcp.url, { method: 'POST', headers: { 'content-type': 'application/json', ...mcp.headers }, body: JSON.stringify({ jsonrpc: '2.0', id: ++rpcs, method, params }) })).json()).result
let tools = []
const messages = [{ role: 'system', content: system }]
let n = 0
const step = async () => {
  const answer = await (await fetch(url, { method: 'POST', body: JSON.stringify({ messages, tools, model: after('--model') }) })).json()
  if (answer.quota) {
    say({ type: 'rate_limit_event', rate_limit_info: { status: 'rejected', unifiedWindows: { five_hour: { utilization: 1, resetsAt: Date.now() / 1000 + 3600 } } } })
    return say({ type: 'result', subtype: 'success', is_error: true, result: 'limit reached' })
  }
  if (answer.refuse) { say({ type: 'assistant', error: answer.refuse }); return say({ type: 'result', subtype: 'success', is_error: true, result: answer.text }) }
  if (answer.die) process.exit(3)
  const id = `msg_${process.pid}_${++n}`
  const event = (e) => say({ type: 'stream_event', event: e })
  if (!own) say({ type: 'rate_limit_event', rate_limit_info: { status: 'allowed', unifiedWindows: { five_hour: { utilization: answer.used ?? 0.1, resetsAt: Date.now() / 1000 + 3600 } } } })
  event({ type: 'message_start', message: { id, model: 'fake', usage: { input_tokens: 1, output_tokens: 1 } } })
  const calls = (answer.calls ?? []).map((c, i) => ({ ...c, id: `toolu_${process.pid}_${n}_${i}` }))
  if (answer.text) {
    event({ type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } })
    event({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: answer.text } })
    event({ type: 'content_block_stop', index: 0 })
  }
  calls.forEach((c, i) => {
    const index = i + (answer.text ? 1 : 0), json = JSON.stringify(c.args)
    event({ type: 'content_block_start', index, content_block: { type: 'tool_use', id: c.id, name: 'mcp__yi__' + c.name, input: {} } })
    for (const part of [json.slice(0, 5), json.slice(5)]) event({ type: 'content_block_delta', index, delta: { type: 'input_json_delta', partial_json: part } })
    event({ type: 'content_block_stop', index })
  })
  event({ type: 'message_delta', delta: { stop_reason: calls.length ? 'tool_use' : 'end_turn' }, usage: { output_tokens: 5 } })
  event({ type: 'message_stop' })
  messages.push({ role: 'assistant', content: answer.text ?? null })
  if (!calls.length) return say({ type: 'result', subtype: 'success', is_error: false, result: answer.text })
  const results = await Promise.all(calls.map((c) => rpc('tools/call', { name: c.name, arguments: c.args, _meta: { 'claudecode/toolUseId': c.id } })))
  results.forEach((r) => messages.push({ role: 'tool', content: r.content }))
  await step()
}
if (mcp) { await rpc('initialize', { protocolVersion: '2025-11-25' }); tools = (await rpc('tools/list', {})).tools }
for await (const line of createInterface({ input: process.stdin })) { messages.push({ role: 'user', content: JSON.parse(line).message.content }); await step() }
