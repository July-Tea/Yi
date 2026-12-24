// 故意捣乱：在随便哪一步用各种原因打断复核，再接着做。每次都要：改好的不丢，看过的不重来，最后做得完。
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { RETRY } from '../src/main/agent/model'
import { reviewWithAgents, type Pending } from '../src/main/agent/review'
import { runReviewWorkflow } from '../src/main/agent/workflow'
import type { ModelConf } from '../src/main/llm'

const PAGES = 14
const WORDS = 'survey household income region policy tenure subsidy cohort migration labour market estimate variance sample interview baseline treatment control outcome welfare housing credit school health transport energy climate harvest'.split(' ')
const para = (p: number, k: number) => `Page ${p} item ${k} ` + Array.from({ length: 60 }, (_, i) => WORDS[(p * 7 + k * 11 + i * (p + k + 1)) % WORDS.length] + (i % 9 ? '' : `${p}x${k}y${i}`)).join(' ') + '.'
/** 每页两处错，只有打开那一页才看得到；第二处分段的人看漏了，要靠复查 */
const page = (p: number, word: string) => [`${word}${p}q ${word === 'WRONG' ? 'MISS' : 'FOUND'}${p}q ${para(p, 0)}`, ...[1, 2, 3].map((k) => para(p, k))]
const doc = '# Title\n\n' + Array.from({ length: PAGES }, (_, i) => page(i + 1, 'WRONG').join('\n\n')).join('\n\n') + '\n'
const done = doc.replaceAll('WRONG', 'RIGHT').replaceAll('MISS', 'FOUND')
const texts = Array.from({ length: PAGES }, (_, i) => page(i + 1, 'RIGHT').join('\n'))

const waits = RETRY.review
let dir: string
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'yi-resume-')); RETRY.review = [1] })
afterEach(() => { RETRY.review = waits; vi.unstubAllGlobals(); rmSync(dir, { recursive: true, force: true }) })

const reply = (delta: object, reason = 'stop') => {
  const chunk = (d: object, finish_reason: string | null) => 'data: ' + JSON.stringify({ id: 't', model: 'm', choices: [{ index: 0, delta: d, finish_reason }] }) + '\n\n'
  return new Response(chunk(delta, null) + chunk({}, reason) + 'data: [DONE]\n\n', { headers: { 'content-type': 'text/event-stream' } })
}
let calls = 0
const use = (name: string, args: object) => reply({ tool_calls: [{ index: 0, id: `c${++calls}`, type: 'function', function: { name, arguments: JSON.stringify(args) } }] }, 'tool_calls')
const fail = (status: number, message: string) => new Response(JSON.stringify({ error: { message } }), { status, headers: { 'content-type': 'application/json' } })
const numbers = (s: string) => s.split('、').flatMap((x) => { const [a, b = a] = x.split(/[–-]/).map(Number); return Array.from({ length: b - a + 1 }, (_, i) => a + i) })

