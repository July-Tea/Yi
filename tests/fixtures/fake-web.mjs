// 假的搜索进程：按 MCP 的样子说话，不联网。把收到的参数和环境变量名写进 HOME/asked.jsonl。
import { appendFileSync } from 'node:fs'
import { createInterface } from 'node:readline'
const say = (id, result) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, result }) + '\n')
for await (const line of createInterface({ input: process.stdin })) {
  const m = JSON.parse(line)
  if (m.method === 'initialize') say(m.id, { protocolVersion: m.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'fake', version: '1' } })
  if (m.method !== 'tools/call') continue
  const { name, arguments: args } = m.params
  appendFileSync(process.env.HOME + '/asked.jsonl', JSON.stringify({ name, args, env: Object.keys(process.env) }) + '\n')
  await new Promise((r) => setTimeout(r, 700))
  if (args.queries?.[0] === 'broken') say(m.id, { isError: true, content: [{ type: 'text', text: 'All providers failed' }] })
  else say(m.id, { content: [{ type: 'text', text: name === 'web_search' ? '**Provider:** exa\n\nLater work disputes the speed claim.\nSource: A later study (https://example.org/later)' : '# A later study\n\nFull text here.' }] })
}
