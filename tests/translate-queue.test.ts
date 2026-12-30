import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { TranslateEvent } from '../src/shared/types'

let root = ''
const live = { now: 0, peak: 0, calls: 0, delay: 20, failFor: '' as string }

vi.mock('../src/main/doclog', () => ({ docLogger: () => ({ debug() {}, info() {}, warn() {}, error() {} }) }))
vi.mock('../src/main/settings', () => ({ getSettings: async () => ({ apiKey: 'k', baseUrl: 'http://x', model: 'm', targetLanguage: '简体中文' }) }))
vi.mock('../src/main/library', () => ({
  readMeta: async () => ({ stage: 'ready' }),
  docPath: async (id: string, file?: string) => (file ? join(root, id, file) : join(root, id)),
  atomicWrite: async (path: string, text: string) => { const { writeFile } = await import('node:fs/promises'); await writeFile(path, text) }
}))
vi.mock('openai', () => ({
  default: class {
    chat = {
      completions: {
        create: async (body: { messages: { content: string }[] }) => {
          live.calls++
          live.now++
          live.peak = Math.max(live.peak, live.now)
          await new Promise((r) => setTimeout(r, live.delay))
          live.now--
          const source = JSON.parse(body.messages[1].content).source_markdown as string
          if (live.failFor && source.includes(live.failFor)) throw Object.assign(new Error('bad request'), { status: 400 })
          return { choices: [{ message: { content: '译文：' + source.replace(/[a-z]/gi, '字') }, finish_reason: 'stop' }], usage: {} }
        }
      }
    }
  }
}))

const told = vi.hoisted(() => [] as string[])
vi.mock('../src/main/notify', () => ({ notify: (_kind: string, _id: string | undefined, body: string) => void told.push(body) }))

const translator = await import('../src/main/translator')

const paragraphs = (n: number) => Array.from({ length: n }, (_, i) => `Paragraph number ${i} of the paper.`).join('\n\n') + '\n'
async function makeDocs(count: number, paras = 3) {
  const ids: string[] = []
  for (let i = 0; i < count; i++) {
    const id = `doc${i}`
    await mkdir(join(root, id), { recursive: true })
    await writeFile(join(root, id, 'a.md'), paragraphs(paras))
    ids.push(id)
  }
  return ids
}
const settle = async (events: TranslateEvent[], n: number) => { for (let i = 0; i < 400 && events.filter((e) => e.type === 'end').length < n; i++) await new Promise((r) => setTimeout(r, 25)) }

beforeEach(async () => { root = await mkdtemp(join(tmpdir(), 'yi-tq-')); Object.assign(live, { now: 0, peak: 0, calls: 0, delay: 20, failFor: '' }) })
afterEach(() => rm(root, { recursive: true, force: true }))