/** 一个老实的模型：没看过的页一页页看，看到错就改，都看完才收工。只凭对话里有的东西做决定。 */
function honest(body: { messages: { role: string; content: unknown }[]; tools: { function: { name: string } }[] }) {
  const said = body.messages.map((m) => ({ role: m.role, text: typeof m.content === 'string' ? m.content : ((m.content as { text?: string }[] | null) ?? []).map((c) => c.text ?? '').join('\n') }))
  const task = said.find((m) => m.role === 'user')!.text
  const file = /(part|look)-\d+\.md/.exec(task)?.[0] ?? 'full.md'
  const looks = said.filter((m) => m.role === 'tool' && m.text.includes('张图是原页第'))
  const last = said.findLast((m) => m.role === 'tool')
  const wrong = last && looks.includes(last) ? [...last.text.matchAll(file.startsWith('part') ? /WRONG\d+q/g : /(WRONG|MISS)\d+q/g)].map((m) => m[0]) : []
  const skip = numbers(/他对照过第 ([\d、–]+) 页/.exec(task)?.[1] ?? '0')
  const mine = !file.startsWith('part') ? [...task.matchAll(/：第 ([\d、–]+) 页/g)].flatMap((m) => numbers(m[1])) : numbers(/你负责原页第 ([\d、]+) 页/.exec(task)?.[1] ?? '0')
  const seen = looks.map((m) => Number(/原页第 (\d+) 页/.exec(m.text)![1]))
  const next = [...new Set(mine)].sort((a, b) => a - b).find((n) => n > 0 && !skip.includes(n) && !seen.includes(n))
  // 一半的时候单独改，一半的时候改完顺手打开下一页
  const edits = [...new Set(wrong)].map((w) => ({ oldText: w, newText: w.replace('WRONG', 'RIGHT').replace('MISS', 'FOUND') }))
  if (edits.length && (!next || next % 2)) return use('edit', { path: file, edits })
  if (next) return use('compare_page', { n: next, ...(edits.length ? { edits } : {}) })
  if (last?.text.includes('Goal') || !body.tools.some((t) => t.function.name === 'update_goal') || said.at(-1)?.text.includes('complete')) return reply({ content: '好了' })
  return use('update_goal', { status: 'complete' })
}

/** 换到 Claude Code 时，以前的来回写成了一条：按标记还原成一条条，好让同一个老实的模型来答 */
function unroll(messages: { role: string; content: unknown }[]) {
  return messages.flatMap((m) => {
    const parts = Array.isArray(m.content) ? (m.content as { type: string; text?: string }[]) : null
    if (m.role !== 'user' || !parts?.[0]?.text?.includes('完整记录')) return [m]
    const out: { role: string; content: { text: string }[] }[] = []
    for (const { text = '' } of parts.slice(1, -1)) {
      if (text === '【用户】') out.push({ role: 'user', content: [] })
      else if (/^【\S+ 的结果/.test(text)) out.push({ role: 'tool', content: [] })
      else if (/^【你/.test(text)) out.push({ role: 'assistant', content: [{ text }] })
      else out.at(-1)?.content.push({ text })
    }
    return out
  })
}

/** 照应用里的样子存：稿子、没做完的记录、终审前的进度 */
class Desk {
  text = doc
  pending: Pending | undefined
  looked: Record<string, number> = {}
  onDraft?: (now: () => Promise<string>) => void
  conf: ModelConf = { model: 'm', baseUrl: 'https://mock.invalid/v1', apiKey: 'k' }
  run(signal: AbortSignal) {
    const root = join(dir, '.pi-review'), point = join(root, 'final.json')
    return reviewWithAgents(this.text, {
      conf: this.conf, raw: doc, witness: texts.join('\n'), pageTexts: texts, signal, strictCompletion: true, workdir: join(dir, '.agent'),
      pdf: { pages: PAGES, text: async (n) => texts[n - 1], image: async (n) => { this.looked[n] = (this.looked[n] ?? 0) + 1; return 'data:image/jpeg;base64,AAAA' } },
      render: async () => ['data:image/jpeg;base64,BBBB'],
      resume: this.pending,
      onDraft: this.onDraft,
      checkpoint: { load: async () => (existsSync(point) ? JSON.parse(readFileSync(point, 'utf8')) : undefined), save: async (p) => writeFileSync(point, JSON.stringify(p)) },
      run: (input) => runReviewWorkflow(input, root, doc)
    }).then((r) => { this.text = r.markdown; this.pending = r.pending ? JSON.parse(JSON.stringify(r.pending)) : undefined; return r })
  }
}
const right = (s: string) => new Set(s.match(/(RIGHT|FOUND)\d+q/g) ?? [])

