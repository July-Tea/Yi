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
    description: '记下用户的长期偏好（以后复核、整理、翻译都会遵守）。按意思判断：用户的要求反映的是对论文整理结果的一般标准（换一篇论文也成立）就记，不论他有没有说「以后」；只针对这一处具体内容的修改、提问、临时要求不要记；拿不准就先问用户再记。text 写成一条能脱离这篇稿子独立成立的、完整的祈使句。',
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
