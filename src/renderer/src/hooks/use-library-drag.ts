import { useEffect, useRef, useState, type RefObject } from 'react'
import type { DragStartEvent } from '@dnd-kit/core'
import type { DocRecord, FolderRecord } from '@shared/types'
import { insertBefore, subtreeIds } from '@shared/tree'

/**
 * 侧边栏拖拽：按指针位置算出落点，用一条插入线（排在哪两项之间）或高亮（放进哪个文件夹）表示。
 * 标记直接改 DOM，拖动途中 React 不重渲染，文档再多也跟手。
 */
export type Dragging = { kind: 'doc' | 'folder'; id: string; ids: string[] }
type Mark = { over: HTMLElement } | { line: { y: number; left: number; right: number } }
type Drop = { parent: string | null; level?: string[]; mark: Mark }

/** 停在收着的文件夹上这么久就展开它 */
const SPRING_MS = 500

export function useLibraryDrag({ list, line, docs, folders, manual, collapsed, setCollapsed, selected, onMoveDocs, onMoveFolder }: {
  /** 列表容器：里面的行带 data-doc / data-folder，根目录标签带 data-root */
  list: RefObject<HTMLDivElement | null>
  line: RefObject<HTMLDivElement | null>
  /** 已按界面顺序排好 */
  docs: DocRecord[]
  folders: FolderRecord[]
  /** 手动排序时才能放在两项之间；其他排序方式下只能换文件夹 */
  manual: boolean
  collapsed: string[]
  setCollapsed(change: (c: string[]) => string[]): void
  selected: string[]
  onMoveDocs(docs: DocRecord[], folder: string | null, level?: string[]): void
  onMoveFolder(folder: FolderRecord, parent: string | null, level?: string[]): void
}) {
  const [dragging, setDragging] = useState<Dragging | null>(null)
  const pointer = useRef({ x: 0, y: 0 })
  const drop = useRef<Drop | null>(null)
  const lit = useRef<HTMLElement | null>(null)
  const spring = useRef<{ id: string; timer: number } | null>(null)
  const sprung = useRef<string[]>([])

  const resolve = (d: Dragging): Drop | null => {
    const root = list.current
    const view = root?.parentElement?.getBoundingClientRect()
    const { x, y } = pointer.current
    if (!root || !view || x < view.left || x > view.right || y < view.top || y > view.bottom) return null // 拖出列表：松手不动
    const label = root.querySelector<HTMLElement>('[data-root]')!
    const folderEl = (id: string) => root.querySelector<HTMLElement>(`[data-folder="${CSS.escape(id)}"]`)
    const rows = [...root.querySelectorAll<HTMLElement>('[data-doc], [data-folder]')].map((el) => ({ el, r: el.getBoundingClientRect() }))
    const parentOf = (id: string) => (d.kind === 'doc' ? docs.find((x) => x.id === id)?.folder : folders.find((x) => x.id === id)?.parent) ?? null
    const siblings = (parent: string | null) => (d.kind === 'doc' ? docs.filter((x) => (x.folder ?? null) === parent) : folders.filter((x) => (x.parent ?? null) === parent)).map((x) => x.id)
    const settled = (parent: string | null) => d.ids.every((id) => parentOf(id) === parent)

    const into = (parent: string | null): Drop | null => {
      const over = parent ? folderEl(parent) : label
      return settled(parent) || !over ? null : { parent, mark: { over } }
    }
    const between = (parent: string | null, target: string, after: boolean, r: DOMRect): Drop | null => {
      if (!manual) return into(parent)
      const now = siblings(parent)
      const rest = now.filter((id) => !d.ids.includes(id))
      const level = insertBefore(now, d.ids, after ? rest[rest.indexOf(target) + 1] ?? null : target)
      if (settled(parent) && level.every((id, i) => id === now[i])) return null // 原地
      return { parent, level, mark: { line: { y: after ? r.bottom + 2 : r.top - 2, left: r.left, right: r.right } } }
    }
    /** 根目录这一层的末尾 */
    const rootEnd = (): Drop | null => {
      const last = siblings(null).filter((id) => !d.ids.includes(id)).at(-1)
      const el = last && (d.kind === 'doc' ? root.querySelector<HTMLElement>(`[data-doc="${CSS.escape(last)}"]`) : folderEl(last)?.closest<HTMLElement>('[data-sidebar="menu-item"]'))
      return el ? between(null, last, true, el.getBoundingClientRect()) : into(null)
    }

    const at = rows.find((row) => y < row.r.bottom + 2)
    if (!at) return rootEnd()
    const { el, r } = at
    if (y < label.getBoundingClientRect().bottom) return into(null)
    const doc = docs.find((x) => x.id === el.dataset.doc)
    const folder = folders.find((x) => x.id === el.dataset.folder)
    if (d.kind === 'doc') {
      if (folder) return into(folder.id)
      if (!doc || d.ids.includes(doc.id)) return null
      return between(doc.folder ?? null, doc.id, y > r.top + r.height / 2, r)
    }
    const own = subtreeIds(folders, d.id)
    if (doc) return !doc.folder ? rootEnd() : own.has(doc.folder) ? null : into(doc.folder)
    if (!folder || own.has(folder.id)) return null
    const part = (y - r.top) / r.height
    const unfolded = !collapsed.includes(folder.id) && (folders.some((f) => f.parent === folder.id) || docs.some((x) => x.folder === folder.id))
    if (manual && part < 0.25) return between(folder.parent ?? null, folder.id, false, r)
    if (manual && part > 0.75 && !unfolded) return between(folder.parent ?? null, folder.id, true, r)
    return into(folder.id)
  }

  const paint = (next: Drop | null) => {
    drop.current = next
    const over = next && 'over' in next.mark ? next.mark.over : null
    if (lit.current !== over) {
      lit.current?.removeAttribute('data-over')
      over?.setAttribute('data-over', '')
      lit.current = over
    }
    const bar = line.current
    const box = list.current?.getBoundingClientRect() // 藏着的线没有 offsetParent，从容器量
    if (bar && box) {
      const at = next && 'line' in next.mark ? next.mark.line : null
      bar.hidden = !at
      if (at) Object.assign(bar.style, { top: `${at.y - box.top - 1}px`, left: `${at.left - box.left}px`, width: `${at.right - at.left}px` })
    }
    const id = over?.dataset.folder
    if (spring.current?.id === id) return
    window.clearTimeout(spring.current?.timer)
    spring.current = id && collapsed.includes(id)
      ? { id, timer: window.setTimeout(() => { sprung.current.push(id); setCollapsed((c) => c.filter((x) => x !== id)) }, SPRING_MS) }
      : null
  }

  // 不写依赖：展开文件夹等重渲染之后，行的位置变了，落点也要重算
  useEffect(() => {
    if (!dragging) return
    const update = () => paint(resolve(dragging))
    // 没按着键的移动不是这次拖拽的（系统偶尔会补发一次光标位置）
    const move = (e: PointerEvent) => { if (!e.buttons) return; pointer.current = { x: e.clientX, y: e.clientY }; update() }
    update()
    window.addEventListener('pointermove', move)
    window.addEventListener('scroll', update, true)
    return () => { window.removeEventListener('pointermove', move); window.removeEventListener('scroll', update, true) }
  })
  useEffect(() => () => window.clearTimeout(spring.current?.timer), [])

  const start = (e: DragStartEvent) => {
    const [kind, id] = String(e.active.id).split(/:(.*)/s) as ['doc' | 'folder', string]
    const from = e.activatorEvent as PointerEvent
    pointer.current = { x: from.clientX, y: from.clientY }
    // 拖的是多选中的一篇：整批一起走，保持界面上的先后
    setDragging({ kind, id, ids: kind === 'doc' && selected.includes(id) ? docs.map((x) => x.id).filter((x) => selected.includes(x)) : [id] })
  }
  const finish = (commit: boolean) => {
    const to = commit ? drop.current : null
    const d = dragging
    paint(null)
    setDragging(null)
    // 途中自动展开的文件夹收回去，只留下放进去的那条路径
    const back = sprung.current.filter((id) => !(to?.parent && subtreeIds(folders, id).has(to.parent)))
    sprung.current = []
    if (back.length) setCollapsed((c) => [...c, ...back])
    if (!to || !d) return
    if (d.kind === 'doc') onMoveDocs(d.ids.map((id) => docs.find((x) => x.id === id)!).filter(Boolean), to.parent, to.level)
    else {
      const folder = folders.find((x) => x.id === d.id)
      if (folder) onMoveFolder(folder, to.parent, to.level)
    }
  }
  return { dragging, start, finish }
}
