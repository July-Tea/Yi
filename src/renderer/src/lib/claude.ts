/** 本机 Claude Code、Codex 的登录和额度，几处共用 */
import { useCallback, useEffect, useState } from 'react'
import type { ClaudeLimit, ClaudeStatus, CodexStatus, Settings } from '@shared/types'

export const usedOf = (l: ClaudeLimit) => Math.min(100, Math.max(0, l.percent))
/** 用过九成：标红，和主进程开始提醒的时候一致 */
export const isLow = (l: ClaudeLimit) => usedOf(l) > 90
export const whenOf = (at: number) => {
  const d = new Date(at)
  const time = d.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false })
  return d.toDateString() === new Date().toDateString() ? time : `${d.getMonth() + 1} 月 ${d.getDate()} 日 ${time}`
}

/** on 为假时不去查，也不启动它 */
function useLocal<S extends ClaudeStatus>(source: 'claude' | 'codex', ask: (force: boolean) => Promise<S>, on: boolean) {
  const [status, setStatus] = useState<S | null>(null)
  const [busy, setBusy] = useState(false)
  const check = useCallback(async (force: boolean) => {
    setBusy(true)
    await ask(force).then(setStatus, () => {})
    setBusy(false)
  }, [ask])
  useEffect(() => {
    if (!on) return
    void check(false)
    return window.yi.settings.onClaudeUsage((u) => { if (u.source === source) setStatus((s) => (s ? { ...s, limits: u.limits } : s)) })
  }, [on, check, source])
  return { status, busy, check }
}
const askClaude = (force: boolean) => window.yi.settings.claude(force)
const askCodex = (force: boolean): Promise<CodexStatus> => window.yi.settings.codex(force)
export const useClaude = (on = true) => useLocal('claude', askClaude, on)
export const useCodex = (on = true) => useLocal('codex', askCodex, on)

/** 按正在用的模型名找出是哪个本机程序，取它的额度；接口模型、自己配的接口都没有 */
export function useLimits(name = '') {
  const claude = useClaude(name.startsWith('Claude Code')), codex = useCodex(name.startsWith('Codex（'))
  return (name.startsWith('Codex（') ? codex : claude).status?.limits
}

/** 填好了能用的 Agent 模型没有 */
export const agentReady = (s: Settings) => !!(s.agentClaude || s.agentCodex || s.agentKey)
