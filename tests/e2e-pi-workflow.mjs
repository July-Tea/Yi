import { launch as launchApp } from './launch.mjs'
import { createServer } from 'node:http'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import assert from 'node:assert/strict'

const data = await mkdtemp(join(tmpdir(), 'yi-pi-e2e-'))
const library = join(data, 'lib')
const text = '# Test paper\n\nSynthetic fixture.\n'
let requests = 0
let hold = false
let held = false
const server = createServer(async (req, res) => {
  let body = ''
  for await (const buffer of req) body += buffer
  const input = JSON.parse(body)
  requests++
  if (hold) { held = true; return }
  const goal = input.tools?.some((tool) => tool.function.name === 'update_goal')
  const delta = goal ? { tool_calls: [{ index: 0, id: 'finish', type: 'function', function: { name: 'update_goal', arguments: '{"status":"complete"}' } }] } : { content: '复核完成' }
  const frame = (d, finish_reason) => 'data: ' + JSON.stringify({ id: 'test', model: 'mock', choices: [{ index: 0, delta: d, finish_reason }] }) + '\n\n'
  res.writeHead(200, { 'content-type': 'text/event-stream' })
  res.end(frame(delta, null) + frame({}, goal ? 'tool_calls' : 'stop') + 'data: [DONE]\n\n')
})
let app
try {
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  for (const id of ['resume', 'stop', 'changed']) {
    const folder = join(library, id)
    await mkdir(folder, { recursive: true })
    await writeFile(join(folder, 'test.md'), text)
    await writeFile(join(folder, 'document.json'), JSON.stringify({ title: id, stage: 'ready' }))
  }
  const launch = async () => {
    app = await launchApp(data, { LIBRARY_DIR: library, LLM_API_KEY: 'fake', LLM_MODEL: 'mock', LLM_BASE_URL: 'http://127.0.0.1:' + server.address().port + '/v1', AGENT_API_KEY: 'fake', AGENT_MODEL: 'mock', AGENT_BASE_URL: 'http://127.0.0.1:' + server.address().port + '/v1' })
    const page = await app.firstWindow()
    await page.waitForFunction(() => !!window.yi?.chat)
    return page
  }
  const start = (page, id) => page.evaluate(({ id, text }) => window.yi.chat.send(id, { file: 'test.md', text, message: '/goal 核对测试稿' }), { id, text })
  async function until(test) {
    for (let i = 0; i < 200; i++) {
      if (await test()) return
      await new Promise((resolve) => setTimeout(resolve, 25))
    }
    throw new Error('等待任务状态超时')
  }
  let page = await launch()
  hold = true
  const stopped = start(page, 'stop')
  await until(() => held)
  const stopCount = requests
  await page.evaluate(() => window.yi.chat.cancel('stop'))
  assert.equal((await stopped).stopped, '已停止')
  assert.equal(requests, stopCount)
  for (const id of ['resume', 'changed']) {
    held = false
    void start(page, id).catch(() => {})
    await until(() => held)
  }
  assert.equal(JSON.parse(await readFile(join(library, 'resume', '.chat', 'workflow.json'), 'utf8')).state, 'running')
  await app.close()
  app = undefined
  await writeFile(join(library, 'changed', 'test.md'), text + 'User edit.\n')
  hold = false
  page = await launch()
  assert.equal((await page.evaluate(() => window.yi.chat.recovered('resume'))).result.paused, 'you')
  await new Promise((resolve) => setTimeout(resolve, 500))
  assert.equal(requests, stopCount + 2, '重启后不自己接着跑')
  const resume = (id, text) => page.evaluate(({ id, text }) => window.yi.chat.resume(id, { file: 'test.md', text, message: '/resume' }, true), { id, text })
  assert.equal((await resume('resume', text)).reply, '复核完成')
  assert.equal((await page.evaluate(() => window.yi.chat.recovered('stop'))).result.stopped, '已停止')
  assert.equal((await page.evaluate(() => window.yi.chat.recovered('changed'))).result.paused, 'you')
  const changed = await resume('changed', text + 'User edit.\n')
  assert.equal(changed.reply, '复核完成')
  assert.equal(changed.proposal, undefined, '退出期间改过的稿子不会被旧稿盖掉')
  assert.equal(requests, stopCount + 6)
  console.log('Pi Goal 通过 Electron 停止、恢复及文档版本检查')
} finally {
  await app?.close().catch(() => {})
  server.closeAllConnections()
  await new Promise((resolve) => server.close(resolve))
  await rm(data, { recursive: true, force: true })
}
