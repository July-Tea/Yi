/**
 * 设置里的「测试」：按真正用它时的走法各试一次，能不能用当场就知道。
 * Agent 模型走两条路：抄录表格那样的整段回复（Llm），和对话、复核那样的流式加工具（streamFor）。
 */
import { crc32, deflateSync } from 'node:zlib'
import { randomInt } from 'node:crypto'
import { normalizeContext } from '@earendil-works/pi-ai/utils/transcript'
import type { AssistantMessage, Context, Message } from '@earendil-works/pi-ai'
import type { ModelCheck, ModelCheckResult, Settings } from '@shared/types'
import { modelOf, streamFor } from './agent/model'
import { Llm, type ModelConf } from './llm'
import { logger, ms, registerSecrets } from './log'
import { agentOf, normalizeModels, workerOf } from './models'
import { reasonOf } from './reason'

const log = logger('model-test')
const TIMEOUT = 90_000

/* ── 一张写着数字的图：每次不一样，看不见图的模型猜不出来 ── */

const DIGITS = ['01110 10001 10011 10101 11001 10001 01110', '00100 01100 00100 00100 00100 00100 01110', '01110 10001 00001 00110 01000 10000 11111', '11110 00001 00001 01110 00001 00001 11110', '00010 00110 01010 10010 11111 00010 00010', '11111 10000 11110 00001 00001 10001 01110', '00110 01000 10000 11110 10001 10001 01110', '11111 00001 00010 00100 01000 01000 01000', '01110 10001 10001 01110 10001 10001 01110', '01110 10001 10001 01111 00001 00010 01100'].map((d) => d.split(' '))
const CELL = 16

/** 白底黑字的 PNG（灰度），返回 base64 */
export function digitsPng(text: string): string {
  const [w, h] = [(text.length * 6 + 3) * CELL, 11 * CELL]
  const rows = Buffer.alloc((w + 1) * h) // 每行开头一个 0：不做滤波
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const [col, row] = [Math.floor(x / CELL) - 2, Math.floor(y / CELL) - 2]
    const ink = col >= 0 && row >= 0 && DIGITS[Number(text[Math.floor(col / 6)])]?.[row]?.[col % 6] === '1'
    rows[y * (w + 1) + 1 + x] = ink ? 0 : 255
  }
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type), data])
    const [size, sum] = [Buffer.alloc(4), Buffer.alloc(4)]
    size.writeUInt32BE(data.length)
    sum.writeUInt32BE(crc32(body))
    return Buffer.concat([size, body, sum])
  }
  const head = Buffer.alloc(13)
  head.writeUInt32BE(w, 0)
  head.writeUInt32BE(h, 4)
  head[8] = 8 // 每点 8 位，其余为 0：灰度、不隔行
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', head), chunk('IDAT', deflateSync(rows)), chunk('IEND', Buffer.alloc(0))]).toString('base64')
}

const fourDigits = () => String(randomInt(1000, 10_000))
const short = (t: string) => { const s = t.replace(/\s+/g, ' ').trim(); return s.length > 60 ? s.slice(0, 60) + '…' : s }
const reads = (reply: string, code: string) => reply.replace(/[\s,，]/g, '').includes(code)

/* ── 各项 ── */

/** 没通过，但接口没报错：说清楚哪里不对 */
class Unfit extends Error {}

const SAMPLE = 'Automation raises output per worker by $\\Delta y = \\alpha k$, but the gains are not shared equally.'

type Job = (conf: ModelConf, signal: AbortSignal, settings: Settings) => Promise<Pick<ModelCheckResult, 'sample'> | void>

const ask = (conf: ModelConf, signal: AbortSignal, system: string, user: string, images?: string[]) =>
  new Llm(conf, { signal, timeoutMs: TIMEOUT, backoffMs: [] }).chat({ system, user, images, maxTokens: 4000, tag: '测试模型' })

const CARD = {
  name: 'open_card',
  description: '打开一张卡片，返回卡片的图片。',
  parameters: { type: 'object', properties: { id: { type: 'string', description: '卡片编号' } }, required: ['id'] }
}

