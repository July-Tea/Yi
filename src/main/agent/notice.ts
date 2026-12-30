/** 一轮对话停下后要不要发系统通知、说什么。看没看着 Yi 由 notify 判断。 */
import type { ChatMode, ChatResult } from '@shared/types'

/** 做了这么久才值得说一声，短的不打扰 */
const LONG = 60_000

export function noticeOf(r: ChatResult, mode: ChatMode, took: number): { kind: 'notifyAsk' | 'notifyDone' | 'notifyTrouble'; body: string } | undefined {
  if (r.paused === 'input') return { kind: 'notifyAsk', body: '任务停下了，等你补充资料' }
  if (r.stopped === '已停止') return
  const what = r.paused ? '任务' : mode === 'ask' ? '回答' : '修改'
  if (r.stopped) return { kind: 'notifyTrouble', body: `${what}停下了：${r.stopped.slice(0, 120)}` }
  if (took >= LONG) return { kind: 'notifyDone', body: r.finished ? '任务做完了' : mode === 'ask' ? '回答好了' : r.proposal === undefined ? '修改做完了' : '改好了，等你采纳' }
}
