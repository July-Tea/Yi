/** 右侧栏：页签怎么摆、开着没有。摆法记住上次的，换文档、重启都一样；开合由 App 管。 */
import { useSyncExternalStore } from 'react'
import { closeEdit, fromOld, move, readDock, select, shownIn, type Dock, type Drop, type Tab } from '@shared/dock'

const KEY = 'yi.dock'
const OPEN_KEY = 'yi.dock.open'
const flag = (key: string) => localStorage.getItem(key) === 'true'
let dock: Dock = readDock(localStorage.getItem(KEY)) ?? fromOld(localStorage.getItem('yi.panel.tab'), flag('yi.chat'), flag('yi.note'))
/** 上次开着没有 */
export const dockWasOpen = () => (localStorage.getItem(OPEN_KEY) ?? String(flag('yi.chat') || flag('yi.note'))) === 'true'
let open = false
let show: (open: boolean) => void = () => {}
const listeners = new Set<() => void>()
const notify = () => listeners.forEach((l) => l())
export const onDock = (l: () => void) => (listeners.add(l), () => void listeners.delete(l))

const put = (next: Dock) => {
  if (next === dock) return
  dock = next
  localStorage.setItem(KEY, JSON.stringify(next))
  notify()
}
export const getDock = () => dock
export const useDock = () => useSyncExternalStore(onDock, getDock)
export const selectTab = (tab: Tab) => put(select(dock, tab))
export const moveTab = (tab: Tab, to: Drop) => put(move(dock, tab, to))
/** 收起「修改」，回到铅笔 */
export const hideEdit = () => put(closeEdit(dock))
export const setRatio = (ratio: number) => put({ ...dock, ratio })
/** 眼下看得见 */
export const isShown = (tab: Tab) => open && shownIn(dock, tab)
export const useShown = (tab: Tab) => useSyncExternalStore(onDock, () => isShown(tab))
/** 切到这一页，栏收着就打开 */
export function showTab(tab: Tab) {
  selectTab(tab)
  if (!open) show(true)
}
/** App 用：登记开合的办法，并报告现在的状态 */
export function bindDock(now: boolean, handler: (open: boolean) => void) {
  show = handler
  localStorage.setItem(OPEN_KEY, String(now))
  if (now === open) return
  open = now
  notify()
}

/** 正显示着哪几份对话：看得见回执，就不用再弹提示 */
const chats = new Set<string>()
export const chatShown = (id: string, mode: string) => open && chats.has(id + '|' + mode)
export function showingChat(key: string) {
  chats.add(key)
  return () => void chats.delete(key)
}