/** 让它打开一张卡片；返回到这一步为止的对话 */
async function openCard(conf: ModelConf, signal: AbortSignal) {
  const id = `card-${fourDigits()}`
  const stream = streamFor(conf)
  signal.addEventListener('abort', () => stream.close(), { once: true })
  const messages: Message[] = [{ role: 'user', content: `用 open_card 打开卡片 ${id}，再告诉我卡片上写的四位数字。`, timestamp: Date.now() }]
  const turn = async (): Promise<AssistantMessage> => {
    const context = normalizeContext({ systemPrompt: '你要用工具完成用户的请求。', messages, tools: [CARD] } as unknown as Context)
    const reply = await stream(modelOf(conf), context, { signal }).result()
    if (reply.stopReason === 'error' || reply.stopReason === 'aborted') throw new Error(reply.errorMessage || '回复中断了')
    messages.push(reply)
    return reply
  }
  const call = (await turn()).content.find((c) => c.type === 'toolCall')
  if (!call) throw new Unfit('模型没有调用工具，只回了文字。')
  if (call.name !== CARD.name || call.arguments?.id !== id) throw new Unfit('模型调用了工具，但参数填错了。')
  return { messages, turn, call, close: () => stream.close() }
}

const JOBS: Record<ModelCheck, Job> = {
  reply: async (conf, signal) => { await ask(conf, signal, '简短回答。', '回复「好」。') },
  image: async (conf, signal) => {
    const code = fourDigits()
    const reply = await ask(conf, signal, '只回答图片里的数字。', '图片里写着哪四位数字？', [`data:image/png;base64,${digitsPng(code)}`])
    if (!reads(reply, code)) throw new Unfit(`图里写的是 ${code}，模型答的是「${short(reply)}」。`)
  },
  tool: async (conf, signal) => { (await openCard(conf, signal)).close() },
  toolImage: async (conf, signal) => {
    const { messages, turn, call, close } = await openCard(conf, signal)
    const code = fourDigits()
    messages.push({ role: 'toolResult', toolCallId: call.id, toolName: call.name, content: [{ type: 'image', data: digitsPng(code), mimeType: 'image/png' }], isError: false, timestamp: Date.now() })
    const reply = (await turn()).content.map((c) => (c.type === 'text' ? c.text : '')).join('')
    close()
    if (!reads(reply, code)) throw new Unfit(`工具给的图里写的是 ${code}，模型答的是「${short(reply) || '（没有文字）'}」。`)
  },
  translate: async (conf, signal, settings) => {
    const reply = await ask(conf, signal, `把用户给的句子翻译成${settings.targetLanguage}。公式原样保留，只输出译文。`, SAMPLE)
    if (!reply.replace(/\s/g, '').includes('\\Deltay=\\alphak')) throw new Unfit(`译文里的公式变了样：「${short(reply)}」`)
    return { sample: { from: SAMPLE, to: reply.slice(0, 600) } }
  }
}

const running = new Map<string, AbortController>()

/** run 是界面给这一次测试起的名字，同一次的几项共用，停的时候一起停。 */
export async function testModel(run: string, value: Settings, check: ModelCheck): Promise<ModelCheckResult> {
  registerSecrets(value.agentKey, value.apiKey) // 还没保存的密钥，出错信息里也不能带出来
  const settings = normalizeModels(value) // 和保存后取用的规则一致
  const conf = check === 'translate' ? workerOf(settings) : agentOf(settings)
  const stop = running.get(run) ?? new AbortController()
  running.set(run, stop)
  const t = performance.now()
  const timer = AbortSignal.timeout(TIMEOUT)
  try {
    const more = await JOBS[check](conf, AbortSignal.any([stop.signal, timer]), settings)
    log.info(`${check} 通过 ${ms(t)}ms`)
    return { ok: true, ms: ms(t), ...more }
  } catch (e) {
    const reason = stop.signal.aborted ? '已停止' : timer.aborted ? `等了 ${TIMEOUT / 1000} 秒还没有回复。` : e instanceof Unfit ? e.message : reasonOf(e)
    log.warn(`${check} 没通过 ${ms(t)}ms${e instanceof Unfit ? '：回复不对' : `：${reason}`}`) // 模型的回答不进日志
    return { ok: false, ms: ms(t), reason }
  }
}

export function stopModelTest(run: string) {
  running.get(run)?.abort()
  running.delete(run)
}
