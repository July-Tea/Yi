/** 右侧栏的四个页签怎么摆：一栏，或分成两栏（左右、上下）。每个页签总在且只在一栏里。 */
export const TABS = ['note', 'ask', 'edit', 'marks'] as const
export type Tab = (typeof TABS)[number]
export interface Pane { tabs: Tab[]; active: Tab }
export interface Dock { panes: Pane[]; split: 'row' | 'column'; /** 第一栏占几成 */ ratio: number }
/** 拖到哪里：一栏时是半边，两栏时是哪一栏 */
export type Drop = 'left' | 'right' | 'bottom' | number

export const single = (active: Tab = 'ask'): Dock => ({ panes: [{ tabs: [...TABS], active }], split: 'row', ratio: 0.5 })
export const paneOf = (d: Dock, tab: Tab) => d.panes.findIndex((p) => p.tabs.includes(tab))
export const shownIn = (d: Dock, tab: Tab) => d.panes.some((p) => p.active === tab)
export const sideBySide = (d: Dock) => d.panes.length > 1 && d.split === 'row'

export function select(d: Dock, tab: Tab): Dock {
  if (shownIn(d, tab)) return d
  return { ...d, panes: d.panes.map((p) => (p.tabs.includes(tab) ? { ...p, active: tab } : p)) }
}

const ordered = (tabs: Tab[]) => TABS.filter((t) => tabs.includes(t))

const without = (p: Pane, tab: Tab): Pane => {
  const tabs = p.tabs.filter((t) => t !== tab)
  return { tabs, active: p.active === tab ? tabs[Math.max(0, p.tabs.indexOf(tab) - 1)] : p.active }
}

export function move(d: Dock, tab: Tab, to: Drop): Dock {
  if (typeof to === 'number') {
    const from = paneOf(d, tab)
    if (from === to || !d.panes[to]) return d
    const panes = d.panes.map((p, i) => (i === from ? without(p, tab) : i === to ? { tabs: ordered([...p.tabs, tab]), active: tab } : p))
    return { ...d, panes: panes.filter((p) => p.tabs.length) }
  }
  if (d.panes.length > 1) return d
  const alone: Pane = { tabs: [tab], active: tab }
  const rest = without(d.panes[0], tab)
  return { panes: to === 'left' ? [alone, rest] : [rest, alone], split: to === 'bottom' ? 'column' : 'row', ratio: 0.5 }
}

/** 存下来的摆法；缺页签、重了、认不出的一律当没有 */
export function readDock(saved: string | null): Dock | null {
  try {
    const d = JSON.parse(saved ?? '') as Dock
    const all = d.panes.flatMap((p) => p.tabs)
    const whole = d.panes.length >= 1 && d.panes.length <= 2 && all.length === TABS.length && TABS.every((t) => all.includes(t)) && d.panes.every((p) => p.tabs.includes(p.active))
    return whole ? { panes: d.panes, split: d.split === 'column' ? 'column' : 'row', ratio: d.ratio > 0 && d.ratio < 1 ? d.ratio : 0.5 } : null
  } catch { return null }
}

/** 以前是笔记一栏、面板一栏：两个都开着的，分成左右两栏接着用 */
export function fromOld(tab: string | null, chat: boolean, note: boolean): Dock {
  const active = tab === 'edit' || tab === 'marks' ? tab : 'ask'
  if (chat && note) return move(single(active), 'note', 'left')
  return single(note ? 'note' : active)
}
