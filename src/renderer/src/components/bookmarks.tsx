/**
 * 预览页的书签：右键或 ⌘D 加在段落上，在移动把手的位置画一个小书签带，目录里按位置列出来。
 * 书签带单独画一层：屏外的段落开了 content-visibility，画到段落外面会被裁掉。
 */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react'
import { toast } from 'sonner'
import { bookmarkPage, type Bookmark } from '@shared/bookmarks'
import { plainQuote } from '@shared/marks'
import { documentOwnsKeys } from '@/lib/keys'
import { GRIP, gripSpot, PIECE, pieceRow } from '@/lib/place'

/** 现在就在眼前这份稿子里的一个书签。 */
export interface Placed { id: string; label: string; el: HTMLElement }
export interface BookmarkActions {
  /** 指针下的这一段能不能加书签；加过没有 */
  at(el: Element): { marked: boolean; toggle(): void } | null
}
export type Bookmarks = ReturnType<typeof useBookmarks>

const labelOf = (block: string) => plainQuote(block.replace(/^\s*(#{1,6}|>|[-+*]|\d+\.)\s+/gm, '')).slice(0, 80) || (block.includes('![') ? '图片' : '书签')

export function useBookmarks({ docId, scroller, enabled, sources, shown, content, starts }: {
  docId: string
  scroller: RefObject<HTMLDivElement | null>
  enabled: boolean
  /** 原文各段：书签记在原文上 */
  sources: string[]
  /** 眼前各段的文字，下标和 sources 一样是段号 */
  shown: string[]
  content: string
  starts(): number[]
}) {
  const [stored, setStored] = useState<{ id: string; list: Bookmark[] } | null>(null)
  const list = useMemo(() => (stored?.id === docId ? stored.list : []), [stored, docId])
  const latest = useRef(list)
  latest.current = list
  useEffect(() => {
    let gone = false
    void window.yi.marks.bookmarks(docId).then((l) => !gone && setStored({ id: docId, list: l }), () => toast.error('读不出这篇的书签'))
    return () => { gone = true }
  }, [docId])
  const change = useCallback((next: (list: Bookmark[]) => Bookmark[]) => {
    const value = next(latest.current)
    latest.current = value
    setStored({ id: docId, list: value })
    void window.yi.marks.saveBookmarks(docId, value).catch(() => toast.error('书签没有保存成功'))
  }, [docId])

  const page = useMemo(() => (enabled ? bookmarkPage(sources) : null), [enabled, sources])
  const rows = useMemo(() => new Map(page ? list.map((b) => [b.id, page.row(b)] as const) : []), [page, list])

  const now = useRef({ page, rows, starts })
  now.current = { page, rows, starts }

  // 各段对应的页面元素；正文是陆续排出来的，变了就重新认
  const [placed, setPlaced] = useState<Placed[]>([])
  useLayoutEffect(() => {
    const box = scroller.current
    const column = box?.querySelector('.reading-column')
    const place = () => {
      const first = new Map<number, HTMLElement>()
      if (box && page && list.length) {
        const lines = now.current.starts()
        for (const el of box.querySelectorAll<HTMLElement>(PIECE)) {
          const row = pieceRow(el, lines)
          if (!first.has(row)) first.set(row, el)
        }
      }
      const seen = new Set<HTMLElement>()
      const next = list.flatMap((b): Placed[] => {
        const row = rows.get(b.id)
        const el = row == null ? undefined : first.get(row)
        if (!el || seen.has(el)) return []
        seen.add(el)
        return [{ id: b.id, el, label: b.name ?? labelOf(shown[row!] ?? b.quote) }]
      }).sort((a, b) => (a.el.compareDocumentPosition(b.el) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1))
      setPlaced((was) => (was.length === next.length && was.every((p, i) => p.el === next[i].el && p.id === next[i].id && p.label === next[i].label) ? was : next))
    }
    place()
    if (!column || !list.length) return
    let frame = 0
    const observer = new MutationObserver(() => { frame ||= requestAnimationFrame(() => { frame = 0; place() }) })
    observer.observe(column, { childList: true, subtree: true })
    return () => { observer.disconnect(); cancelAnimationFrame(frame) }
  }, [scroller, page, list, rows, shown, content])

  const toggle = useCallback((el: Element) => {
    const { page, rows, starts } = now.current
    if (!page) return
    const row = pieceRow(el, starts())
    const here = latest.current.filter((b) => rows.get(b.id) === row)
    change((l) => (here.length ? l.filter((b) => !here.includes(b)) : [...l, { id: crypto.randomUUID(), ...page.anchor(row) }]))
  }, [change])

  const actions = useRef<BookmarkActions | null>(null)
  actions.current = {
    at(el) {
      const piece = el.closest(PIECE)
      if (!piece || !scroller.current?.contains(piece) || !now.current.page) return null
      const row = pieceRow(piece, now.current.starts())
      return { marked: latest.current.some((b) => now.current.rows.get(b.id) === row), toggle: () => toggle(piece) }
    }
  }

  // ⌘D：指针下那一段；指针不在正文上，就是顶上那一段
  useEffect(() => {
    if (!enabled) return
    const onKey = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || e.shiftKey || e.altKey || e.repeat || e.key.toLowerCase() !== 'd' || !documentOwnsKeys()) return
      const box = scroller.current
      if (!box) return
      const top = box.getBoundingClientRect().top
      const el = box.querySelector(`:is(${PIECE}):hover`) ?? [...box.querySelectorAll(PIECE)].find((p) => p.getBoundingClientRect().bottom > top + 8)
      if (!el) return
      e.preventDefault()
      toggle(el)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [enabled, scroller, toggle])

  const remove = useCallback((id: string) => {
    const gone = latest.current.find((b) => b.id === id)
    if (!gone) return
    change((l) => l.filter((b) => b !== gone))
    toast('已删除书签', { id: 'bookmark-removed', duration: 5000, action: { label: '撤销', onClick: () => change((l) => [...l, gone]) } })
  }, [change])
  const rename = useCallback((id: string, name: string) => {
    const label = placed.find((p) => p.id === id)?.label
    if (name.trim() === label) return
    change((l) => l.map((b) => (b.id === id ? { ...b, name: name.trim() || undefined } : b)))
  }, [change, placed])

  return { placed: enabled ? placed : [], actions, remove, rename }
}

const RIBBON = { width: 8, height: 14 }

/** 段落左边的书签带：只作标记。和移动把手同一个中心，指上去时让位给把手。 */
export function BookmarkRibbons({ scroller, bookmarks }: { scroller: RefObject<HTMLDivElement | null>; bookmarks: Bookmarks }) {
  const { placed } = bookmarks
  const [spots, setSpots] = useState<{ id: string; top: number; left: number }[]>([])
  useLayoutEffect(() => {
    const column = scroller.current?.querySelector<HTMLElement>('.reading-column')
    if (!column || !placed.length) return setSpots([])
    const measure = () => {
      const zoom = (column as { currentCSSZoom?: number }).currentCSSZoom ?? 1
      const origin = column.getBoundingClientRect()
      const least = scroller.current!.getBoundingClientRect().left + 2
      setSpots(placed.filter((p) => p.el.isConnected).map(({ id, el }) => {
        const spot = gripSpot(el)
        const x = Math.max(least, spot.left) + GRIP.width / 2
        const y = spot.top + GRIP.height / 2
        return { id, top: (y - origin.top) / zoom - RIBBON.height / 2, left: (x - origin.left) / zoom - RIBBON.width / 2 }
      }))
    }
    let frame = 0
    const soon = () => { frame ||= requestAnimationFrame(() => { frame = 0; measure() }) }
    const observer = new ResizeObserver(soon)
    observer.observe(column)
    column.addEventListener('contentvisibilityautostatechange', soon, true)
    measure()
    return () => { observer.disconnect(); column.removeEventListener('contentvisibilityautostatechange', soon, true); cancelAnimationFrame(frame) }
  }, [scroller, placed])
  return <>{spots.map((s) => <span key={s.id} aria-hidden="true" data-bookmark="" className="yi-ribbon pointer-events-none absolute opacity-60 select-none" style={{ top: s.top, left: s.left, ...RIBBON }} />)}</>
}