describe('批量翻译队列', () => {
  it('同时只翻 2 篇（每篇 3 路并发），全部译完，译文落盘', async () => {
    const ids = await makeDocs(5, 6)
    const events: TranslateEvent[] = []
    translator.enqueue(ids.map((id) => ({ id, file: 'a.md' })), (e) => events.push(e))
    expect(ids.every((id) => translator.isTranslating(id))).toBe(true) // 排队中也算在翻译
    await settle(events, 5)
    expect(events.filter((e) => e.type === 'end').map((e) => (e as { id: string }).id).sort()).toEqual(ids)
    expect(live.peak).toBeLessThanOrEqual(6)
    expect(live.calls).toBe(30)
    for (const id of ids) {
      expect(await readFile(join(root, id, 'a_translated.md'), 'utf8')).toContain('译文：')
      expect(translator.isTranslating(id)).toBe(false)
    }
  })
  it('重复提交同一篇：不排两次，也不并发开两个任务', async () => {
    const [id] = await makeDocs(1, 4)
    const events: TranslateEvent[] = []
    const emit = (e: TranslateEvent) => events.push(e)
    translator.enqueue([{ id, file: 'a.md' }, { id, file: 'a.md' }], emit)
    translator.enqueue([{ id, file: 'a.md' }], emit)
    void translator.start(id, 'a.md', emit)
    await settle(events, 1)
    await new Promise((r) => setTimeout(r, 150))
    expect(live.calls).toBe(4)
    expect(events.filter((e) => e.type === 'end')).toHaveLength(1)
  })
  it('排队中的取消：移出队列，不再开工；一批一起停时排队的不会补上', async () => {
    live.delay = 60
    const ids = await makeDocs(4, 3)
    const events: TranslateEvent[] = []
    const emit = (e: TranslateEvent) => events.push(e)
    translator.enqueue(ids.map((id) => ({ id, file: 'a.md' })), emit)
    await new Promise((r) => setTimeout(r, 20))
    translator.cancelMany(ids.map((id) => ({ id, file: 'a.md' })), emit)
    await settle(events, 4)
    await new Promise((r) => setTimeout(r, 200))
    expect(live.calls).toBeLessThanOrEqual(6) // 只有已经发出的请求
    expect(events.filter((e) => e.type === 'end').every((e) => (e as { cancelled: boolean }).cancelled)).toBe(true)
    ids.forEach((id) => expect(translator.isTranslating(id)).toBe(false))
  })
  it('删除文档时 cancelDoc 停掉它的翻译', async () => {
    live.delay = 50
    const [a, b] = await makeDocs(2, 6)
    const events: TranslateEvent[] = []
    translator.enqueue([{ id: a, file: 'a.md' }, { id: b, file: 'a.md' }], (e) => events.push(e))
    await new Promise((r) => setTimeout(r, 20))
    translator.cancelDoc(a, (e) => events.push(e))
    await settle(events, 2)
    expect(events.find((e) => e.type === 'end' && e.id === a)).toMatchObject({ cancelled: true })
    expect(events.find((e) => e.type === 'end' && e.id === b)).toMatchObject({ cancelled: false })
  })
  it('某篇出错不影响其他篇，结束事件带失败段数；没有可译段落的文档也会结束', async () => {
    live.failFor = 'number 1 '
    const ids = await makeDocs(2, 3)
    await mkdir(join(root, 'empty'), { recursive: true })
    await writeFile(join(root, 'empty', 'a.md'), '```py\nx=1\n```\n')
    const events: TranslateEvent[] = []
    translator.enqueue([...ids, 'empty'].map((id) => ({ id, file: 'a.md' })), (e) => events.push(e))
    await settle(events, 3)
    const end = (id: string) => events.find((e) => e.type === 'end' && e.id === id) as Extract<TranslateEvent, { type: 'end' }>
    expect(end('doc0').failed).toBe(1)
    expect(end('doc1').failed).toBe(1)
    expect(end('empty')).toBeTruthy()
    expect(translator.isTranslating('empty')).toBe(false)
  })

  it('一批里最后一篇取消了，前面译完的照样通知，不留到下一批', async () => {
    await new Promise((r) => setTimeout(r, 700)) // 前面几条用例的那一批先结掉
    const [a, b] = await makeDocs(2, 1)
    await writeFile(join(root, b, 'a.md'), paragraphs(30))
    told.length = 0
    const events: TranslateEvent[] = []
    translator.enqueue([a, b].map((id) => ({ id, file: 'a.md' })), (e) => events.push(e))
    await settle(events, 1)
    translator.cancel(b, 'a.md')
    await settle(events, 2)
    await new Promise((r) => setTimeout(r, 700))
    expect(told).toEqual(['翻译完成'])
  })
  it('只补译其中一段，别的没译成的还算着；手动补上的不算', async () => {
    const [id] = await makeDocs(1, 3)
    const status = await import('../src/main/status')
    live.failFor = 'Paragraph'
    const events: TranslateEvent[] = []
    await translator.start(id, 'a.md', (e) => events.push(e))
    await settle(events, 1)
    await status.translated(id, 'a.md', 3)
    live.failFor = ''
    await translator.start(id, 'a.md', (e) => events.push(e), [0])
    await settle(events, 2)
    await status.translated(id, 'a.md', 0)
    expect((await status.statusOf(id))?.text).toBe('2 段没译成')
    await translator.saveRow(id, 'a.md', 1, '手动')
    await status.translated(id, 'a.md')
    expect((await status.statusOf(id))?.text).toBe('1 段没译成')
  })
})
