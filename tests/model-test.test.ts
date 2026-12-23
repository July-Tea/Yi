import { afterEach, beforeEach, expect, it } from 'vitest'
import type { ModelCheck, Settings } from '../src/shared/types'
import { digitsPng, stopModelTest, testModel } from '../src/main/model-test'
// @ts-expect-error 测试用的模拟接口，没有类型
import { modelServer, readDigits } from './model-server.mjs'

let api: Awaited<ReturnType<typeof modelServer>>
beforeEach(async () => { api = await modelServer() })
afterEach(() => api.close())
const settings = (more: Partial<Settings> = {}) => ({ agentBaseUrl: api.base, agentModel: 'agent-m', agentKey: 'sk-agent-unsaved-123', baseUrl: '', model: '', apiKey: '', targetLanguage: '简体中文', ...more }) as Settings
const all = (checks: ModelCheck[], more?: Partial<Settings>) => Promise.all(checks.map((c) => testModel('r', settings(more), c)))

it('图里的数字认得出来', () => {
  for (const code of ['1234', '5678', '9012']) expect(readDigits(digitsPng(code))).toBe(code)
})

it('样样都会的模型四项全过，用的是传进来的密钥', async () => {
  expect((await all(['reply', 'image', 'tool', 'toolImage'])).map((r) => r.ok)).toEqual([true, true, true, true])
  expect(new Set(api.seen.map((s: any) => s.key))).toEqual(new Set(['Bearer sk-agent-unsaved-123']))
})

it('不会看图、不会用工具的分别指出来', async () => {
  api.able.image = false
  const [reply, image, tool, toolImage] = await all(['reply', 'image', 'tool', 'toolImage'])
  expect([reply.ok, image.ok, tool.ok, toolImage.ok]).toEqual([true, false, true, false])
  expect(image.reason).toMatch(/图里写的是 \d{4}，模型答的是「0000」/)
  api.able.tool = false
  expect((await all(['tool']))[0].reason).toContain('没有调用工具')
})

it('接口拒绝时说原因，不带出没保存的密钥', async () => {
  api.able.deny = true
  for (const r of await all(['reply', 'tool'])) {
    expect(r.reason).toContain('Invalid API key')
    expect(r.reason).not.toContain('unsaved-123')
  }
})

it('清洗与翻译：留空沿用 Agent 的，填了用自己的；公式变样算没过', async () => {
  const [r] = await all(['translate'])
  expect(r.sample?.to).toContain('$\\Delta y = \\alpha k$')
  expect(api.seen.at(-1).ask.model).toBe('agent-m')
  await all(['translate'], { model: 'fast-m', apiKey: 'sk-fast' })
  expect(api.seen.at(-1)).toMatchObject({ key: 'Bearer sk-fast', ask: { model: 'fast-m' } })
  api.able.translate = '产出提高 Δy = αk。'
  expect((await all(['translate']))[0].reason).toContain('公式变了样')
})

it('点停止马上停', async () => {
  api.able.delay = 5000
  const t = performance.now()
  const going = all(['reply', 'tool'])
  setTimeout(() => stopModelTest('r'), 100)
  expect((await going).map((r) => r.reason)).toEqual(['已停止', '已停止'])
  expect(performance.now() - t).toBeLessThan(2000)
})
