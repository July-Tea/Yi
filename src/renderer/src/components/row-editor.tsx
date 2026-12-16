import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import CodeMirror from '@uiw/react-codemirror'
import { EditorView } from '@codemirror/view'
import { Prec } from '@codemirror/state'
import { markdown } from '@codemirror/lang-markdown'
import { languages } from '@codemirror/language-data'
import { footnotesLast } from '@shared/footnotes'
import { splitParagraphs } from '@shared/paragraphs'
import { joinBlocks, mergeUp, replaceSelection, settleRow, orderedRange, type Point, type Sel } from '@shared/rows'
import { useRowSelection } from '@/components/row-selection'
import { documentOwnsKeys, isSelectAll } from '@/lib/keys'
import { Markdown } from '@/components/markdown'
import { sourceHighlight } from '@/lib/source-theme'
import { cn } from '@/lib/utils'
import { columnSelect, SplitHandle, useSplit } from '@/components/split'
import { useZoom, Zoomable, ZoomBadge } from '@/components/zoomable'

/** 窄于此宽度时，源码与预览上下排列，不再左右并排。 */
const NARROW = 720

const Preview = memo(function Preview({ docId, text }: { docId: string; text: string }) {
  return <Markdown fragment docId={docId}>{text}</Markdown>
})

/** 段号 + 小圆点（正在编辑的段落亮起强调色）。 */
function Gutter({ index, active }: { index: number; active: boolean }) {
  return (
    <div className="flex w-12 shrink-0 flex-col items-center gap-2 pt-5 select-none">
      <span className="text-muted-foreground/70 text-[11px] tabular-nums">{index + 1}</span>
      <span className={cn('size-1.5 rounded-full transition-colors', active ? 'bg-signal' : 'bg-border')} />
    </div>
  )
}

/** 段落边上的按键要跨段处理。 */
interface Edges {
  nav(dir: -1 | 1): void
  merge(dir: -1 | 1): void
  extend(anchor: number, head: number, move: { key: string; alt: boolean; meta: boolean }): void
}

/** 正在编辑的那一段：真正的 CodeMirror，其余段落是同样排版的纯文本，点一下才切换。 */
function ActiveCell({ value, caret, viewRef, onChange, edges }: { value: string; caret: number; viewRef: React.RefObject<EditorView | null>; onChange(v: string, caretBefore: number): void; edges: Edges }) {
  const outer = useRef(edges)
  outer.current = edges
  const extensions = useMemo(
    () => [
      markdown({ codeLanguages: languages }),
      EditorView.lineWrapping,
      sourceHighlight,
      Prec.highest(EditorView.domEventHandlers({
        keydown: (e, view) => {
          if (e.isComposing) return false
          const meta = e.metaKey || e.ctrlKey
          const sel = view.state.selection.main
          const length = view.state.doc.length
          if ((e.key === 'Backspace' || e.key === 'Delete') && sel.empty) {
            const dir = e.key === 'Backspace' ? -1 : 1
            if (sel.head !== (dir < 0 ? 0 : length)) return false
            e.preventDefault()
            outer.current.merge(dir)
            return true
          }
          if (!/^Arrow(Up|Down|Left|Right)$/.test(e.key)) return false
          const dir = e.key === 'ArrowUp' || e.key === 'ArrowLeft' ? -1 : 1
          const upDown = e.key === 'ArrowUp' || e.key === 'ArrowDown'
          // 光标在本段第一/最后一个视觉行（自动换行也算）时，↑↓ 才跨段
          const onEdgeLine = () => {
            const here = view.coordsAtPos(sel.head)
            const edge = view.coordsAtPos(dir < 0 ? 0 : length)
            return !!here && !!edge && (dir < 0 ? here.top <= edge.top + 2 : here.top >= edge.top - 2)
          }
          const atEnd = sel.head === (dir < 0 ? 0 : length)
          if (e.shiftKey) {
            if (!(upDown ? meta || onEdgeLine() : !meta && atEnd)) return false
            e.preventDefault()
            outer.current.extend(sel.anchor, sel.head, { key: e.key, alt: e.altKey, meta })
            return true
          }
          if (meta || e.altKey || !sel.empty || !(upDown ? onEdgeLine() : atEnd)) return false
          e.preventDefault()
          outer.current.nav(dir)
          return true
        }
      }))
    ],
    []
  )
  return (
    <CodeMirror
      value={value}
      theme="none"
      autoFocus
      basicSetup={{ lineNumbers: false, foldGutter: false, highlightActiveLine: false, highlightActiveLineGutter: false, syntaxHighlighting: false, history: false, historyKeymap: false }}
      className="yi-editor yi-row-cm"
      extensions={extensions}
      onChange={(v, update) => onChange(v, update.startState.selection.main.head)}
      onCreateEditor={(v) => {
        viewRef.current = v
        v.dispatch({ selection: { anchor: Math.min(caret < 0 ? v.state.doc.length : caret, v.state.doc.length) } })
      }}
    />
  )
}

