/**
 * 文档内查找与替换（⌘F / ⌥⌘F）。三种匹配对象：
 * - units：按段给出的 Markdown 源码或译文，替换改的就是它们；页面上用 pre[data-pre] 精确标出当前一处
 * - 纯源码编辑器：按全文匹配（它只渲染可见行）
 * - 其余：按页面上显示的文字匹配，只能查找
 */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode, type RefObject } from 'react'
import { EditorView } from '@codemirror/view'
import { undo } from '@codemirror/commands'
import { CaseSensitive, ChevronDown, ChevronRight, ChevronUp, Regex, Replace, ReplaceAll, WholeWord, X } from 'lucide-react'
import { toast } from 'sonner'
import { compile, expand, replaceHits, type Hit, type SearchOptions } from '@shared/search'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { cn } from '@/lib/utils'
import { cardOfRange, cardOfSource, offerHits, topOf } from '@/lib/scroll-marks'

export type Unit = { key: number; text: string }
export type Change = { key: number; text: string }
/** 撤销一次替换；内容此后又改过就不动，返回 false。 */
export type Undo = () => boolean | Promise<boolean>
/** ⌘F / ⌥⌘F 每按一次 n 加一；seed 是按下时选中的文字。 */
export type FindRequest = { n: number; seed: string }

type Found = Hit & { key?: number; range?: Range }

/** 不参与查找：段号与按钮、公式的隐藏副本、PDF 页面（只渲染了附近几页）。 */
const SKIP = '.select-none, button, [data-side-cards], .katex-mathml, .react-pdf__Document'
/** 按段匹配时，这些渲染出来的区域也顺带标出匹配处。 */
const RENDERED = '[data-col="b"], [data-block]'
export const TOAST = 'yi-replace'

let lastQuery = ''
const loadOptions = (): SearchOptions => {
  const none = { caseSensitive: false, wholeWord: false, regex: false }
  try { return { ...none, ...JSON.parse(localStorage.getItem('yi.find') ?? '{}') } } catch { return none }
}

export function domHits(root: HTMLElement, find: (text: string) => Hit[], accept: (el: Element) => boolean = () => true): Found[] {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, { acceptNode: (n) => (!n.parentElement || n.parentElement.closest(SKIP) || !accept(n.parentElement) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT) })
  const nodes: { node: Text; start: number }[] = []
  let text = ''
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    nodes.push({ node: n as Text, start: text.length })
    text += (n as Text).data
  }
  let k = 0
  const locate = (at: number, end: boolean) => {
    while (k > 0 && nodes[k].start > at) k--
    while (k < nodes.length - 1 && (end ? nodes[k + 1].start < at : nodes[k + 1].start <= at)) k++
    return [nodes[k].node, at - nodes[k].start] as const
  }
  return find(text).map((hit) => {
    const range = document.createRange()
    range.setStart(...locate(hit.start, false))
    range.setEnd(...locate(hit.end, true))
    return { ...hit, range }
  })
}

const preOf = (root: HTMLElement, key: number) => root.querySelector<HTMLElement>(`pre[data-pre="${key}"]`)

function unitRange(root: HTMLElement, hit: Found): Range | undefined {
  const node = preOf(root, hit.key!)?.firstChild
  if (!node || (node.textContent?.length ?? 0) < hit.end) return
  const range = document.createRange()
  range.setStart(node, hit.start)
  range.setEnd(node, hit.end)
  return range
}

/** 整篇是一个 CodeMirror 的源码模式。 */
const sourceView = (root: HTMLElement) => {
  const el = root.querySelector<HTMLElement>('.yi-editor:not(.yi-row-cm) .cm-editor')
  return el ? EditorView.findFromDOM(el) : null
}

/** 把匹配处滚到所在滚动区的中部；已经看得见就不动。 */
export function scrollToRange(range: Range) {
  const start = range.startContainer.parentElement
  if (!start) return
  let box: HTMLElement | null = start
  while (box && !(box.scrollHeight > box.clientHeight && /auto|scroll/.test(getComputedStyle(box).overflowY))) box = box.parentElement
  if (!box) return
  const hidden = () => {
    const r = range.getBoundingClientRect()
    const b = box.getBoundingClientRect()
    return r.height === 0 || r.top < b.top + 48 || r.bottom > b.bottom - 24
  }
  if (!hidden()) return
  start.scrollIntoView({ block: 'center' }) // 屏外段落是懒排版的，先让它排出来
  const r = range.getBoundingClientRect()
  if (hidden()) box.scrollTop += r.top - box.getBoundingClientRect().top - box.clientHeight / 2
  // 周围的段落接着排出来，可能把它挤出去：头两帧再各看一眼，期间人滚动了就不管
  let at = box.scrollTop
  let left = 2
  const again = () => {
    if (!start.isConnected || Math.abs(box.scrollTop - at) > 2) return
    if (hidden()) { start.scrollIntoView({ block: 'center' }); at = box.scrollTop }
    if (--left) requestAnimationFrame(again)
  }
  requestAnimationFrame(again)
}

