// 模拟一个真会看图、会用工具的模型接口，给「测试模型」的测试用。able 随时可改，用来装作不会某一样。
import http from 'node:http'
import { inflateSync } from 'node:zlib'

const FONT = ['01110100011001110101110011000101110', '00100011000010000100001000010001110', '01110100010000100110010001000011111', '11110000010000101110000010000111110', '00010001100101010010111110001000010', '11111100001111000001000011000101110', '00110010001000011110100011000101110', '11111000010001000100010000100001000', '01110100011000101110100011000101110', '01110100011000101111000010001001100']

/** 认出图里的数字：解开 PNG，按 16 像素一格取点。 */
export function readDigits(base64) {
  const png = Buffer.from(base64, 'base64')
  const w = png.readUInt32BE(16)
  const data = []
  for (let at = 8; at < png.length; ) { const n = png.readUInt32BE(at); if (png.toString('latin1', at + 4, at + 8) === 'IDAT') data.push(png.subarray(at + 8, at + 8 + n)); at += n + 12 }
  const px = inflateSync(Buffer.concat(data))
  const dark = (c, r) => (px[(r * 16 + 8) * (w + 1) + 1 + c * 16 + 8] < 128 ? '1' : '0')
  let out = ''
  for (let c = 2; c + 5 <= w / 16; c += 6) out += FONT.indexOf(Array.from({ length: 35 }, (_, i) => dark(c + (i % 5), 2 + Math.floor(i / 5))).join(''))
  return out
}

export async function modelServer(able = {}) {
  const seen = []
  const server = http.createServer((req, res) => {
    let body = ''
    req.on('data', (c) => (body += c))
    req.on('end', async () => {
      const ask = JSON.parse(body)
      seen.push({ key: req.headers.authorization, ask })
      if (able.delay) await new Promise((r) => setTimeout(r, able.delay))
      if (able.deny) { res.writeHead(401, { 'content-type': 'application/json' }); return res.end(JSON.stringify({ error: { message: `Invalid API key ${req.headers.authorization}` } })) }
      const images = ask.messages.flatMap((m) => (Array.isArray(m.content) ? m.content : [])).filter((p) => p.type === 'image_url')
      const text = JSON.stringify(ask.messages)
      const code = images.length && able.image !== false ? readDigits(images.at(-1).image_url.url.split(',')[1]) : '0000'
      if (ask.stream) {
        const call = able.tool !== false && !ask.messages.some((m) => m.role === 'tool') && { index: 0, id: 'call_1', type: 'function', function: { name: 'open_card', arguments: JSON.stringify({ id: /card-\d+/.exec(text)[0] }) } }
        res.writeHead(200, { 'content-type': 'text/event-stream' })
        const send = (choice) => res.write(`data: ${JSON.stringify({ id: 'x', object: 'chat.completion.chunk', created: 0, model: 'm', choices: [{ index: 0, ...choice }] })}\n\n`)
        send({ delta: { role: 'assistant', ...(call ? { tool_calls: [call] } : { content: `卡片上是 ${code}` }) }, finish_reason: null })
        send({ delta: {}, finish_reason: call ? 'tool_calls' : 'stop' })
        return res.end('data: [DONE]\n\n')
      }
      const content = images.length ? code : text.includes('Automation') ? (able.translate ?? '自动化使人均产出提高 $\\Delta y = \\alpha k$，但收益并非人人均享。') : '好'
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ id: 'x', object: 'chat.completion', created: 0, model: 'm', choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content } }] }))
    })
  })
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  return { base: `http://127.0.0.1:${server.address().port}/v1`, seen, able, close: () => { server.closeAllConnections(); server.close() } }
}
