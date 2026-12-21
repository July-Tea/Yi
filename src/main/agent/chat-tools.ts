/** 对话 Agent 的专用工具。依赖都从外面传入，不碰 Electron，方便测试。 */
import type { Preference } from '@shared/types'
import type { AddResult } from '../memory-store'
import type { AgentTool } from './run'

const reply = (t: string) => ({ content: [{ type: 'text' as const, text: t }], details: {} })

/** 自动记住用户的长期偏好；记下后通知界面，用户可随时在界面或设置里删掉。 */
export function rememberTool(add: (text: string) => Promise<AddResult>, onSaved: (p: Preference) => void): AgentTool {
  return {
    name: 'remember',
    label: '记住偏好',
    description: '记下用户的长期偏好（以后复核、整理都会遵守）。只在用户明确表达了「以后都……」「总是……」「别再……」这类长期要求时调用；针对某一处的一次性修改不要记。text 写成一条独立、完整、祈使句式的规则。',
    parameters: { type: 'object', properties: { text: { type: 'string', description: '一条偏好，不依赖上下文也能看懂' } }, required: ['text'] },
    execute: async (_id, params) => {
      const r = await add(String((params as { text?: unknown }).text ?? ''))
      if (r.added) {
        onSaved(r.added)
        return reply('已记住。')
      }
      if (r.reason === 'duplicate') return reply('已经有这条偏好了，无需重复记。')
      return reply('内容为空，没有记。')
    }
  }
}
