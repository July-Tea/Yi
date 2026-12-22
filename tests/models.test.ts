import { describe, expect, it } from 'vitest'
import { DEFAULT_BASE_URL, agentOf, normalizeModels, workerOf } from '../src/main/models'

const blank = { agentBaseUrl: '', agentModel: '', agentKey: '', baseUrl: '', model: '', apiKey: '' }
const agent = { agentBaseUrl: 'http://a', agentModel: 'big', agentKey: 'ka' }
const llm = { baseUrl: 'http://w', model: 'small', apiKey: 'kw' }

describe('模型配置', () => {
  it('只配 Agent：清洗和翻译沿用它', () => {
    const s = normalizeModels({ ...blank, ...agent })
    expect(workerOf(s)).toEqual({ baseUrl: 'http://a', model: 'big', apiKey: 'ka' })
    expect(workerOf(s)).toEqual(agentOf(s))
  })
  it('两套都配：各用各的', () => {
    const s = normalizeModels({ ...agent, ...llm })
    expect(agentOf(s)).toEqual({ baseUrl: 'http://a', model: 'big', apiKey: 'ka' })
    expect(workerOf(s)).toEqual({ baseUrl: 'http://w', model: 'small', apiKey: 'kw' })
  })
  it('翻译只换模型名：接口和密钥沿用 Agent', () => {
    expect(workerOf(normalizeModels({ ...blank, ...agent, model: 'small' }))).toEqual({ baseUrl: 'http://a', model: 'small', apiKey: 'ka' })
  })
  it('旧配置只有主模型：搬到 Agent，翻译改为沿用', () => {
    const s = normalizeModels({ ...blank, ...llm })
    expect(s).toEqual({ ...blank, agentBaseUrl: 'http://w', agentModel: 'small', agentKey: 'kw' })
    expect(workerOf(s)).toEqual({ baseUrl: 'http://w', model: 'small', apiKey: 'kw' })
  })
  it('旧配置 Agent 只填了模型名：两边实际用的都不变', () => {
    const s = normalizeModels({ ...blank, ...llm, agentModel: 'big' })
    expect(agentOf(s)).toEqual({ baseUrl: 'http://w', model: 'big', apiKey: 'kw' })
    expect(workerOf(s)).toEqual({ baseUrl: 'http://w', model: 'small', apiKey: 'kw' })
  })
  it('旧版留下的默认地址不算单独配置', () => {
    expect(workerOf(normalizeModels({ ...blank, ...agent, baseUrl: DEFAULT_BASE_URL })).baseUrl).toBe('http://a')
  })
})
