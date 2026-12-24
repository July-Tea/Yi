/** 本机 Claude Code 的登录和额度，几处共用 */
import { useCallback, useEffect, useState } from 'react'
import type { ClaudeLimit, ClaudeStatus, Settings } from '@shared/types'

export const leftOf = (l: ClaudeLimit) => Math.max(0, 100 - l.percent)
export const whenOf = (at: number) => {
  const d = new Date(at)
  const time = d.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false })
  return d.toDateString() === new Date().toDateString() ? time : `${d.getMonth() + 1} 月 ${d.getDate()} 日 ${time}`
}

/** on 为假时不去查，也不启动 claude */
export function useClaude(on = true) {
  const [status, setStatus] = useState<ClaudeStatus | null>(null)
  const [busy, setBusy] = useState(false)
  const check = useCallback(async (force: boolean) => {
    setBusy(true)
    await window.yi.settings.claude(force).then(setStatus, () => {})
    setBusy(false)
  }, [])
  useEffect(() => {
    if (!on) return
    void check(false)
    return window.yi.settings.onClaudeUsage(({ limits }) => setStatus((s) => (s ? { ...s, limits } : s)))
  }, [on, check])
  return { status, busy, check }
}

/** 填好了能用的 Agent 模型没有 */
export const agentReady = (s: Settings) => !!(s.agentClaude || s.agentKey)
