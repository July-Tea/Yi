/** 笔记里排版面：和预览页同一套把手，段落的位置向编辑器要；挪完只把动过的那一截写回笔记。 */
import { useEffect, useMemo, useRef, type RefObject } from 'react'
import { isolateHistory } from '@codemirror/commands'
import type { EditorView } from '@codemirror/view'
import { duplicateRows, markerOf, sectionOf, shift, unitOf } from '@shared/columns'
import { noteBlocks, rearrange, renumber } from '@shared/note-blocks'
import { ArrangeLayer, type ArrangeActions, type Surface } from '@/components/arrange-layer'
import { changed } from '@/lib/changed'

const INNER = '.yi-column > [data-line]'

export function NoteArrange({ view, scroller, text, disabled, actions }: {
  view: RefObject<EditorView | null>
  scroller: RefObject<HTMLElement | null>
  text: string
  disabled: boolean
  actions: RefObject<ArrangeActions | null>
}) {
  const spans = useMemo(() => noteBlocks(text), [text])
  const blocks = useMemo(() => spans.map((s) => text.slice(s.from, s.to)), [spans])
  /** 光标、选区碰到的几段 */
  const rows = () => {
    const { from, to, empty } = view.current!.state.selection.main
    return spans.flatMap((s, i) => (s.from <= to && s.to >= from && (empty || (s.from < to && s.to > from)) && !markerOf(blocks[i]) ? [i] : []))
  }
  const surface = useMemo((): Surface => {
    const rowAt = (pos: number) => {
      let [lo, hi] = [0, spans.length - 1]
      while (lo <= hi) {
        const mid = (lo + hi) >> 1
        if (spans[mid].to < pos) lo = mid + 1
        else if (spans[mid].from > pos) hi = mid - 1
        else return mid
      }
      return -1
    }
    const row = (el: Element) => {
      const v = view.current
      const block = el.closest('.yi-note-block')
      if (!v || !v.contentDOM.contains(el)) return -1
      const from = v.posAtDOM(block ?? el)
      if (!block || !el.matches(INNER)) return rowAt(from)
      // 并排的各栏里：这一块从第几行开始，加上它在里面的行号
      const n = v.state.doc.lineAt(from).number + Number(el.getAttribute('data-line')) - 1
      return n <= v.state.doc.lines ? rowAt(v.state.doc.line(n).from) : -1
    }
    const outer = () => ([...(view.current?.contentDOM.children ?? [])] as HTMLElement[]).filter((el) => el.matches('.cm-line, .yi-note-block') && row(el) >= 0)
    const group = (el: Element) => el.querySelector<HTMLElement>('.yi-columns')
    const all = () => outer().flatMap((el) => (group(el) ? [...el.querySelectorAll<HTMLElement>(INNER)] : [el]))
    return {
      row, all,
      piece(target) {
        const el = target?.closest(INNER) ?? target?.closest('.cm-line, .yi-note-block')
        if (!el || !el.matches(INNER) && group(el)) return null
        const at = row(el)
        // 一段有好几行：把手放在头一行
        return at < 0 || markerOf(blocks[at]) ? null : all().find((x) => row(x) === at) ?? null
      },
      tops: () => outer().map((el) => group(el) ?? el),
      page: () => view.current!.contentDOM.getBoundingClientRect(),
      ownsImage: (el) => !el.matches(INNER),
      notes: true,
      picked: () => rows()
    }
  }, [view, spans, blocks])
  const change = (next: string[]) => {
    const v = view.current
    if (!v || v.state.doc.toString() !== text) return
    const now = blocks
    const counted = renumber(next, now)
    const done = rearrange(text, spans, counted)
    const c = changed(text, done.text)
    if (c.from === c.to && !c.insert) return
    // 光标、选区跟着它所在的那一段走
    const follow = (pos: number) => {
      const k = spans.findIndex((s) => pos >= s.from && pos <= s.to)
      const to = k < 0 ? -1 : next.reduce((best, b, i) => (b === now[k] && (best < 0 || Math.abs(i - k) < Math.abs(best - k)) ? i : best), -1)
      return to < 0 ? null : Math.min(done.at[to] + pos - spans[k].from, done.at[to] + counted[to].length)
    }
    const { anchor, head } = v.state.selection.main
    const [a, h] = [follow(anchor), follow(head)]
    v.dispatch({ changes: c, ...(a !== null && h !== null ? { selection: { anchor: a, head: h }, scrollIntoView: v.hasFocus } : {}), userEvent: 'move', annotations: isolateHistory.of('full') })
  }
  // ⌥↑↓ 挪整段（标题带着整节），⌘D 复制一份
  const keys = useRef<(e: KeyboardEvent) => void>(() => {})
  keys.current = (e) => {
    if (disabled || e.isComposing || (e.target as Element).closest?.('.yi-cell')) return
    const arrow = e.altKey && !e.metaKey && !e.ctrlKey && !e.shiftKey ? { ArrowUp: -1, ArrowDown: 1 }[e.key] : undefined
    const copy = e.metaKey && !e.altKey && !e.shiftKey && !e.ctrlKey && e.key.toLowerCase() === 'd'
    if (!arrow && !copy) return
    const picked = rows()
    if (!picked.length) return
    e.preventDefault()
    e.stopPropagation()
    const one = picked.length === 1 ? sectionOf(blocks, picked[0]) : picked
    const all = one.length > 1 ? one : unitOf(blocks, one[0])
    const next = copy ? duplicateRows(blocks, picked.length === 1 ? unitOf(blocks, picked[0]) : picked) : shift(blocks, all, arrow as -1 | 1)
    if (next) change(next)
  }
  useEffect(() => {
    const el = view.current?.contentDOM
    const on = (e: KeyboardEvent) => keys.current(e)
    el?.addEventListener('keydown', on, true)
    return () => el?.removeEventListener('keydown', on, true)
  }, [view.current])
  return <ArrangeLayer scroller={scroller} blocks={blocks} surface={surface} disabled={disabled} actions={actions} onChange={change} />
}
