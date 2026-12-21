import { beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtemp, mkdir, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { TranslateEvent } from '../src/shared/types'

let root = ''
const seen: string[] = []
const prefs = vi.hoisted(() => ({ text: '' }))

vi.mock('../src/main/doclog', () => ({ docLogger: () => ({ debug() {}, info() {}, warn() {}, error() {} }) }))
vi.mock('../src/main/settings', () => ({ getSettings: async () => ({ apiKey: 'k', baseUrl: 'http://x', model: 'm', targetLanguage: '简体中文' }) }))
vi.mock('../src/main/memory', () => ({ preferencePrompt: async () => prefs.text }))
vi.mock('../src/main/library', () => ({
  docPath: async (id: string, file?: string) => (file ? join(root, id, file) : join(root, id)),
  atomicWrite: async (path: string, text: string) => { const { writeFile } = await import('node:fs/promises'); await writeFile(path, text) }
}))
vi.mock('openai', () => ({
  default: class {
    chat = { completions: { create: async (body: { messages: { content: string }[] }) => (seen.push(body.messages[0].content), { choices: [{ message: { content: '译文：' + body.messages[1].content.length }, finish_reason: 'stop' }], usage: {} }) } }
  }
}))

const translator = await import('../src/main/translator')

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'yi-tp-'))
  await mkdir(join(root, 'd'), { recursive: true })
  await writeFile(join(root, 'd', 'a.md'), 'A single paragraph of the paper.\n')
  seen.length = 0
})

const run = async () => {
  const events: TranslateEvent[] = []
  await translator.start('d', 'a.md', (e) => events.push(e))
  for (let i = 0; i < 200 && !events.some((e) => e.type === 'end'); i++) await new Promise((r) => setTimeout(r, 20))
}

describe('翻译带上用户偏好', () => {
  it('偏好追加在翻译提示词后；没有偏好时提示词里没有这一段', async () => {
    prefs.text = ''
    await run()
    expect(seen).toHaveLength(1)
    expect(seen[0]).not.toContain('个人偏好')
    await mkdir(join(root, 'd'), { recursive: true })
    await writeFile(join(root, 'd', 'a.md'), 'Another single paragraph of the paper.\n')
    prefs.text = '\n\n用户的个人偏好：\n1. 术语 attention 一律译作「注意力」'
    seen.length = 0
    await run()
    expect(seen.at(-1)).toContain('1. 术语 attention 一律译作「注意力」')
    expect(seen.at(-1)).toMatch(/^将用户提供的 Markdown 段落完整翻译为简体中文/)
  })
})
