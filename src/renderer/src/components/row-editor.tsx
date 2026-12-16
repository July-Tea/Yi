import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import CodeMirror from '@uiw/react-codemirror'
import { EditorView } from '@codemirror/view'
import { Prec } from '@codemirror/state'
import { markdown } from '@codemirror/lang-markdown'
import { languages } from '@codemirror/language-data'
import { footnotesLast } from '@shared/footnotes'
import { splitParagraphs } from '@shared/paragraphs'
import { Markdown } from '@/components/markdown'
import { sourceHighlight } from '@/lib/source-theme'
import { cn } from '@/lib/utils'
import { columnSelect, SplitHandle, useSplit } from '@/components/split'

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

/** 正在编辑的那一段：真正的 CodeMirror，其余段落是同样排版的纯文本，点一下才切换。 */
function ActiveCell({ value, caret, onChange, onNav }: { value: string; caret: number; onChange(v: string, caretBefore: number): void; onNav(dir: -1 | 1): void }) {
  const nav = useRef(onNav)
  nav.current = onNav
  const extensions = useMemo(
    () => [
      markdown({ codeLanguages: languages }),
      EditorView.lineWrapping,
      sourceHighlight,
      Prec.highest(EditorView.domEventHandlers({
        keydown: (e, view) => {
          if (e.metaKey || e.ctrlKey || e.altKey || e.shiftKey || (e.key !== 'ArrowUp' && e.key !== 'ArrowDown')) return false
          const sel = view.state.selection.main
          if (!sel.empty) return false
          // 光标在本段第一/最后一个视觉行（自动换行也算）时，↑↓ 才跨段
          const here = view.coordsAtPos(sel.head)
          const first = view.coordsAtPos(0)
          const last = view.coordsAtPos(view.state.doc.length)
          if (!here || !first || !last) return false
          if (e.key === 'ArrowUp' && here.top <= first.top + 2) { e.preventDefault(); nav.current(-1); return true }
          if (e.key === 'ArrowDown' && here.top >= last.top - 2) { e.preventDefault(); nav.current(1); return true }
          return false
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
      onCreateEditor={(v) => v.dispatch({ selection: { anchor: Math.min(caret < 0 ? v.state.doc.length : caret, v.state.doc.length) } })}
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

type Point = { row: number; off: number }
type Span = { from: Point; to: Point }

/** DOM 边界点 → （第几段，段内字符偏移）；不在源码段落里则返回 null。 */
function boundary(node: Node, offset: number): Point | null {
  const el = node.nodeType === Node.TEXT_NODE ? node.parentElement : (node as Element)
  const pre = el?.closest<HTMLElement>('[data-pre]')
  if (!pre) return null
  const len = pre.textContent?.length ?? 0
  return { row: Number(pre.dataset.pre), off: node.nodeType === Node.TEXT_NODE ? offset : offset > 0 ? len : 0 }
}

/** 当前浏览器选区（非空、且两端都在源码段落里）对应的跨段范围。 */
function selectedSpan(): Span | null {
  const sel = window.getSelection()
  if (!sel || sel.isCollapsed || !sel.rangeCount) return null
  const r = sel.getRangeAt(0)
  const a = boundary(r.startContainer, r.startOffset)
  const b = boundary(r.endContainer, r.endOffset)
  return a && b ? { from: a, to: b } : null
}

type Cursor = { index: number; caret: number } | null
type Step = { blocks: string[]; active: Cursor }
/** 整篇文档的撤销历史（跨段落）；text 是历史对应的最新内容，对不上说明被别处改过。 */
export type History = { undo: Step[]; redo: Step[]; text: string | null; typing: { row: number; at: number } | null }
export const newHistory = (): History => ({ undo: [], redo: [], text: null, typing: null })

/** inline：单栏阅读版式（原文页用），渲染结果即正文，点哪段哪段变成源码。 */
export function RowEditor({ docId, text, onChange, linked, history, inline }: { docId: string; text: string; onChange(v: string): void; linked: boolean; history: History; inline?: boolean }) {
  const [blocks, setBlocks] = useState<string[]>(() => splitParagraphs(text))
  const [active, setActive] = useState<{ index: number; caret: number } | null>(null)
  const emitted = useRef(text)
  const wrap = useRef<HTMLDivElement>(null)
  const previewCol = useRef<HTMLDivElement>(null)
  const [width, setWidth] = useState(1000)
  const [generation, setGeneration] = useState(0) // 撤销/重做后重建编辑器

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
  }, [text])
  useEffect(() => {
    const el = wrap.current
    if (!el) return
    const ro = new ResizeObserver(([e]) => setWidth(e.contentRect.width))
    ro.observe(el)
    return () => ro.disconnect()
  }, [])
  const narrow = width < NARROW
  const aligned = linked || narrow
  const split = useSplit()

  const emit = useCallback((next: string[]) => {
    const full = next.length ? next.join('\n\n') + '\n' : ''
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

  /** 离开某段时整理：空段删除，段内的空行拆成新的段落。返回整理后的段落与行号偏移。 */
  const settle = (list: string[], i: number): { list: string[]; shift: (j: number) => number } => {
    const parts = splitParagraphs(list[i] ?? '')
    if (parts.length === 1 && parts[0] === list[i]) return { list, shift: (j) => j }
    const next = [...list.slice(0, i), ...parts, ...list.slice(i + 1)]
    const delta = parts.length - 1
    return { list: next, shift: (j) => (j > i ? j + delta : j) }
  }

  const activate = (j: number, caret: number) => {
    if (active?.index === j) return
    let list = blocks
    let target = j
    if (active) {
      const r = settle(blocks, active.index)
      list = r.list
      target = r.shift(j)
      if (list !== blocks) { setBlocks(list); emit(list) }
    }
    setActive({ index: target, caret })
    if (!aligned) requestAnimationFrame(() => previewCol.current?.querySelector(`[data-row="${target}"]`)?.scrollIntoView({ block: 'start', behavior: 'smooth' }))
  }

  const move = (dir: -1 | 1) => {
    if (!active) return
    const order = blocks.map((_, i) => i)
    const shown = inline ? footnotesLast(order, (i) => blocks[i]) : order
    const j = shown[shown.indexOf(active.index) + dir]
    if (j === undefined) return
    activate(j, dir === 1 ? 0 : -1)
    requestAnimationFrame(() => wrap.current?.querySelector(`[data-src="${j}"]`)?.scrollIntoView({ block: 'nearest' }))
  }

  // ── 跨段选择：未激活的段落是普通文本，可以像网页一样拖选多段；复制/剪切/删除/替换由这里接管 ──
  const textOf = (sp: Span) => {
    const { from, to } = sp
    if (from.row === to.row) return blocks[from.row].slice(from.off, to.off)
    return [blocks[from.row].slice(from.off), ...blocks.slice(from.row + 1, to.row), blocks[to.row].slice(0, to.off)].join('\n\n')
  }
  /** 用 insert 替换选中范围，合并成一段后在插入内容之后放光标。 */
  const replaceSpan = (sp: Span, insert: string) => {
    const { from, to } = sp
    const merged = blocks[from.row].slice(0, from.off) + insert + blocks[to.row].slice(to.off)
    const next = [...blocks.slice(0, from.row), merged, ...blocks.slice(to.row + 1)]
    record({ index: from.row, caret: from.off })
    window.getSelection()?.removeAllRanges()
    if (!merged.trim()) next.splice(from.row, 1)
    setBlocks(next)
    emit(next)
    setActive(merged.trim() ? { index: from.row, caret: from.off + insert.length } : null)
  }
  /** 结束编辑，回到渲染结果。 */
  const close = () => {
    if (!active) return
    const r = settle(blocks, active.index)
    if (r.list !== blocks) { setBlocks(r.list); emit(r.list) }
    setActive(null)
  }
  const blocksRef = useRef({ blocks, active, textOf, replaceSpan, activate, travel, close })
  blocksRef.current = { blocks, active, textOf, replaceSpan, activate, travel, close }
  useEffect(() => {
    const inRows = (t: EventTarget | null) => t instanceof Node && !!wrap.current?.contains(t)
    const inEditor = () => !!document.activeElement?.closest('.yi-row-cm')
    const onKey = (e: KeyboardEvent) => {
      const c = blocksRef.current
      const mod = e.metaKey || e.ctrlKey
      // ⌘Z / ⇧⌘Z：整篇撤销与重做
      if (mod && e.key.toLowerCase() === 'z') {
        if (document.activeElement instanceof HTMLInputElement || document.activeElement instanceof HTMLTextAreaElement) return
        e.preventDefault()
        c.travel(!e.shiftKey)
        return
      }
      // ⌘A：选中全部段落的源码（先结束正在编辑的段）
      if (e.key === 'Escape' && inline && c.active && inEditor()) { c.close(); return }
      if (mod && !inline && !e.shiftKey && e.key.toLowerCase() === 'a' && (inRows(e.target) || inRows(document.activeElement) || document.activeElement === document.body)) {
        if (document.activeElement instanceof HTMLInputElement || document.activeElement instanceof HTMLTextAreaElement) return
        e.preventDefault()
        if (c.active) { const r = settle(c.blocks, c.active.index); if (r.list !== c.blocks) { setBlocks(r.list); emit(r.list) } setActive(null) }
        requestAnimationFrame(() => {
          const pres = wrap.current?.querySelectorAll<HTMLElement>('[data-pre]')
          if (!pres?.length) return
          const range = document.createRange()
          range.setStart(pres[0], 0)
          range.setEnd(pres[pres.length - 1], pres[pres.length - 1].childNodes.length)
          const sel = window.getSelection()
          sel?.removeAllRanges(); sel?.addRange(range)
        })
        return
      }
      if (inEditor()) return
      const sp = selectedSpan()
      if (!sp || mod) return
      if (e.key === 'Escape') { window.getSelection()?.removeAllRanges(); return }
      if (e.key === 'Shift' || e.key === 'Meta' || e.key === 'Control' || e.key === 'Alt') return
      e.preventDefault()
      if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') { window.getSelection()?.removeAllRanges(); c.activate(sp.from.row, sp.from.off); return }
      if (e.key === 'ArrowRight' || e.key === 'ArrowDown') { window.getSelection()?.removeAllRanges(); c.activate(sp.to.row, sp.to.off); return }
      if (e.key === 'Backspace' || e.key === 'Delete') c.replaceSpan(sp, '')
      else if (e.key.length === 1 && !e.isComposing) c.replaceSpan(sp, e.key)
      else c.replaceSpan(sp, '') // 输入法等：先清掉选中内容并把光标放好，再继续输入
    }
    const onCopy = (e: ClipboardEvent) => {
      const sp = selectedSpan()
      if (!sp || inEditor() || !inRows(e.target) && !inRows(document.activeElement) && document.activeElement !== document.body) return
      e.preventDefault()
      e.clipboardData?.setData('text/plain', blocksRef.current.textOf(sp))
    }
    const onCut = (e: ClipboardEvent) => {
      const sp = selectedSpan()
      if (!sp || inEditor()) return
      e.preventDefault()
      e.clipboardData?.setData('text/plain', blocksRef.current.textOf(sp))
      blocksRef.current.replaceSpan(sp, '')
    }
    const onPaste = (e: ClipboardEvent) => {
      const sp = selectedSpan()
      if (!sp || inEditor()) return
      e.preventDefault()
      blocksRef.current.replaceSpan(sp, e.clipboardData?.getData('text/plain') ?? '')
    }
    window.addEventListener('keydown', onKey)
    document.addEventListener('copy', onCopy)
    document.addEventListener('cut', onCut)
    document.addEventListener('paste', onPaste)
    return () => {
      window.removeEventListener('keydown', onKey)
      document.removeEventListener('copy', onCopy)
      document.removeEventListener('cut', onCut)
      document.removeEventListener('paste', onPaste)
    }
  }, [emit])

  const start = () => {
    setBlocks([''])
    history.typing = null
    setActive({ index: 0, caret: 0 })
  }

  const source = (text: string, i: number) =>
    active?.index === i ? (
      <ActiveCell key={generation} value={text} caret={active.caret} onChange={(v, before) => edit(i, v, before)} onNav={move} />
    ) : (
      <pre
        data-pre={i}
        className="yi-row-src cursor-text"
        onMouseDown={() => { if (active) { const r = settle(blocks, active.index); if (r.list !== blocks) { setBlocks(r.list); emit(r.list) } setActive(null) } }}
        onClick={(e) => { if (window.getSelection()?.isCollapsed !== false) activate(i, caretFromPoint(e.currentTarget, e.clientX, e.clientY)) }}
      >{text}</pre>
    )

  if (!blocks.length)
    return (
      <div ref={wrap} className="flex h-full items-center justify-center">
        <button className="text-muted-foreground hover:text-foreground text-sm underline underline-offset-4" onClick={start}>文档是空的，点这里开始写</button>
      </div>
    )

  const lazy = '[content-visibility:auto] [contain-intrinsic-size:auto_6rem]'
  const rowCls = 'border-b border-dashed last:border-0 ' + lazy // 对齐模式：每段以虚线分隔；独立滚动时没有对齐关系，不画横线
  if (inline)
    return (
      <div ref={wrap} className="yi-inline h-full overflow-auto" onClick={(e) => { if (e.target === e.currentTarget) close() }}>
        <div className="mx-auto max-w-3xl px-6 py-6">
          {footnotesLast(blocks.map((b, i) => ({ b, i })), (x) => x.b).map(({ b, i }) => (
            <div
              key={i}
              data-src={i}
              data-block={i}
              className={cn('cursor-text rounded-md px-2 py-2', lazy, active?.index === i && 'bg-muted/50 [content-visibility:visible]')}
              onClick={(e) => {
                if (active?.index === i || (e.target as HTMLElement).closest('a') || window.getSelection()?.isCollapsed === false) return
                activate(i, -1)
              }}
            >
              {active?.index === i ? source(b, i) : <Preview docId={docId} text={b} />}
            </div>
          ))}
          <div className="h-24" />
        </div>
      </div>
    )

  return (
    <div ref={wrap} className="relative h-full" {...columnSelect}>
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
              <div data-col="b" className={cn('cursor-text', narrow ? 'border-t border-dashed py-4 pr-4 pl-12' : 'border-l px-6 py-4')} onClick={() => { if (window.getSelection()?.isCollapsed !== false) activate(i, -1) }}>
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
              <div key={i} data-row={i} className={cn('cursor-text px-6 py-4', lazy)} onClick={() => { if (window.getSelection()?.isCollapsed !== false) activate(i, -1) }}>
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
