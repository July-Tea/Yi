/** 右侧栏怎么摆：一栏，或分成两栏（左右、上下）。三个页签总在且只在一栏里；「修改」平时收成「提问」那一页上的一支铅笔，点开盖住那一栏，拖出来自己占一栏。 */
export const TABS = ['note', 'ask', 'marks'] as const
export type PageTab = (typeof TABS)[number]
export type Tab = PageTab | 'edit'
export interface Pane { tabs: PageTab[]; /** 只有「修改」的一栏没有页签 */ active: PageTab | null; /** 眼下是「修改」 */ edit?: boolean }
export interface Dock { panes: Pane[]; split: 'row' | 'column'; /** 第一栏占几成 */ ratio: number }
/** 拖到哪里：一栏时是半边，两栏时是哪一栏 */
export type Drop = 'left' | 'right' | 'bottom' | number

export const single = (active: PageTab = 'ask'): Dock => ({ panes: [{ tabs: [...TABS], active }], split: 'row', ratio: 0.5 })
/** 这一栏正显示的 */
export const seenIn = (p: Pane): Tab => (p.edit ? 'edit' : p.active!)
/** 在哪一栏；「修改」收着时是 -1 */
export const paneOf = (d: Dock, tab: Tab) => d.panes.findIndex((p) => (tab === 'edit' ? p.edit : p.tabs.includes(tab)))
export const shownIn = (d: Dock, tab: Tab) => d.panes.some((p) => seenIn(p) === tab)
export const sideBySide = (d: Dock) => d.panes.length > 1 && d.split === 'row'
/** 「修改」在「提问」那一栏打开 */
const homeOf = (d: Dock) => paneOf(d, 'ask')

const page = (tabs: PageTab[], active: PageTab | null): Pane => ({ tabs, active })

export function select(d: Dock, tab: Tab): Dock {
  if (shownIn(d, tab)) return d
  const at = tab === 'edit' ? homeOf(d) : paneOf(d, tab)
  return { ...d, panes: d.panes.map((p, i) => (i !== at ? p : tab === 'edit' ? { ...p, edit: true } : page(p.tabs, tab))) }
}

/** 收起「修改」：露出原来那一页；它自己占着一栏的，那一栏也收掉 */
export function closeEdit(d: Dock): Dock {
  if (paneOf(d, 'edit') < 0) return d
  return { ...d, panes: d.panes.filter((p) => p.tabs.length).map((p) => (p.edit ? page(p.tabs, p.active) : p)) }
}

const without = (p: Pane, tab: Tab): Pane => {
  if (tab === 'edit') return p.edit ? page(p.tabs, p.active) : p
  if (!p.tabs.includes(tab)) return p
  const tabs = p.tabs.filter((t) => t !== tab)
  return { ...p, tabs, active: p.active === tab ? tabs[Math.max(0, p.tabs.indexOf(tab) - 1)] ?? null : p.active }
}
const withTab = (p: Pane, tab: Tab): Pane => (tab === 'edit' ? { ...p, edit: true } : page(TABS.filter((t) => t === tab || p.tabs.includes(t)), tab))

export function move(d: Dock, tab: Tab, to: Drop): Dock {
  if (typeof to === 'number') {
    if (paneOf(d, tab) === to || !d.panes[to]) return d
    return { ...d, panes: d.panes.map((p, i) => (i === to ? withTab(p, tab) : without(p, tab))).filter((p) => p.tabs.length || p.edit) }
  }
  if (d.panes.length > 1) return d
  const alone = withTab(page([], null), tab)
  const rest = without(d.panes[0], tab)
  return { panes: to === 'left' ? [alone, rest] : [rest, alone], split: to === 'bottom' ? 'column' : 'row', ratio: 0.5 }
}

/** 存下来的摆法；缺页签、重了、认不出的一律当没有。以前「修改」也是页签：正看着它的接着看，没在看的收起来 */
export function readDock(saved: string | null): Dock | null {
  try {
    const d = JSON.parse(saved ?? '') as { panes: { tabs: Tab[]; active: Tab | null; edit?: boolean }[]; split: string; ratio: number }
    const panes = d.panes.map((p): Pane => {
      const tabs = p.tabs.filter((t): t is PageTab => t !== 'edit')
      const active = p.active === 'edit' ? tabs[0] ?? null : p.active
      return p.edit === true || p.active === 'edit' ? { tabs, active, edit: true } : page(tabs, active)
    })
    const all = panes.flatMap((p) => p.tabs)
    const whole = panes.length >= 1 && panes.length <= 2 && all.length === TABS.length && TABS.every((t) => all.includes(t)) && panes.filter((p) => p.edit).length <= 1
      && panes.every((p) => (p.tabs.length ? p.active !== null && p.tabs.includes(p.active) : p.edit && p.active === null))
    return whole ? { panes, split: d.split === 'column' ? 'column' : 'row', ratio: d.ratio > 0 && d.ratio < 1 ? d.ratio : 0.5 } : null
  } catch { return null }
}

/** 以前是笔记一栏、面板一栏：两个都开着的，分成左右两栏接着用 */
export function fromOld(tab: string | null, chat: boolean, note: boolean): Dock {
  const active = tab === 'marks' ? tab : 'ask'
  const opened = (d: Dock) => (chat && tab === 'edit' ? select(d, 'edit') : d)
  if (chat && note) return opened(move(single(active), 'note', 'left'))
  return opened(single(note ? 'note' : active))
}