/** 鼠标点在纯文本上的位置 → 字符偏移，让切换到编辑器后光标落在点击处。 */
function caretFromPoint(target: HTMLElement, x: number, y: number): number {
  const doc = document as Document & {
    caretPositionFromPoint?: (x: number, y: number) => { offsetNode: Node; offset: number } | null
    caretRangeFromPoint?: (x: number, y: number) => Range | null
  }
  const hit = doc.caretPositionFromPoint?.(x, y)
  const node = hit?.offsetNode ?? doc.caretRangeFromPoint?.(x, y)?.startContainer
  const offset = hit?.offset ?? doc.caretRangeFromPoint?.(x, y)?.startOffset ?? 0
  return node && target.contains(node) ? offset : -1
}

type Cursor = { index: number; caret: number } | null
type Step = { blocks: string[]; active: Cursor }
/** 整篇文档的撤销历史（跨段落）；text 是历史对应的最新内容，对不上说明被别处改过。 */
export type History = { undo: Step[]; redo: Step[]; text: string | null; typing: { row: number; at: number } | null }
export const newHistory = (): History => ({ undo: [], redo: [], text: null, typing: null })

/** inline：单栏阅读版式（原文页用），渲染结果即正文，点哪段哪段变成源码。 */
export function RowEditor({ docId, text, onChange, linked, history, inline, reveal }: { docId: string; text: string; onChange(v: string): void; linked: boolean; history: History; inline?: boolean; reveal?: { row: number } | null }) {
  const [blocks, setBlocks] = useState<string[]>(() => splitParagraphs(text))
  const [active, setActive] = useState<{ index: number; caret: number } | null>(null)
  const emitted = useRef(text)
  const wrap = useRef<HTMLDivElement>(null)
  const [wrapEl, setWrapEl] = useState<HTMLDivElement | null>(null) // 空文档开始写之后会换一个容器
  const attach = useCallback((el: HTMLDivElement | null) => { wrap.current = el; setWrapEl(el) }, [])
  const view = useRef<EditorView | null>(null)
  const previewCol = useRef<HTMLDivElement>(null)
  const [width, setWidth] = useState(1000)
  const [generation, setGeneration] = useState(0) // 撤销/重做后重建编辑器
  const zoom = useZoom() // 只有阅读版式用得到

  useEffect(() => {
    if (history.text !== null && history.text !== text) Object.assign(history, newHistory())
    history.text = text
  }, [history, text])

  // 外部换了内容（切换文件）：重新分段；自己编辑产生的变化不回灌
  useEffect(() => {
    if (text === emitted.current) return
    emitted.current = text
    setBlocks(splitParagraphs(text))
    setActive(null)
    selection.clear()
  }, [text])
  useEffect(() => {
    const el = wrapEl
    if (!el) return
    const ro = new ResizeObserver(([e]) => setWidth(e.contentRect.width))
    ro.observe(el)
    return () => ro.disconnect()
  }, [wrapEl])
  const narrow = width < NARROW
  const aligned = linked || narrow
  const split = useSplit()

  const emit = useCallback((next: string[]) => {
    const full = joinBlocks(next)
    emitted.current = full
    history.text = full
    onChange(full)
  }, [onChange, history])

  /** 修改前记一步；同一段里连续输入（间隔 600ms 内）合并为一步。 */
  const record = (before: Cursor, typingRow?: number) => {
    const now = Date.now()
    const merge = typingRow !== undefined && history.typing?.row === typingRow && now - history.typing.at < 600
    if (!merge) history.undo.push({ blocks, active: before })
    if (history.undo.length > 500) history.undo.shift()
    history.redo = []
    history.typing = typingRow === undefined ? null : { row: typingRow, at: now }
  }

  const travel = (back: boolean) => {
    const step = (back ? history.undo : history.redo).pop()
    if (!step) return
    ;(back ? history.redo : history.undo).push({ blocks, active })
    history.typing = null
    window.getSelection()?.removeAllRanges()
    selection.clear()
    setBlocks(step.blocks)
    setActive(step.active && step.active.index < step.blocks.length ? step.active : null)
    setGeneration((g) => g + 1)
    emit(step.blocks)
  }

  const edit = (i: number, value: string, caretBefore: number) => {
    record({ index: i, caret: caretBefore }, i)
    const next = blocks.slice()
    next[i] = value
    setBlocks(next)
    emit(next)
  }

  const shownOrder = (list: string[]) => {
    const all = list.map((_, i) => i)
    return inline ? footnotesLast(all, (i) => list[i]) : all
  }
  const order = shownOrder(blocks)

  /** 结束段内编辑并整理（空段删除，段内空行拆段）。 */
  const finishEditing = () => {
    if (!active) return { blocks, order, map: (p: Point) => p }
    const r = settleRow(blocks, active.index)
    if (r.blocks !== blocks) { setBlocks(r.blocks); emit(r.blocks) }
    setActive(null)
    return { blocks: r.blocks, order: shownOrder(r.blocks), map: r.map }
  }

  const activate = (j: number, caret: number) => {
    if (active?.index === j) return
    selection.clear()
    let target: Point = { row: j, off: caret }
    if (active) target = finishEditing().map({ row: j, off: Math.max(0, caret) })
    setActive({ index: target.row, caret: caret < 0 ? caret : target.off })
    if (!aligned) requestAnimationFrame(() => previewCol.current?.querySelector(`[data-row="${target.row}"]`)?.scrollIntoView({ block: 'start', behavior: 'smooth' }))
  }
  const scrollToRow = (j: number) => requestAnimationFrame(() => wrap.current?.querySelector(`[data-src="${j}"]`)?.scrollIntoView({ block: 'nearest' }))

  /** 结构性改动（跨段删改、合并）之后：记历史、写回、光标落在指定处。 */
  const restructure = (next: string[], caret: Point, before: Cursor) => {
    if (next !== blocks) {
      record(before)
      setBlocks(next)
      emit(next)
    }
    setActive({ index: caret.row, caret: caret.off })
    setGeneration((g) => g + 1)
    scrollToRow(caret.row)
  }

  const selection = useRowSelection({
    wrap, blocks, order,
    editing: () => {
      if (!active) return null
      const at = view.current?.state.selection.main.anchor ?? blocks[active.index].length
      return { row: active.index, off: at }
    },
    finishEditing,
    edit: (at) => { activate(at.row, at.off); scrollToRow(at.row) },
    replace: (sel: Sel, insert) => {
      const from = sel.anchor.row
      const r = replaceSelection(blocks, order, sel, insert)
      restructure(r.blocks, r.caret, { index: from, caret: sel.anchor.off })
    }
  })

  const edges: Edges = {
    nav(dir) {
      if (!active) return
      const j = order[order.indexOf(active.index) + dir]
      if (j === undefined) return
      activate(j, dir === 1 ? 0 : -1)
      scrollToRow(j)
    },
    merge(dir) {
      if (!active) return
      const row = dir < 0 ? active.index : order[order.indexOf(active.index) + 1]
      if (row === undefined) return
      const r = mergeUp(blocks, order, row)
      if (r) restructure(r.blocks, r.caret, { index: active.index, caret: dir < 0 ? 0 : blocks[active.index].length })
    },
    extend(anchor, head, move) {
      if (active) selection.extendFromEditor({ row: active.index, off: anchor }, { row: active.index, off: head }, move)
    }
  }

  /** 结束编辑，回到渲染结果。 */
  const close = () => void finishEditing()
  const global = useRef({ active, travel, close, selectAll: selection.selectAll })
  global.current = { active, travel, close, selectAll: selection.selectAll }
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!documentOwnsKeys()) return
      const c = global.current
      const mod = e.metaKey || e.ctrlKey
      const inEditor = !!document.activeElement?.closest('.yi-row-cm')
      if (mod && e.key.toLowerCase() === 'z') {
        // ⌘Z / ⇧⌘Z：整篇撤销与重做
        e.preventDefault()
        c.travel(!e.shiftKey)
      } else if (isSelectAll(e)) {
        // ⌘A：正在编辑时先选本段（交给编辑器），本段已经全选了再按一次选全文
        const state = inEditor ? view.current?.state : undefined
        if (state && !(state.selection.main.from === 0 && state.selection.main.to === state.doc.length)) return
        e.preventDefault()
        e.stopPropagation()
        c.selectAll()
      } else if (e.key === 'Escape' && inline && c.active && inEditor) c.close()
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [inline])

  // 查找跳到某段：结束编辑，让要标出匹配的那段是纯文本
  useEffect(() => { if (reveal) { selection.clear(); close() } }, [reveal])
  const start = () => {
    setBlocks([''])
    history.typing = null
    setActive({ index: 0, caret: 0 })
  }

  const source = (text: string, i: number) =>
    active?.index === i ? (
      <ActiveCell key={generation} value={text} caret={active.caret} viewRef={view} onChange={(v, before) => edit(i, v, before)} edges={edges} />
    ) : (
      <pre
        data-pre={i}
        className="yi-row-src cursor-text"
        onClick={(e) => { if (!selection.justDragged()) activate(i, caretFromPoint(e.currentTarget, e.clientX, e.clientY)) }}
      >{text}</pre>
    )

  if (!blocks.length)
    return (
      <div ref={attach} className="flex h-full items-center justify-center">
        <button className="text-muted-foreground hover:text-foreground text-sm underline underline-offset-4" onClick={start}>文档是空的，点这里开始写</button>
      </div>
    )

  const lazy = '[content-visibility:auto] [contain-intrinsic-size:auto_6rem]'
  const rowCls = 'border-b border-dashed last:border-0 ' + lazy // 对齐模式：每段以虚线分隔；独立滚动时没有对齐关系，不画横线
  // 阅读版式里被选中的段落显示源码
  const covered = new Set(selection.sel ? orderedRange(order, selection.sel).rows : [])
  if (inline)
    return (
      <div className="h-full">
        {/* 代理框是 fixed 定位，放在缩放层外面 */}
        {selection.element}
        <ZoomBadge zoom={zoom} />
        <Zoomable expandable ref={attach} zoom={zoom} memory={`${docId}/source`} className="yi-inline h-full" onClick={(e) => { if ((e.target === e.currentTarget || (e.target as Element).hasAttribute('data-stage')) && !selection.justDragged()) close() }}>
        <div className="reading-column px-6 py-6">
          {order.map((i) => (
            <div
              key={i}
              data-src={i}
              data-block={i}
              className={cn('cursor-text rounded-md px-2 py-2', lazy, active?.index === i && '[content-visibility:visible]')}
              onClick={(e) => {
                if (active?.index === i || selection.justDragged() || (e.target as HTMLElement).closest('a') || window.getSelection()?.isCollapsed === false) return
                activate(i, -1)
              }}
            >
              {active?.index === i || reveal?.row === i || covered.has(i) ? source(blocks[i], i) : <Preview docId={docId} text={blocks[i]} />}
            </div>
          ))}
          <div className="h-24" />
        </div>
        </Zoomable>
      </div>
    )

  return (
    <div ref={attach} className="relative h-full" {...columnSelect}>
      {selection.element}
      {!narrow && <SplitHandle split={split} />}
      {aligned ? (
        <div className="h-full overflow-auto">
          {blocks.map((b, i) => (
            <section key={i} data-row={i} style={narrow ? undefined : split.rows} className={cn(rowCls, narrow ? 'flex flex-col' : 'grid')}>
              {narrow ? (
                <div className="flex"><Gutter index={i} active={active?.index === i} /><div data-src={i} data-col="a" className="min-w-0 flex-1 py-4 pr-4">{source(b, i)}</div></div>
              ) : (
                <>
                  <Gutter index={i} active={active?.index === i} />
                  <div data-src={i} data-col="a" className="min-w-0 px-6 py-4">{source(b, i)}</div>
                </>
              )}
              <div data-col="b" className={cn('cursor-text', narrow ? 'border-t border-dashed py-4 pr-4 pl-12' : 'border-l px-6 py-4')} onClick={() => { if (!selection.justDragged() && window.getSelection()?.isCollapsed !== false) activate(i, -1) }}>
                <Preview docId={docId} text={b} />
              </div>
            </section>
          ))}
          <div className="h-24" />
        </div>
      ) : (
        <div className="grid h-full" style={split.columns}>
          <div data-col="a" className="min-h-0 overflow-auto">
            {blocks.map((b, i) => (
              <div key={i} data-src={i} className={cn('flex pr-6', lazy)}>
                <Gutter index={i} active={active?.index === i} />
                <div className="min-w-0 flex-1 py-4">{source(b, i)}</div>
              </div>
            ))}
            <div className="h-24" />
          </div>
          <div ref={previewCol} data-col="b" className="min-h-0 overflow-auto border-l">
            {blocks.map((b, i) => (
              <div key={i} data-row={i} className={cn('cursor-text px-6 py-4', lazy)} onClick={() => { if (!selection.justDragged() && window.getSelection()?.isCollapsed !== false) activate(i, -1) }}>
                <Preview docId={docId} text={b} />
              </div>
            ))}
            <div className="h-24" />
          </div>
        </div>
      )}
    </div>
  )
}