function Action({ label, pressed, disabled, onClick, children }: { label: string; pressed?: boolean; disabled?: boolean; onClick(): void; children: ReactNode }) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button size="icon" variant="ghost" className={cn('size-7', pressed && 'bg-signal/20 text-signal hover:bg-signal/25 hover:text-signal')} aria-label={label.replace(/（.*/, '')} aria-pressed={pressed} disabled={disabled}
          onMouseDown={(e) => e.preventDefault()} onClick={onClick}>{children}</Button>
      </TooltipTrigger>
      <TooltipContent side="bottom">{label}</TooltipContent>
    </Tooltip>
  )
}

export function FindBar({ root, request, units, replacing, canReplace, note, onToggleReplace, onReplace, onReveal, onClose }: {
  root: RefObject<HTMLDivElement | null>
  request: FindRequest
  units: Unit[] | null
  replacing: boolean
  /** 当前页面能不能展开替换（预览页会先切到编辑） */
  canReplace: boolean
  note?: string
  onToggleReplace(): void
  onReplace(changes: Change[]): Promise<Undo>
  onReveal(key: number | null): void
  onClose(): void
}) {
  const [query, setQuery] = useState(() => request.seed || lastQuery)
  const [template, setTemplate] = useState('')
  const [options, setOptions] = useState(loadOptions)
  const [{ found, at }, setResult] = useState<{ found: Found[]; at: number }>({ found: [], at: 0 })
  const [version, setVersion] = useState(0) // 页面内容变了
  const [tick, setTick] = useState(0) // 要求重新标出并滚动到当前一处
  const [busy, setBusy] = useState(false)
  const input = useRef<HTMLInputElement>(null)
  const replaceInput = useRef<HTMLInputElement>(null)
  const jump = useRef(true) // 下一次匹配结果要滚过去
  const scroll = useRef(false)
  const bySource = useRef(units !== null)
  const anchor = useRef<{ key?: number; offset: number } | null>(null) // 替换后从这里往后找下一处
  const undos = useRef<Undo[]>([]) // 输入框里按 ⌘Z 撤销刚做的替换

  const matcher = useMemo(() => compile(query, options), [query, options])
  const count = found.length

  useEffect(() => { lastQuery = query }, [query])
  useEffect(() => localStorage.setItem('yi.find', JSON.stringify(options)), [options])
  useEffect(() => {
    if (request.seed && request.seed !== query) { jump.current = true; setQuery(request.seed) }
    input.current?.select()
  }, [request])

  useEffect(() => {
    const el = root.current
    if (!el) return
    let frame = 0
    const observer = new MutationObserver(() => { window.clearTimeout(frame); frame = window.setTimeout(() => setVersion((v) => v + 1), 100) })
    observer.observe(el, { childList: true, subtree: true, characterData: true })
    return () => { window.clearTimeout(frame); observer.disconnect() }
  }, [root])

  const goto = useCallback((list: Found[], i: number) => {
    const el = root.current
    const hit = list[i]
    if (!el || !hit) return
    scroll.current = true
    if (hit.key !== undefined) onReveal(hit.key)
    else if (!hit.range) sourceView(el)?.dispatch({ selection: { anchor: hit.start, head: hit.end }, effects: EditorView.scrollIntoView(hit.start, { y: 'center' }) })
    setTick((t) => t + 1)
  }, [root, onReveal])

  useLayoutEffect(() => {
    const el = root.current
    if (!el) return
    const view = units ? null : sourceView(el)
    // 匹配对象换了（展开替换、换页签）：重新定位到当前一处
    if (bySource.current !== (units !== null)) { bySource.current = units !== null; jump.current = true }
    const next: Found[] = units
      ? units.flatMap((u) => matcher.find(u.text).map((h) => ({ ...h, key: u.key })))
      : view ? matcher.find(view.state.doc.toString()) : domHits(el, matcher.find)

    let i = Math.min(at, Math.max(0, next.length - 1))
    const from = anchor.current
    if (from) {
      const order = (key?: number) => (units ? units.findIndex((u) => u.key === key) : 0)
      const after = next.findIndex((h) => order(h.key) > order(from.key) || (order(h.key) === order(from.key) && h.start >= from.offset))
      i = Math.max(0, after)
      anchor.current = null
    } else if (jump.current) {
      // 改了查询词：从眼前的位置往后找，而不是跳回文首
      const top = el.getBoundingClientRect().top
      const first = next.findIndex((h) => {
        if (view) return h.start >= view.viewport.from
        const target = h.range ?? el.querySelector(`[data-src="${h.key}"], [data-block="${h.key}"], [data-unit="${h.key}"]`)
        return !!target && target.getBoundingClientRect().bottom > top
      })
      i = Math.max(0, first)
    }
    setResult({ found: next, at: i })
    if (!next.length) onReveal(null)
    // 只在用户改关键词或替换后滚动；页面自己变化时原地更新高亮
    if (jump.current && next.length) { jump.current = false; goto(next, i) }
    if (query) jump.current = false
  }, [matcher, units, version, root])

  useLayoutEffect(() => {
    const el = root.current
    if (!el) return
    CSS.highlights.delete('yi-find')
    CSS.highlights.delete('yi-find-now')
    const hit = found[at]
    let all: Range[] = []
    let now: Range | undefined
    if (units) {
      all = found.flatMap((h) => unitRange(el, h) ?? [])
      all.push(...domHits(el, matcher.find, (p) => !!p.closest(RENDERED) && !p.closest('pre[data-pre]')).map((h) => h.range!))
      now = hit && unitRange(el, hit)
    } else {
      all = found.flatMap((h) => h.range ?? [])
      now = hit?.range
    }
    if (all.length) CSS.highlights.set('yi-find', new Highlight(...all))
    if (!now) return
    const current = new Highlight(now)
    current.priority = 1
    CSS.highlights.set('yi-find-now', current)
    if (scroll.current) { scroll.current = false; scrollToRange(now) }
  }, [found, at, tick, version])

  // 滚动条上标出每一处；点了滚过去，也把它设成当前一处
  useEffect(() => {
    const el = root.current
    if (!el || !found.length) return
    const view = units ? null : sourceView(el)
    const now = (i: number) => () => { setResult({ found, at: i }); if (found[i].key !== undefined) onReveal(found[i].key!) }
    if (view) return offerHits(found.map((h, i) => ({
      inside: view.dom, now: i === at, pick: () => { now(i)(); view.dispatch({ selection: { anchor: h.start, head: h.end } }) },
      top: () => view.documentTop + view.lineBlockAt(Math.min(h.start, view.state.doc.length)).top,
      card: () => { const line = view.state.doc.lineAt(Math.min(h.start, view.state.doc.length)); return cardOfSource(line.text, h.start - line.from, h.end - line.from) }
    })))
    if (!units) return offerHits(found.flatMap((h, i) => (h.range ? [{ inside: h.range.startContainer, now: i === at, pick: now(i), top: () => topOf(h.range!), card: () => cardOfRange(h.range!) }] : [])))
    const rows = new Map<string, Element>()
    el.querySelectorAll<HTMLElement>('[data-unit], [data-block], [data-src]').forEach((r) => rows.set((r.dataset.src ?? r.dataset.block ?? r.dataset.unit)!, r))
    const texts = new Map(units.map((u) => [u.key, u.text]))
    return offerHits(found.flatMap((h, i) => {
      const row = rows.get(String(h.key))
      const text = texts.get(h.key!) ?? ''
      const place = () => { const range = unitRange(el, h); return range ? topOf(range) : topOf(row!, h.start / Math.max(1, text.length)) }
      return row ? [{ inside: row, now: i === at, pick: now(i), top: place, card: () => cardOfSource(text, h.start, h.end) }] : []
    }))
  }, [found, at, units, version, root, onReveal])

  useEffect(() => () => { CSS.highlights.delete('yi-find'); CSS.highlights.delete('yi-find-now') }, [])

  const step = useCallback((d: number) => {
    if (!count) return
    const i = (at + d + count) % count
    setResult({ found, at: i })
    goto(found, i)
  }, [count, at, found, goto])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || e.altKey || e.key.toLowerCase() !== 'g') return
      e.preventDefault()
      step(e.shiftKey ? -1 : 1)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [step])

  const view = !units && root.current ? sourceView(root.current) : null
  const editable = (units !== null || view !== null) && !busy

  const replace = async (all: boolean) => {
    const hit = found[at]
    if (!editable || !hit) return
    const targets = all ? found : [hit]
    const inserted = expand(template, hit, options.regex)
    let revert: Undo
    setBusy(true)
    try {
      if (units) {
        const changes = units.flatMap((u) => {
          const mine = targets.filter((h) => h.key === u.key)
          return mine.length ? [{ key: u.key, text: replaceHits(u.text, mine, template, options.regex) }] : []
        })
        if (!all) { anchor.current = { key: hit.key, offset: hit.start + inserted.length }; jump.current = true }
        revert = await onReplace(changes)
      } else {
        if (!all) { anchor.current = { offset: hit.start + inserted.length }; jump.current = true }
        view!.dispatch({ changes: targets.map((h) => ({ from: h.start, to: h.end, insert: expand(template, h, options.regex) })), userEvent: 'input.replace' })
        const after = view!.state.doc
        revert = () => view!.dom.isConnected && view!.state.doc === after && undo(view!)
        setVersion((v) => v + 1)
      }
    } catch (e) {
      anchor.current = null
      toast.error('替换失败', { description: e instanceof Error ? e.message.replace(/^Error invoking remote method.*?Error: /, '') : String(e) })
      return
    } finally {
      setBusy(false)
    }
    undos.current.push(revert)
    if (all) toast(`已替换 ${targets.length} 处`, { id: TOAST, duration: 8000, action: { label: '撤销', onClick: () => void runUndo(revert) } })
  }

  const runUndo = async (revert: Undo) => {
    undos.current = undos.current.filter((u) => u !== revert)
    toast.dismiss(TOAST)
    if (!(await revert())) toast.error('内容在替换之后又改过，无法撤销')
  }

  const toggle = (name: keyof SearchOptions) => { jump.current = true; setOptions((o) => ({ ...o, [name]: !o[name] })) }

  const onKeyDown = (e: ReactKeyboardEvent) => {
    if (e.nativeEvent.isComposing) return
    const mod = e.metaKey || e.ctrlKey
    if (e.key === 'Escape') { e.preventDefault(); onClose(); return }
    if (mod && e.altKey) {
      const name = ({ KeyC: 'caseSensitive', KeyW: 'wholeWord', KeyR: 'regex' } as const)[e.code as 'KeyC']
      if (name) { e.preventDefault(); toggle(name) }
    } else if (mod && !e.shiftKey && e.key.toLowerCase() === 'z' && undos.current.length) {
      e.preventDefault()
      void runUndo(undos.current[undos.current.length - 1])
    } else if (e.key === 'Enter' && e.target === input.current) {
      e.preventDefault()
      step(e.shiftKey ? -1 : 1)
    } else if (e.key === 'Enter' && e.target === replaceInput.current) {
      e.preventDefault()
      void replace(mod)
    }
  }

  return (
    <div role="search" onKeyDown={onKeyDown} className="bg-popover absolute top-2 right-4 z-30 flex gap-1 rounded-md border p-1 shadow-md">
      {canReplace && (
        <Button size="icon" variant="ghost" className="h-auto w-6 self-stretch" aria-label="展开替换" aria-expanded={replacing} onClick={onToggleReplace}>
          <ChevronRight className={cn('transition-transform', replacing && 'rotate-90')} />
        </Button>
      )}
      <div className="flex flex-col gap-1">
        <div className="flex items-center gap-0.5">
          <Input
            ref={input} autoFocus value={query} placeholder="查找" aria-label="在文档中查找" aria-invalid={!!matcher.error} className="mr-0.5 h-7 w-52 text-sm"
            onFocus={(e) => e.target.select()}
            onChange={(e) => { jump.current = true; undos.current = []; setQuery(e.target.value) }}
          />
          <Action label="区分大小写（⌥⌘C）" pressed={options.caseSensitive} onClick={() => toggle('caseSensitive')}><CaseSensitive /></Action>
          <Action label="全字匹配（⌥⌘W）" pressed={options.wholeWord} onClick={() => toggle('wholeWord')}><WholeWord /></Action>
          <Action label="正则表达式（⌥⌘R）" pressed={options.regex} onClick={() => toggle('regex')}><Regex /></Action>
          <span role="status" className={cn('w-16 text-center text-xs tabular-nums', matcher.error ? 'text-destructive' : 'text-muted-foreground')}>
            {matcher.error ? '正则有误' : query ? (count ? `${at + 1}/${count}` : '无结果') : ''}
          </span>
          <Action label="上一个（⇧⌘G）" disabled={!count} onClick={() => step(-1)}><ChevronUp /></Action>
          <Action label="下一个（⌘G）" disabled={!count} onClick={() => step(1)}><ChevronDown /></Action>
          <Action label="关闭查找（Esc）" onClick={onClose}><X /></Action>
        </div>
        {replacing && (
          <div className="flex items-center gap-0.5">
            <Input
              ref={replaceInput} value={template} placeholder={options.regex ? '替换为（$1 引用分组）' : '替换为'} aria-label="替换为" className="mr-0.5 h-7 w-52 text-sm"
              onChange={(e) => { undos.current = []; setTemplate(e.target.value) }}
            />
            <Action label="替换（↵）" disabled={!editable || !count} onClick={() => void replace(false)}><Replace /></Action>
            <Action label="全部替换（⌘↵）" disabled={!editable || !count} onClick={() => void replace(true)}><ReplaceAll /></Action>
            {note && <span className="text-muted-foreground max-w-56 pl-1 text-xs">{note}</span>}
          </div>
        )}
      </div>
    </div>
  )
}