describe('复核停在哪都接得上', () => {
  it('没人捣乱：一遍做完', async () => {
    vi.stubGlobal('fetch', vi.fn(async (_u: unknown, init: RequestInit) => honest(JSON.parse(String(init.body)))))
    const desk = new Desk()
    const r = await desk.run(new AbortController().signal)
    expect(r.pending).toBeNull()
    expect(desk.text).toBe(done)
    // 复查分给几个人同时看，看完就不再由终审重看
    expect(r.agents.filter((a) => a.name.startsWith('look-')).length).toBeGreaterThan(1)
    expect(Object.values(desk.looked).reduce((a, b) => a + b, 0)).toBeLessThanOrEqual(PAGES * 2 + 6)
  }, 20_000)

  it('随时取现在的稿子：每一刻都是完整的全文，改好的只多不少', async () => {
    let now = async () => doc
    const plain = (t: string) => t.replace(/(WRONG|RIGHT|MISS|FOUND)(?=\d+q)/g, '#')
    let best = 0
    let odd = ''
    const stages = new Set<number>()
    vi.stubGlobal('fetch', vi.fn(async (_u: unknown, init: RequestInit) => {
      const floor = best // 几个 Agent 同时在问：只和开始取之前的比
      const text = await now()
      const good = right(text).size
      if (plain(text) !== plain(doc)) odd ||= text
      if (good < floor) odd ||= `少了 ${floor - good} 处`
      best = Math.max(best, good); stages.add(good)
      return honest(JSON.parse(String(init.body)))
    }))
    const desk = new Desk()
    desk.onDraft = (get) => { now = get }
    await desk.run(new AbortController().signal)
    expect(odd).toBe('')
    expect(stages.size).toBeGreaterThan(8) // 一处处多起来，不是做完一段才变
    expect(await now()).toBe(done)
  }, 20_000)

  it.each(Array.from({ length: 12 }, (_, i) => i + 1))('随机打断 %i', async (seed) => {
    let state = seed * 7919
    const random = () => ((state = (state * 48271) % 2147483647) / 2147483647)
    let quit = () => {}
    let trouble = 0
    const loops = new Map<string, number>()
    vi.stubGlobal('fetch', vi.fn(async (_u: unknown, init: RequestInit) => {
      const body = JSON.parse(String(init.body))
      const who = JSON.stringify(body.messages[1]).slice(0, 400)
      const left = loops.get(who) ?? 0
      if (left) { loops.set(who, left - 1); return use('read', { path: /(part|look)-\d+\.md/.exec(who)?.[0] ?? 'full.md' }) }
      if (trouble < 25) {
        const dice = random()
        if (dice < 0.22) trouble++
        if (dice < 0.06) return fail(503, 'overloaded')
        if (dice < 0.09) return fail(400, 'context length exceeded')
        if (dice < 0.11) return fail(401, 'invalid api key')
        if (dice < 0.17) { loops.set(who, 14); return use('yi_blocked', {}) }
        if (dice < 0.22) { quit(); return fail(503, 'gone') }
      }
      return honest(body)
    }))
    const desk = new Desk()
    let rounds = 0
    let kept = right(desk.text)
    do {
      if (++rounds > 60) throw new Error('做不完')
      const stop = new AbortController()
      quit = () => stop.abort()
      await desk.run(stop.signal).catch((e) => { if (!stop.signal.aborted) throw e })
      const now = right(desk.text)
      expect([...kept].filter((w) => !now.has(w))).toEqual([]) // 改好的一处都不丢
      kept = now
    } while (desk.pending || desk.text !== done && rounds < 60)
    expect(desk.text).toBe(done)
    // 分段、终审各看一遍，再加上每次被打断时正在看的那一页（几个 Agent 同时在看）
    const looks = Object.values(desk.looked).reduce((a, b) => a + b, 0)
    expect(looks).toBeLessThanOrEqual(PAGES * 2 + trouble * 5)
    expect(trouble).toBeGreaterThan(0)
  }, 60_000)

  // 一趟里只用开工时那个；额度用完、进程退出、整个应用退出后，下一趟可能换成另一个
  it.each([1, 2, 3, 4])('停下后换个模型接着做 %i', async (seed) => {
    let state = seed * 6151
    const random = () => ((state = (state * 48271) % 2147483647) / 2147483647)
    const api: ModelConf = { model: 'm', baseUrl: 'https://mock.invalid/v1', apiKey: 'k' }
    const local: ModelConf = { model: 'opus', baseUrl: 'claude-code', apiKey: 'local' }
    let using = local, trouble = 0, viaClaude = 0, crossed = 0, began = 0
    const born = new WeakMap<object, number>()
    let quit = () => {}
    const server = createServer((req, res) => {
      let b = ''
      req.on('data', (d) => (b += d)).on('end', async () => {
        viaClaude++
        // 上一趟被打断时已经在路上的不算
        if (using !== local && born.get(req.socket)! > began) crossed++
        if (trouble < 8 && viaClaude > 6 && (viaClaude === 7 || random() < 0.08)) {
          trouble++
          const dice = random()
          if (dice < 0.3) { return res.end(JSON.stringify({ quota: true })) }
          if (dice < 0.7) return res.end(JSON.stringify({ die: true }))
          quit()
        }
        const body = JSON.parse(b) as { messages: { role: string; content: unknown }[]; tools: { name: string }[] }
        const said = await honest({ messages: unroll(body.messages), tools: body.tools.map((t) => ({ function: { name: t.name } })) }).text()
        const delta = JSON.parse(said.split('\n')[0].slice(6)).choices[0].delta
        const call = delta.tool_calls?.[0].function
        res.end(JSON.stringify(call ? { calls: [{ name: call.name, args: JSON.parse(call.arguments) }] } : { text: delta.content }))
      })
    })
    server.on('connection', (socket) => born.set(socket, performance.now()))
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
    vi.stubEnv('YI_CLAUDE_BIN', join(__dirname, 'fixtures/fake-claude.mjs'))
    vi.stubEnv('FAKE_CLAUDE_URL', `http://127.0.0.1:${(server.address() as AddressInfo).port}`)
    vi.stubGlobal('fetch', vi.fn(async (_u: unknown, init: RequestInit) => { if (using !== api) crossed++; return honest(JSON.parse(String(init.body))) }))
    const desk = new Desk()
    try {
      for (let rounds = 0; rounds === 0 || desk.pending || desk.text !== done; rounds++) {
        if (rounds > 40) throw new Error('做不完')
        const stop = new AbortController()
        quit = () => stop.abort()
        began = performance.now()
        desk.conf = using // 开工时定下，这一趟里不换
        await desk.run(stop.signal).catch((e) => { if (!stop.signal.aborted) throw e })
        using = random() < 0.5 ? api : local
      }
    } finally { server.close(); vi.unstubAllEnvs() }
    expect(desk.text).toBe(done)
    expect(crossed).toBe(0)
    expect(trouble).toBeGreaterThan(0)
    expect(viaClaude).toBeGreaterThan(5)
    // 只有被打断时正在看的那几页要再看一次
    expect(Object.values(desk.looked).reduce((a, b) => a + b, 0)).toBeLessThanOrEqual(PAGES * 2 + trouble * 5 + 6)
  }, 90_000)

  it('没做完的段落后来被改得认不出：不整篇重来，把那几页交给终审', async () => {
    vi.stubGlobal('fetch', vi.fn(async (_u: unknown, init: RequestInit) => honest(JSON.parse(String(init.body)))))
    const desk = new Desk()
    desk.pending = { total: 9, parts: [{ n: 2, text: 'Something entirely different that nobody can find in the paper any more today.', pages: [4, 5], seen: [5] }], final: false }
    const r = await desk.run(new AbortController().signal)
    expect(r.agents.map((a) => a.name)).toEqual(['full.md'])
    expect(Object.keys(desk.looked)).toEqual(['4']) // 第 5 页上次看过了
    expect(r.pending).toBeNull()
  }, 20_000)
})
