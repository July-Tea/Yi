/** 两套模型配置的取用规则：Agent 模型是主配置，清洗与翻译的模型可选，留空沿用 Agent 的。 */
import type { Settings } from '@shared/types'
import { CLAUDE, CODEX, OWN_MODEL, type ModelConf } from './llm'

export const DEFAULT_BASE_URL = 'https://api.deepseek.com/v1'

type ModelFields = Pick<Settings, 'agentBaseUrl' | 'agentModel' | 'agentKey' | 'baseUrl' | 'model' | 'apiKey'>

/**
 * 兼容旧配置（以前「清洗与翻译」是主配置，Agent 留空沿用它）：
 * Agent 缺的项用翻译模型的补上；补完后翻译模型若没有自己的内容，就清空，表示沿用 Agent。
 */
export function normalizeModels<T extends WithClaude>(s: T): T {
  const out = { ...s }
  // Agent 用 Claude Code、Codex 时，两边各填各的，不能挪：挪走就成了「没填」，翻译会跟着去用它
  const apart = !!(s.agentClaude || s.agentCodex)
  out.agentBaseUrl = s.agentBaseUrl.trim() || (!apart && s.baseUrl.trim()) || DEFAULT_BASE_URL
  out.agentModel = s.agentModel.trim() || (apart ? '' : s.model.trim())
  out.agentKey = s.agentKey.trim() || (apart ? '' : s.apiKey.trim())
  const same = !apart && s.baseUrl.trim() === out.agentBaseUrl && s.model.trim() === out.agentModel && s.apiKey.trim() === out.agentKey
  // 只剩一个接口地址不算单独配置：旧版总会存下默认地址，不能让 Agent 的密钥发到那里去
  const onlyUrl = !s.model.trim() && !s.apiKey.trim()
  if (same || onlyUrl) out.baseUrl = out.model = out.apiKey = ''
  return out
}

type WithClaude = ModelFields & Partial<Pick<Settings, 'agentClaude' | 'agentCodex' | 'workerClaude' | 'workerCodex'>>
const claude = (model: string): ModelConf => ({ baseUrl: CLAUDE, model, apiKey: 'local' })
const codex = (model: string): ModelConf => ({ baseUrl: CODEX, model, apiKey: 'local' })

/** Agent 的活都用它：复核和抄录、对照原页重做、对话、批注回复、学偏好。需支持工具调用和图片输入。 */
export const agentOf = (s: WithClaude): ModelConf => (s.agentCodex ? codex(s.agentCodex) : s.agentClaude ? claude(s.agentClaude) : { model: s.agentModel, baseUrl: s.agentBaseUrl, apiKey: s.agentKey })

/** 清洗、命名、归档与翻译用的模型：各项留空则沿用 Agent 模型；一项都没填，Agent 用什么它就用什么。用 Claude Code、Codex 时额度少了要提醒。 */
export const workerOf = (s: WithClaude): ModelConf => {
  const local = s.workerCodex ? codex(s.workerCodex) : s.workerClaude ? claude(s.workerClaude)
    : (s.agentCodex || s.agentClaude) && !(s.baseUrl.trim() || s.model.trim() || s.apiKey.trim()) ? agentOf(s) : null
  return local ? { ...local, remind: true } : { model: s.model.trim() || s.agentModel, baseUrl: s.baseUrl.trim() || s.agentBaseUrl, apiKey: s.apiKey.trim() || s.agentKey }
}

/** 复核可能用过的几个模型：换过以后，之前抄好的表格还认得 */
export const reviewersOf = (s: WithClaude): ModelConf[] => [agentOf({ ...s, agentClaude: '', agentCodex: '' }), ...['opus', 'sonnet', 'haiku'].map(claude)]
/** 给人看的名字 */
export const modelName = (c: ModelConf) => (c.baseUrl === CODEX ? `Codex（${c.model}）` : c.baseUrl === CLAUDE ? `Claude Code${c.model === OWN_MODEL ? '' : `（${c.model[0].toUpperCase() + c.model.slice(1)}）`}` : c.model)
