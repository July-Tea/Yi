/** 提示词在界面里的一份：各处的「/」菜单和设置页共用，改了就存。 */
import { useEffect, useSyncExternalStore } from 'react'
import { toast } from 'sonner'
import { tidyPrompts, type Prompt } from '@shared/prompts'

const NONE: Prompt[] = []
let list: Prompt[] | null = null
let loading: Promise<void> | null = null
const listeners = new Set<() => void>()
const subscribe = (l: () => void) => (listeners.add(l), () => void listeners.delete(l))
const show = (next: Prompt[]) => { list = next; listeners.forEach((l) => l()) }

function load(): Promise<void> {
  loading ??= window.yi.prompts.list().then(show, () => { loading = null; toast.error('提示词没读出来') })
  return loading
}
/** 还没读出来是 null */
export function useMaybePrompts(): Prompt[] | null {
  useEffect(() => { void load() }, [])
  return useSyncExternalStore(subscribe, () => list)
}
export const usePrompts = () => useMaybePrompts() ?? NONE

export function changePrompts(fn: (list: Prompt[]) => Prompt[]) {
  if (!list) return // 没读出来就存，会把原来的盖掉
  const next = fn(list)
  if (next === list) return
  show(next)
  window.yi.prompts.save(tidyPrompts(next)).catch(() => toast.error('提示词没存上', { id: 'prompts' }))
}
export const newPrompt = (p: Partial<Prompt> = {}): Prompt => ({ name: '', text: '', ask: true, edit: false, ...p, id: crypto.randomUUID() })

/* 从菜单里去管理：由 App 打开设置 */
const asked = new Set<() => void>()
export const managePrompts = () => asked.forEach((l) => l())
export const onManagePrompts = (l: () => void) => (asked.add(l), () => void asked.delete(l))
