/** 右侧面板停在哪一页；记住上次的，换文档、重启都一样。 */
import { useSyncExternalStore } from 'react'

export const PANEL_TABS = ['ask', 'edit', 'marks'] as const
export type PanelTab = (typeof PANEL_TABS)[number]
const KEY = 'yi.panel.tab'
const saved = localStorage.getItem(KEY) as PanelTab
let tab: PanelTab = PANEL_TABS.includes(saved) ? saved : 'ask'
const listeners = new Set<() => void>()

export const panelTab = () => tab
export const setPanelTab = (next: PanelTab) => {
  if (next === tab) return
  tab = next
  localStorage.setItem(KEY, next)
  listeners.forEach((l) => l())
}
export const usePanelTab = () => useSyncExternalStore((l) => (listeners.add(l), () => void listeners.delete(l)), panelTab)

/** 正显示着哪一份对话：看得见回执，就不用再弹提示 */
let shown: string | null = null
export const chatShown = (id: string, mode: string) => shown === id + '|' + mode
export function showingChat(key: string) {
  shown = key
  return () => { if (shown === key) shown = null }
}
