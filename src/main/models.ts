/** 两套模型配置的取用规则：Agent 模型是主配置，清洗与翻译的模型可选，留空沿用 Agent 的。 */
import type { Settings } from '@shared/types'
import type { ModelConf } from './llm'

export const DEFAULT_BASE_URL = 'https://api.deepseek.com/v1'

type ModelFields = Pick<Settings, 'agentBaseUrl' | 'agentModel' | 'agentKey' | 'baseUrl' | 'model' | 'apiKey'>

/**
 * 兼容旧配置（以前「清洗与翻译」是主配置，Agent 留空沿用它）：
 * Agent 缺的项用翻译模型的补上；补完后翻译模型若没有自己的内容，就清空，表示沿用 Agent。
 */
export function normalizeModels<T extends ModelFields>(s: T): T {
  const out = { ...s }
  out.agentBaseUrl = s.agentBaseUrl.trim() || s.baseUrl.trim() || DEFAULT_BASE_URL
  out.agentModel = s.agentModel.trim() || s.model.trim()
  out.agentKey = s.agentKey.trim() || s.apiKey.trim()
  const same = s.baseUrl.trim() === out.agentBaseUrl && s.model.trim() === out.agentModel && s.apiKey.trim() === out.agentKey
  // 只剩一个接口地址不算单独配置：旧版总会存下默认地址，不能让 Agent 的密钥发到那里去
  const onlyUrl = !s.model.trim() && !s.apiKey.trim()
  if (same || onlyUrl) out.baseUrl = out.model = out.apiKey = ''
  return out
}

/** Agent 的活都用它：转录、对话、批注回复、学偏好。需支持工具调用和图片输入。 */
export const agentOf = (s: ModelFields): ModelConf => ({ model: s.agentModel, baseUrl: s.agentBaseUrl, apiKey: s.agentKey })

/** 清洗、命名、归档与翻译用的模型：各项留空则沿用 Agent 模型。 */
export const workerOf = (s: ModelFields): ModelConf => ({ model: s.model.trim() || s.agentModel, baseUrl: s.baseUrl.trim() || s.agentBaseUrl, apiKey: s.apiKey.trim() || s.agentKey })
