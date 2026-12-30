import { SAID } from './scribe'
import type { ChatActivity, ChatEvent, ChatReplyPart, Capture, Handed, ImageEdit, SandboxAsk, Preference, Wrote } from './types'

/** 一条正在处理的回复里，随事件一点点长出来的部分。主进程和界面用同一套规则往里加 */
export interface LiveReply {
  parts?: ChatReplyPart[]
  /** 插了话、模型还没看到的 */
  waiting?: ChatActivity[]
  remembered?: { preference: Preference; removed?: boolean }[]
  images?: { edit: ImageEdit; restored?: boolean }[]
  captures?: Capture[]
  wrote?: Wrote[]
  handed?: Handed[]
  /** 正在等用户答复的联网请求 */
  ask?: SandboxAsk
}
/** 正在处理的这一轮：用户说的话和到目前为止的过程。窗口关掉再打开时补给界面 */
export interface LiveRun { message: string; prompt?: string; quote?: string; /** 「提问」交来的哪一件 */ from?: string; doing: string; reply: LiveReply }

export function appendReply(parts: ChatReplyPart[], delta: string): ChatReplyPart[] {
  const last = parts.at(-1)
  if (last?.type === 'text') return [...parts.slice(0, -1), { type: 'text', text: last.text + delta }]
  return delta.trim() ? [...parts, { type: 'text', text: delta }] : parts
}

function recordActivity(parts: ChatReplyPart[], activity: ChatActivity): ChatReplyPart[] {
  if (activity.status !== 'running') {
    return parts.map((part) => part.type === 'activity' && part.steps.some((step) => step.key === activity.key)
      ? { ...part, steps: part.steps.map((step) => step.key === activity.key ? activity : step) }
      : part)
  }
  const last = parts.at(-1)
  if (last?.type === 'activity') return [...parts.slice(0, -1), { type: 'activity', steps: [...last.steps, activity] }]
  return [...parts, { type: 'activity', steps: [activity] }]
}

/** 插的话先等着，模型看到的那一刻才排进过程；没插进去的撤掉 */
function hear<T extends LiveReply>(m: T, said: ChatActivity): T {
  const others = (m.waiting ?? []).filter((s) => s.key !== said.key)
  if (said.status === 'running') return { ...m, waiting: [...others, said] }
  return { ...m, waiting: others, parts: said.status === 'succeeded' ? recordActivity(m.parts ?? [], { ...said, status: 'running' }).map((p) => (p.type === 'activity' ? { ...p, steps: p.steps.map((s) => (s.key === said.key ? said : s)) } : p)) : m.parts }
}

export function grow<T extends LiveReply>(m: T, e: ChatEvent): T {
  switch (e.type) {
    case 'activity': return e.activity.tool === SAID ? hear(m, e.activity) : { ...m, parts: recordActivity(m.parts ?? [], e.activity) }
    case 'text': return { ...m, parts: appendReply(m.parts ?? [], e.delta) }
    case 'retract': return m.parts?.at(-1)?.type === 'text' ? { ...m, parts: m.parts.slice(0, -1) } : m
    case 'image': return { ...m, images: [...(m.images ?? []), { edit: e.edit }] }
    case 'handed': return { ...m, handed: [...(m.handed ?? []), e.handed] }
    case 'capture': return { ...m, captures: [...(m.captures ?? []), e.capture] }
    case 'wrote': return { ...m, wrote: [...(m.wrote ?? []), { what: e.what, text: e.text, ref: e.ref, under: e.under, within: e.within, layout: e.layout, patch: e.patch }] }
    case 'ask': return { ...m, ask: e.ask ?? undefined }
    case 'remembered': return { ...m, remembered: [...(m.remembered ?? []), { preference: e.preference }] }
    default: return m
  }
}
