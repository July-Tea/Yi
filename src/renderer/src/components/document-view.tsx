import { useReading } from '@/lib/reading'
import { usePdfLocation } from '@/hooks/use-pdf-location'
import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { EditorView } from '@codemirror/view'
import { createPortal, flushSync } from 'react-dom'
import { useSlide } from '@/lib/slide'
import { Check, FileCode2, List, Loader2, MessageSquareText, PencilLine } from 'lucide-react'
import { toast } from 'sonner'
import { documentOwnsKeys, isSelectAll, pickedText } from '@/lib/keys'
import { footnotesLast } from '@shared/footnotes'
import { splitParagraphs } from '@shared/paragraphs'
import { markerOf } from '@shared/columns'
import { FindBar, TOAST, type Change, type FindRequest, type Undo, type Unit } from '@/components/find-bar'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { Markdown, warmPage } from '@/components/markdown'
import { RowEditor, newHistory, type RowActions } from '@/components/row-editor'
import { PairView, type PairActions } from '@/components/pair-view'
import { ExportMenu } from '@/components/export-menu'
import { PairControls } from '@/components/pair-controls'
import { useWideTables } from '@/hooks/use-wide-tables'
import { useZoom, Zoomable, ZoomBadge } from '@/components/zoomable'
import { HoverPreview } from '@/components/hover-preview'
import { Lightbox } from '@/components/lightbox'
import { Outline } from '@/components/outline'
import { usePairs } from '@/hooks/use-pairs'
import type { DocRecord, ReviewQuestion } from '@shared/types'
import { cn } from '@/lib/utils'
import { useDefaultLayout } from 'react-resizable-panels'
import { ResizableHandle, ResizablePanel, ResizablePanelGroup } from '@/components/ui/resizable'
import { caretAt, hold, inView, placeElement, screenY, topPlace, type Arrival, type Caret, type Place } from '@/lib/place'
import { savedPlace, savePlace } from '@/hooks/use-reading-position'
import type { SourceHandle } from '@/components/source-editor'
import { joinBlocks, lineStarts } from '@shared/rows'
import { hitsIn, matcher, nearestRow, type LibraryQuery, type Side } from '@shared/library-search'
import { SearchMarks, type Landing } from '@/components/search-marks'
import { ArrangeLayer, type ArrangeActions } from '@/components/arrange-layer'
import { TextMenu } from '@/components/text-menu'
import { marginFits } from '@/hooks/use-comment-margin'
import { useMarks } from '@/lib/marks'
import { useCopyPaths } from '@/lib/copy'
import { MarkLayer, type MarkActions, type MarkTarget } from '@/components/mark-layer'
import { haystack, locateMark, type Mark } from '@shared/marks'
import { quoteNote } from '@shared/notes'
import { putInNotes } from '@/lib/notes'
import { openNotes } from '@/lib/note-page'
import type { NotePageProps } from '@/components/note-page'
import { panelTab, setPanelTab } from '@/lib/panel'
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { Skeleton } from '@/components/ui/skeleton'

// PDF 渲染库很大，打开「原文」页时才加载
const SourceEditor = lazy(() => import('@/components/source-editor').then((m) => ({ default: m.SourceEditor })))
type ChatPanelType = typeof import('@/components/side-panel').SidePanel
let chatReady: ChatPanelType | null = null
const loadChat = () => import('@/components/side-panel').then((m) => { chatReady = m.SidePanel; return { default: m.SidePanel } })
const LazyChatPanel = lazy(loadChat)
/** 预加载好了就直接渲染：lazy 第一次总要先显示占位，面板会空着滑出来。 */
function SidePanel(props: React.ComponentProps<ChatPanelType>) {
  const [Panel] = useState<ChatPanelType | typeof LazyChatPanel>(() => chatReady ?? LazyChatPanel)
  return <Panel {...props} />
}
let noteReady: typeof import('@/components/note-page').NotePage | null = null
const loadNote = () => import('@/components/note-page').then((m) => { noteReady = m.NotePage; return { default: m.NotePage } })
const LazyNotePage = lazy(loadNote)
function NotePage(props: NotePageProps) {
  const [Page] = useState<typeof LazyNotePage | NonNullable<typeof noteReady>>(() => noteReady ?? LazyNotePage)
  return <Page {...props} />
}
const loadPdf = () => import('@/components/pdf-viewer').then((m) => ({ default: m.PdfViewer }))
const PdfViewer = lazy(loadPdf)

type Mode = 'source' | 'edit' | 'preview' | 'pair'
type SaveState = 'saved' | 'dirty' | 'saving'
/** 从全局查找的结果点过来：去哪一篇的哪一段 */
export interface SearchTarget extends LibraryQuery { id: string; side: Side; row: number }

/** 全文里的这个位置在第几段 */
function lineRow(blocks: string[], text: string, at: number): number {
  const normalized = text.replace(/\r\n/g, '\n')
  let cursor = 0
  for (let i = 0; i < blocks.length; i++) {
    cursor = normalized.indexOf(blocks[i], cursor) + blocks[i].length
    if (at < cursor) return i
  }
  return Math.max(0, blocks.length - 1)
}

export function DocumentView({ doc, notes, chat, chatSlot, onOpenChat, onQuestions, onLocationSettings, ocrReady, search, target, onArrived }: {
  /** 笔记页开着时才有；slot 是它在 App 里的位置 */
  notes: (Pick<NotePageProps, 'full' | 'auto' | 'onFull'> & { slot: HTMLElement; /** 笔记铺满时要看论文：先让出来 */ onReveal(): void }) | null
  /** 侧边栏正在查找的词 */
  search: LibraryQuery | null
  target: SearchTarget | null
  onArrived(): void
  onOpenChat(): void; doc: DocRecord; chat: boolean; chatSlot: HTMLElement | null; onQuestions(n: number): void; onLocationSettings(): void; ocrReady: number }) {
  const [file, setFile] = useState(doc.primary ?? '')
  const [text, setText] = useState<string | null>(null)
  const [pickedMode, setMode] = useState<Mode>(() => {
    const saved = localStorage.getItem('yi.mode')
    return saved === 'preview' || saved === 'source' ? saved : 'edit'
  })
  // 原文页右侧：默认渲染后的阅读版式（点哪段改哪段），可切到纯源码
  const [sourceMode, setSourceMode] = useState(() => localStorage.getItem('yi.sourceMode') === 'true')
  useEffect(() => localStorage.setItem('yi.sourceMode', String(sourceMode)), [sourceMode])
  const previewRef = useRef<HTMLDivElement>(null)
  // 文档内查找与替换：null 为关闭
  const [find, setFind] = useState<FindRequest | null>(null)
  const [replaceOpen, setReplaceOpen] = useState(false)
  // 查找要求某段以源码显示，好精确标出匹配处
  // （带上当时的版面标记：换了页签或收起替换后自动作废）
  const [revealed, setReveal] = useState<{ row: number; layout: string } | null>(null)
  const layout = useRef('')
  const onReveal = useCallback((row: number | null) => setReveal(row === null ? null : { row, layout: layout.current }), [])
  const closeFind = useCallback(() => { setFind(null); setReveal(null) }, [])
  const content = useRef<HTMLDivElement>(null)
  // 右键菜单
  const rowActions = useRef<RowActions | null>(null)
  const pairActions = useRef<PairActions | null>(null)
  const [viewing, setViewing] = useState<{ src: string } | null>(null)
  const [quote, setQuote] = useState<string | null>(null)
  const [openBlock, setOpenBlock] = useState<string | null>(null) // 翻译页「去编辑页改原文」的那一段
  const zoom = useZoom() // 预览页与翻译页共用
  // 目录是否固定在左侧（不固定时悬停左缘展开）
  const [outline, setOutline] = useState(() => localStorage.getItem('yi.outline') === 'true')
  useEffect(() => localStorage.setItem('yi.outline', String(outline)), [outline])
  const [outlineMounted, setOutlineMounted] = useState(outline) // 收起时滑出去以后才换回短横线
  const body = useRef<HTMLDivElement>(null)
  const outlineBox = () => body.current?.querySelector<HTMLElement>('[data-toc]')
  const showOutline = useSlide('toc', outline, {
    begin: (open) => flushSync(() => { setOutline(open); if (open) setOutlineMounted(true) }),
    frame: (p) => { const el = outlineBox(); if (el) el.style.marginLeft = `${(p - 1) * el.offsetWidth}px` },
    end: (open) => { const el = outlineBox(); if (el) el.style.marginLeft = ''; if (!open) flushSync(() => setOutlineMounted(false)) }
  })
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // 按住 ⌥ 时 e.key 是别的字符，看物理键位
      if (!(e.metaKey || e.ctrlKey) || e.shiftKey || (e.altKey ? e.code !== 'KeyF' : e.key.toLowerCase() !== 'f')) return
      e.preventDefault()
      e.stopPropagation() // 不让编辑器弹出它自带的查找框
      const seed = pickedText()
      setFind((f) => ({ n: (f?.n ?? 0) + 1, seed }))
      if (e.altKey) {
        setReplaceOpen(true)
        if (modeRef.current === 'preview') go.current('edit') // 预览只读，替换在编辑页做
      }
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [])
  // ⌘A：预览页选正文，纯源码选编辑器全文（阅读版式、编辑页、翻译页各自处理）
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!isSelectAll(e) || !documentOwnsKeys()) return
      const root = content.current
      const source = root?.querySelector<HTMLElement>('.yi-editor:not(.yi-row-cm) .cm-editor')
      const view = source ? EditorView.findFromDOM(source) : null
      if (view) {
        if (view.hasFocus) return
        e.preventDefault()
        view.focus()
        view.dispatch({ selection: { anchor: 0, head: view.state.doc.length } })
        return
      }
      const body = previewRef.current
      if (!body?.firstElementChild) return
      e.preventDefault()
      window.getSelection()?.selectAllChildren(body.firstElementChild)
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [])
  const [save, setSave] = useState<SaveState>('saved')
  const [linked, setLinked] = useState(() => localStorage.getItem('yi.linked') !== 'false')
  useEffect(() => localStorage.setItem('yi.linked', String(linked)), [linked])
  const pairs = usePairs(doc.id, doc.primary ?? file)
  // 有译文（或正在翻译）才出现「翻译」页签；没有时回落到编辑
  const hasPair = pairs.stats.done > 0 || pairs.stats.failed > 0 || pairs.running
  const modes = useMemo<Mode[]>(() => [...(doc.hasPdf ? (['source'] as const) : []), 'edit', ...(hasPair ? (['pair'] as const) : []), 'preview'], [doc.hasPdf, hasPair])
  const modesRef = useRef(modes)
  modesRef.current = modes
  const mode: Mode = modes.includes(pickedMode) ? pickedMode : 'edit'
  const modeRef = useRef(mode)
  modeRef.current = mode
  useEffect(() => { const t = window.setTimeout(() => { void loadChat(); void loadNote() }, 1000); return () => window.clearTimeout(t) }, []) // 先备好，第一次滑出来时就有内容
  const { clickLocation } = useReading()
  const location = usePdfLocation(doc.id, text ?? '', clickLocation && mode === 'source')
  const { showPdf, showText } = location
  // 离开后再回来不重跳一次
  useEffect(() => {
    if (mode !== 'source') showPdf(null)
    if (mode !== 'source' && mode !== 'edit') showText(null)
  }, [mode, showPdf, showText])
  /** 跳到稿子里需要确认的那一处；预览和翻译页改不了原稿，换到编辑页。 */
  const locateQuestion = (q: ReviewQuestion) => {
    const row = splitParagraphs(text ?? '').findIndex((p) => p.includes(q.where))
    if (row < 0) { toast.info('这一处已经改动过，找不到原来的位置'); return }
    if (mode !== 'source') go.current('edit', true)
    showText({ row, screenY: window.innerHeight * 0.35 })
  }
  const openPage = (q: ReviewQuestion) => {
    const screenY = window.innerHeight * 0.35
    const row = splitParagraphs(text ?? '').findIndex((p) => p.includes(q.where))
    go.current('source', true)
    showPdf({ page: q.page!, rect: q.rect ?? { x: 0, y: 0, w: 1, h: 0.02 }, screenY })
    if (row >= 0) showText({ row, screenY })
  }
  useCopyPaths(doc.id)
  // ── 批注、出处 ──
  const marks = useMarks(doc.id)
  const [beside, setBeside] = useState(() => localStorage.getItem('yi.comments.beside') !== 'false')
  const toggleBeside = () => {
    localStorage.setItem('yi.comments.beside', String(!beside))
    setBeside(!beside)
    if (!beside && !marginFits(previewRef.current)) toast.info('现在放不下，收起侧栏或拉宽窗口后评论会在右侧展开', { id: 'beside' })
  }
  const markActions = useRef<MarkActions | null>(null)
  const [markTarget, setMarkTarget] = useState<MarkTarget | null>(null)
  const showInPreview = (target: MarkTarget, translated: boolean) => {
    if (translated !== showTranslated) setWantTranslated(translated)
    if (mode !== 'preview') go.current('preview', true)
    setMarkTarget(target)
  }
  const openMark = (mark: Mark, quiet = false) => {
    if (mark.side === 'translated' && !hasTranslation) { toast.info('这条批注划在译文上，现在没有译文'); return }
    showInPreview({ mark: mark.id, quiet }, mark.side === 'translated')
  }
  const takeNote = (m: Mark) => { openNotes(); void putInNotes(doc.id, quoteNote(m.quote, m.id)) }
  /** 到原文里的这句话。能改稿子的页面留在原地，别处在预览里看。 */
  const openSource = (q: string) => {
    const has = (draft: string) => !!draft && !!locateMark(haystack(draft), { quote: q, prefix: '', suffix: '', pos: 0 })
    const editing = mode === 'source' || mode === 'edit'
    // 先在眼前这一种文字里找，没有再看另一种：AI 引的可能是译文，也可能是原文
    const inTranslation = !editing && showTranslated ? has(translated) || !has(text ?? '') : !has(text ?? '') && has(translation())
    if (!editing || inTranslation) { showInPreview({ quote: q }, inTranslation); return }
    const hit = locateMark(haystack(text ?? ''), { quote: q, prefix: '', suffix: '', pos: 0 })
    if (!hit) { notFound(); return }
    const row = lineRow(sourceBlocks, text ?? '', hit.start)
    showText({ row, screenY: window.innerHeight * 0.35 })
  }
  const notFound = () => void toast.info('在稿子里没有找到这句话', { id: 'quote-lost' })
  /** 对话、笔记里的链接：#quote 原话、#page-3 页码、#mark-… 批注 */
  const followLink = (link: HTMLAnchorElement) => {
    const href = link.getAttribute('href') ?? ''
    if (href === '#quote') return openSource(link.textContent ?? '')
    const page = Number(/^#page-(\d+)$/.exec(href)?.[1])
    if (page) {
      if (!doc.hasPdf) return void toast.info('这篇没有 PDF 原文')
      go.current('source', true)
      showPdf({ page, rect: { x: 0, y: 0, w: 1, h: 0.02 }, screenY: window.innerHeight * 0.2 })
      return
    }
    const id = /^#mark-(.+)$/.exec(href)?.[1]
    // 模型偶尔会把 #quote 写成 #method 之类：照原话去找
    if (!id && href.startsWith('#')) return openSource(link.textContent ?? '')
    if (id) void window.yi.marks.list(doc.id).then((all) => { const mark = all.find((m) => m.id === id); if (mark) openMark(mark); else toast.info('这条批注已经删掉了') })
  }
  const lastOcrReady = useRef(ocrReady)
  useEffect(() => {
    if (lastOcrReady.current === ocrReady) return
    lastOcrReady.current = ocrReady
    if (location.notice?.kind === 'settings') location.retry()
  }, [ocrReady])
  const locationToast = 'pdf-location-' + doc.id
  useEffect(() => () => { toast.dismiss(locationToast) }, [locationToast])
  useEffect(() => {
    const notice = mode === 'source' && clickLocation ? location.notice : null
    if (!notice) { toast.dismiss(locationToast); return }
    const options = { id: locationToast }
    if (notice.kind === 'working') {
      toast.info(notice.message, { ...options, duration: Infinity, action: undefined, cancel: { label: '取消', onClick: location.dismiss } })
    } else if (notice.kind === 'settings' || notice.kind === 'ocr' || notice.kind === 'retry') {
      const settings = notice.kind === 'settings'
      const retry = notice.kind === 'retry'
      toast.info(notice.message, {
        ...options, duration: Infinity,
        action: { label: settings ? '打开阅读设置' : retry ? '重试' : '识别并定位', onClick: (event) => {
          event.preventDefault()
          if (settings) onLocationSettings()
          else location.retry()
        } },
        cancel: { label: retry ? '关闭' : '以后再说', onClick: retry ? location.dismiss : location.later }
      })
    } else {
      toast.info(notice.message, { ...options, duration: 3000, action: undefined, cancel: undefined })
    }
  }, [location.notice, locationToast, mode, clickLocation])
  useEffect(zoom.reset, [mode, zoom.reset]) // 换页从原大小看起
  // 预览页可切到译文；还没译到的段落照原文显示
  const [wantTranslated, setWantTranslated] = useState(() => localStorage.getItem('yi.previewTranslated') === 'true')
  useEffect(() => localStorage.setItem('yi.previewTranslated', String(wantTranslated)), [wantTranslated])
  const hasTranslation = !!pairs.rows?.some((r) => !r.verbatim && r.translation)
  const showTranslated = wantTranslated && hasTranslation
  const translated = useMemo(
    () => (showTranslated ? pairs.rows!.map((r) => (r.status !== 'pending' && r.translation) || r.source).join('\n\n') : ''),
    [showTranslated, pairs.rows]
  )
  const translation = () => translated || (hasTranslation ? pairs.rows!.map((r) => (r.status !== 'pending' && r.translation) || r.source).join('\n\n') : '')
  /** 眼前正显示译文：问 AI 时给它译文，引用的话才对得上 */
  const reading = mode === 'preview' && showTranslated ? translated : undefined
  const draftOf = (side: Mark['side']) => ({ text: text ?? '', translated: (side === 'translated' && translation()) || undefined })
  const toggleTranslated = () => { stay(); setWantTranslated(!showTranslated) }
  const pending = useRef<{ id: string; file: string; text: string } | null>(null)
  const timer = useRef<number>(undefined)
  const writing = useRef<Promise<unknown>>(Promise.resolve())

  const flush = useCallback(async () => {
    window.clearTimeout(timer.current)
    const job = pending.current
    if (!job) return writing.current
    pending.current = null
    setSave('saving')
    // 串行写盘；返回的 promise 在「此前所有内容都已落盘」时才完成
    writing.current = writing.current.catch(() => {}).then(() => window.yi.library.write(job.id, job.file, job.text))
    await writing.current
    if (!pending.current) setSave('saved')
  }, [])

  const sourceLayout = useDefaultLayout({ id: 'yi.source', storage: localStorage })

  // 段落编辑的撤销历史放在这里，切换页签后依然可用
  const history = useRef(newHistory())

  // 翻译页、译文预览与翻译任务都以磁盘上的最新内容分段：进入时、翻译结束时先落盘再重读
  const { reload, running } = pairs
  useEffect(() => {
    if ((mode === 'pair' || (mode === 'preview' && wantTranslated)) && !running) void flush().then(reload)
  }, [mode, wantTranslated, running, flush, reload])
  const pairsView = { ...pairs, start: async (indices?: number[]) => { await flush(); await reload(); await pairs.start(indices) } }

  // 文档或文件切换：先落盘未保存内容，再载入。
  useEffect(() => {
    let cancelled = false
    setText(null)
    void flush().then(() => window.yi.library.read(doc.id, file)).then((t) => !cancelled && setText(t)).catch(() => !cancelled && setText(''))
    return () => { cancelled = true }
  }, [doc.id, file, flush])

  useEffect(() => { if (pickedMode !== 'pair') localStorage.setItem('yi.mode', pickedMode) }, [pickedMode])
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey)) return
      const n = Number(e.key)
      if (n >= 1 && n <= 4 && modesRef.current[n - 1]) { e.preventDefault(); go.current(modesRef.current[n - 1]) }
      else if (e.key === 'e') { e.preventDefault(); toggleSource.current() }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])
  useEffect(() => { if (!doc.files.includes(file)) setFile(doc.primary ?? '') }, [doc.files, doc.primary, file])
  useEffect(() => () => void flush(), [flush])
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if ((e.metaKey || e.ctrlKey) && e.key === 's') { e.preventDefault(); void flush() } }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [flush])

  const onChange = (value: string) => {
    setText(value)
    setSave('dirty')
    pending.current = { id: doc.id, file, text: value }
    window.clearTimeout(timer.current)
    timer.current = window.setTimeout(() => void flush(), 800)
  }

  // ── 查找替换的对象 ──
  const replacing = !!find && replaceOpen && mode !== 'preview'
  const rawSource = mode === 'source' && sourceMode
  // 编辑页一直按源码找（替换要改的就是它，也免得左右两栏各数一遍）；阅读版式与翻译页展开替换后才换成源码
  const byBlock = !!find && text !== null && (mode === 'edit' || (replacing && mode === 'source' && !rawSource))
  const byRow = replacing && mode === 'pair'
  const units = useMemo<Unit[] | null>(() => {
    if (byRow) {
      const done = (pairs.rows ?? []).filter((r) => !r.verbatim && r.status === 'done' && r.translation)
      return footnotesLast(done, (r) => r.source).map((r) => ({ key: r.index, text: r.translation! }))
    }
    if (!byBlock) return null
    const list = splitParagraphs(text ?? '').map((t, key) => ({ key, text: t })).filter((u) => !markerOf(u.text))
    return mode === 'source' ? footnotesLast(list, (u) => u.text) : list
  }, [byRow, byBlock, pairs.rows, text, mode])
  layout.current = `${mode}/${sourceMode}/${replacing}`
  const reveal = revealed?.layout === layout.current ? revealed : null

  const latest = useRef({ text, onChange, rows: pairs.rows })
  latest.current = { text, onChange, rows: pairs.rows }
  useEffect(() => () => { toast.dismiss(TOAST) }, [doc.id, file])

  /** 改正文并记入段落编辑的撤销历史。 */
  const replaceBlocks = (changes: Change[]): Undo => {
    const before = latest.current.text ?? ''
    const old = splitParagraphs(before)
    const next = old.slice()
    for (const c of changes) next[c.key] = c.text
    const kept = next.filter((b) => b.trim())
    const after = kept.length ? kept.join('\n\n') + '\n' : ''
    const h = history.current
    if (h.text !== before) Object.assign(h, newHistory())
    const step = { blocks: old, active: null }
    h.undo.push(step)
    Object.assign(h, { redo: [], typing: null, text: after })
    latest.current.onChange(after)
    return () => {
      if (latest.current.text !== after) return false
      if (h.undo.at(-1) === step) h.undo.pop()
      h.text = before
      latest.current.onChange(before)
      return true
    }
  }

  /** 采纳 Agent 的整篇改动，记入撤销历史。稿子在它改之后又被动过则拒绝，免得盖掉用户的修改。 */
  const applyProposal = (base: string, after: string): boolean => {
    const current = latest.current.text ?? ''
    if (current !== base) return false
    const h = history.current
    if (h.text !== current) Object.assign(h, newHistory())
    h.undo.push({ blocks: splitParagraphs(current), active: null })
    Object.assign(h, { redo: [], typing: null, text: after })
    latest.current.onChange(after)
    if ((mode === 'pair' || (mode === 'preview' && wantTranslated)) && !running) void flush().then(reload)
    return true
  }

  /** 预览里排版面：只动标记、图片大小和段落先后，记入同一份撤销历史。 */
  const relayout = (next: string[]) => {
    const before = latest.current.text ?? ''
    const after = joinBlocks(next)
    if (after === before) return
    const h = history.current
    if (h.text !== before) Object.assign(h, newHistory())
    h.undo.push({ blocks: splitParagraphs(before), active: null, layout: true })
    Object.assign(h, { redo: [], typing: null, text: after })
    latest.current.onChange(after)
    if (showTranslated && !running) void flush().then(reload)
  }
  // 预览只读，没有编辑器来撤销：这里只撤销、重做排版面的那几步
  const travelLayout = useRef((_back: boolean): boolean => false)
  travelLayout.current = (back) => {
    const h = history.current
    const [from, to] = back ? [h.undo, h.redo] : [h.redo, h.undo]
    const current = latest.current.text ?? ''
    if (!from.at(-1)?.layout || h.text !== current) return false
    const step = from.pop()!
    to.push({ blocks: splitParagraphs(current), active: null, layout: true })
    const text = joinBlocks(step.blocks)
    Object.assign(h, { typing: null, text })
    latest.current.onChange(text)
    if (showTranslated && !running) void flush().then(reload)
    return true
  }
  useEffect(() => {
    if (mode !== 'preview') return
    const onKey = (e: KeyboardEvent) => { if ((e.metaKey || e.ctrlKey) && !e.altKey && e.key.toLowerCase() === 'z' && documentOwnsKeys() && travelLayout.current(!e.shiftKey)) e.preventDefault() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [mode])

  const replaceRows = async (changes: Change[]): Promise<Undo> => {
    const old = changes.map((c) => ({ key: c.key, text: latest.current.rows![c.key].translation! }))
    for (const c of changes) await pairs.saveRow(c.key, c.text)
    return async () => {
      if (changes.some((c) => latest.current.rows?.[c.key]?.translation !== c.text)) return false
      for (const c of old) await pairs.saveRow(c.key, c.text)
      return true
    }
  }
  const skipped = byRow ? pairs.stats.stale : 0
  const note = byRow ? (pairs.running ? '翻译进行中，暂不能替换' : `只替换译文${skipped ? `，跳过 ${skipped} 段过时的` : ''}`) : undefined

  // 悬停预览按指针所在那一栏的语言找内容
  const sourceBlocks = useMemo(() => splitParagraphs(text ?? ''), [text])
  const previewBlocks = useMemo(() => (showTranslated ? splitParagraphs(translated) : sourceBlocks), [showTranslated, translated, sourceBlocks])
  const pairBlocks = useMemo(() => (pairs.rows ?? []).map((r) => r.translation || r.source), [pairs.rows])
  const pairSourceBlocks = useMemo(() => (pairs.rows ?? []).map((r) => r.source), [pairs.rows])
  const blocksFor = (el: Element) => (mode === 'pair' ? (el.closest('[data-col="b"]') ? pairBlocks : pairSourceBlocks) : mode === 'preview' ? previewBlocks : sourceBlocks)

  // ── 各视图共用的位置（lib/place.ts） ──
  const [arrival, setArrival] = useState<Arrival | null>(() => {
    const saved = savedPlace(doc.id)
    return saved && { place: { ...saved, cursor: false }, rest: new Map(), text: '' }
  })
  const caret = useRef<Caret | null>(null) // 预览、翻译页没有光标：带过来的，或在预览里点到的
  const sourceHandle = useRef<SourceHandle | null>(null)
  const lastScrolled = useRef<HTMLElement | null>(null)
  const leftSource = useRef<Place | null>(null)
  const shownPieces = () => (showTranslated ? pairs.rows!.map((r) => (r.status !== 'pending' && r.translation) || r.source) : sourceBlocks)
  const starts = () => (mode === 'preview' ? lineStarts(shownPieces(), showTranslated ? translated : (text ?? '')) : [])
  /** 现在的位置。没动过就还是来时的那个，来回切换才不会漂移。 */
  const take = (): Place | null => {
    const root = content.current
    if (!root || text === null) return arrival?.place ?? null
    const still = (at: Caret | null, scrollers: HTMLElement[]) => !!arrival && (!arrival.text || arrival.text === text) &&
      scrollers.every((s) => Math.abs((arrival.rest.get(s) ?? -9) - s.scrollTop) < 2) &&
      (at ? arrival.place.cursor && at.row === arrival.place.row && at.off === arrival.place.off : !arrival.place.cursor)
    if (rawSource) return sourceHandle.current?.take((at, scroller) => !still(at, [scroller])) ?? arrival?.place ?? null
    const scrollers = [...root.querySelectorAll<HTMLElement>('[data-place]')]
    if (!scrollers.length) return arrival?.place ?? null
    const lines = starts()
    const editing = mode === 'source' || mode === 'edit'
    const own = editing ? rowActions.current?.caret() ?? null : null
    const at: Caret | null = editing ? own && { row: own.row, off: own.off } : caret.current
    const y = editing ? own?.y ?? null : at && screenY(scrollers[0], { ...at, d: 0, cursor: true }, mode === 'preview' && !showTranslated ? sourceBlocks : shownPieces(), lines)
    const seen = at && y !== null && inView(scrollers[0], y) ? at : null
    if (still(seen, scrollers)) return arrival!.place
    if (seen) return { ...seen, d: 0, y: y! - scrollers[0].getBoundingClientRect().top, cursor: true }
    return topPlace(scrollers.find((s) => s === lastScrolled.current) ?? scrollers[0], lines)
  }
  /** 版面要变（换视图、换语言、切联动）之前调用。 */
  const stay = (jump = false): Place | null => {
    const place = jump ? null : take()
    lastScrolled.current = null
    caret.current = place?.cursor ? { row: place.row, off: place.off } : null
    setArrival(place && { place, rest: new Map(), text: text ?? '' })
    return place
  }
  /** jump：接下来有明确要去的地方，不必保持位置。 */
  // 长文档换一页要排一会儿：点下去页签先亮，下一帧再换内容，手上不觉得卡
  const [pressed, setPressed] = useState<Mode | null>(null)
  const pressing = useRef(0)
  const release = () => { cancelAnimationFrame(pressing.current); pressing.current = 0; setPressed(null) }
  const press = (next: Mode) => {
    if (sourceBlocks.length < 300) return changeMode(next)
    release()
    flushSync(() => setPressed(next))
    // 等这一帧画出来，再一口气换完
    const token = (pressing.current = requestAnimationFrame(() => setTimeout(() => { if (pressing.current === token) flushSync(() => go.current(next)) })))
  }
  useEffect(() => () => { cancelAnimationFrame(pressing.current); pressing.current = 0 }, [])
  const changeMode = (next: Mode, jump = false) => {
    if (pressing.current) release()
    if (next === mode) return
    const place = stay(jump)
    if (mode === 'source') leftSource.current = place
    // 稿子这边动过位置，PDF 才跟过去
    location.follow(next === 'source' && place && place !== leftSource.current
      ? { row: place.row, fraction: place.cursor ? (place.off ?? 0) / Math.max(1, sourceBlocks[place.row]?.length ?? 1) : place.d, screenY: (content.current?.getBoundingClientRect().top ?? 0) + place.y, mark: false }
      : null)
    setMode(next)
  }
  const go = useRef(changeMode)
  go.current = changeMode
  const toggleSource = useRef(() => {})
  toggleSource.current = () => { if (mode === 'source') stay(); setSourceMode((r) => !r) }

  const ready = mode === 'pair' ? !!pairs.rows : text !== null
  useLayoutEffect(() => {
    const root = content.current
    if (!arrival || !ready || !root || rawSource) return // 纯源码由编辑器自己对齐
    const { place, rest } = arrival
    const lines = starts()
    const blocks = mode === 'preview' && !showTranslated ? sourceBlocks : shownPieces()
    const scrollers = [...root.querySelectorAll<HTMLElement>('[data-place]')]
    const editing = mode === 'source' || mode === 'edit'
    // 译文的字和原文对不上，只到段
    const target = mode === 'preview' && showTranslated ? { ...place, off: undefined } : place
    const stops = scrollers.map((s) => hold(s, () => {
      if (place.cursor && editing && s.dataset.place === 'src') { const y = rowActions.current?.caret()?.y; if (y != null) return y }
      return screenY(s, target, blocks, lines)
    }, place.head ? Infinity : place.y, rest, { once: !!find }))
    const frame = place.cursor && editing ? requestAnimationFrame(() => rowActions.current?.focus()) : 0
    return () => { stops.forEach((stop) => stop()); cancelAnimationFrame(frame) }
  }, [arrival, ready])

  // 从全局查找的结果点过来：留在当前视图，只有眼前这页没有那种文字时才换
  const [landed, setLanded] = useState<{ row: number; at: number; text: string; translated: boolean } | null>(null)
  const rowsReady = !!pairs.rows
  useLayoutEffect(() => {
    if (!target || target.id !== doc.id || text === null || (target.side === 'translated' && !pairs.rows)) return
    onArrived()
    const translated = target.side === 'translated' && hasPair
    const blocks = translated ? pairs.rows!.map((r) => (r.verbatim ? null : r.translation)) : sourceBlocks.map((b) => (markerOf(b) ? null : b))
    const find = matcher(target)
    const row = nearestRow(blocks, target.row, find)
    if (row < 0) { toast.info('这一处已经改动过，找不到原来的位置'); return }
    closeFind()
    const off = hitsIn(blocks[row]!, find)[0].start
    const inPreview = mode === 'preview'
    const next: Mode = translated && !(inPreview && showTranslated) ? 'pair' : mode
    const height = content.current?.clientHeight ?? 0
    // 译文的字和原文对不上，只到段内的大概位置
    const place: Place = { row, d: off / Math.max(1, blocks[row]!.length), y: height * 0.35, cursor: false, ...(!translated && { off }) }
    lastScrolled.current = null
    caret.current = null
    setArrival({ place, rest: new Map(), text })
    setLanded({ row, at: performance.now(), text, translated })
    if (next === 'source') location.follow({ row, fraction: place.d, screenY: (content.current?.getBoundingClientRect().top ?? 0) + place.y, mark: true }, pdfOpen.current)
    else location.follow(null)
    if (next !== mode) setMode(next)
    if (!translated && inPreview && showTranslated) setWantTranslated(false)
  }, [target, text === null, rowsReady])
  const landing = useMemo<Landing | null>(() => {
    if (!landed || landed.text !== text) return null
    const lines = starts()
    return {
      at: landed.at,
      locate: (scroller) => {
        const el = placeElement(scroller, landed.row, lines)
        return (landed.translated && el?.querySelector('[data-col="b"]')) || el
      }
    }
  }, [landed, text, mode, showTranslated, translated])

  // 滚动停下后存盘；重新打开文档时回到这里
  const store = useRef({ timer: 0, run: () => {} })
  store.current.run = () => { window.clearTimeout(store.current.timer); store.current.timer = 0; const place = take(); if (place) savePlace(doc.id, place) }
  useLayoutEffect(() => {
    const el = content.current!
    const onScroll = (e: Event) => {
      const target = e.target as HTMLElement
      if (!target.dataset?.place && !target.classList?.contains('cm-scroller')) return
      lastScrolled.current = target
      window.clearTimeout(store.current.timer)
      store.current.timer = window.setTimeout(() => store.current.run(), 400)
    }
    el.addEventListener('scroll', onScroll, { capture: true, passive: true })
    return () => { el.removeEventListener('scroll', onScroll, true); if (store.current.timer) store.current.run() }
  }, [])

  /** 预览里点一下：记为当前位置，切回编辑时光标落在这个字上。 */
  const markPlace = (e: React.MouseEvent) => {
    const el = e.target as Element
    if (e.detail !== 1 || e.shiftKey || e.metaKey || e.ctrlKey || el.closest('a, button, input, img, summary') || window.getSelection()?.isCollapsed === false || !previewRef.current) return
    const lines = starts()
    const at = caretAt(previewRef.current, el, e.clientX, e.clientY, sourceBlocks, lines, !showTranslated)
    if (!at) return
    caret.current = at
  }
  const pdfOpen = useRef(false)
  if (mode !== 'source') pdfOpen.current = false
  const readingMode = mode === 'preview' || mode === 'pair'
  const editor = <Suspense fallback={null}><SourceEditor value={text ?? ''} onChange={onChange} onLocation={clickLocation ? location.fromText : undefined} destination={location.toText} arrival={arrival} hold={!find} handle={sourceHandle} /></Suspense>
  const shown = showTranslated ? translated : (text ?? '')
  // 停下来以后，趁空闲把预览和 PDF 组件准备好，切过去就不用等
  const warmed = useRef(false)
  useEffect(() => {
    if (!shown || mode === 'preview') return
    let cancel = () => {}
    const timer = window.setTimeout(() => { warmed.current = true; cancel = warmPage(shown, doc.id) }, warmed.current ? 400 : 50) // 刚打开就做；之后等打字停下来
    return () => { window.clearTimeout(timer); cancel() }
  }, [shown, mode, doc.id])
  useEffect(() => {
    if (!doc.hasPdf) return
    const idle = requestIdleCallback(() => void loadPdf(), { timeout: 3000 })
    return () => cancelIdleCallback(idle)
  }, [doc.hasPdf])
  useWideTables(previewRef, shown, mode === 'preview' && text !== null && zoom.zoom === 1)
  const redoTable = async (source: string) => {
    setPanelTab('edit')
    onOpenChat()
    const { askFrom } = await import('@/components/chat-panel')
    const sent = askFrom(doc.id, file, text ?? '', '对照 PDF 重做这张表：行、列、合并的格子和表头都照原页来。如果原页面上它其实是一张图，就把这段换成从 PDF 截的图。', 'edit', source)
    if (!(await Promise.race([sent, new Promise((r) => setTimeout(r, 300, true))]))) toast.info('AI 正在处理别的修改，等它做完再试')
  }
  const arrangeActions = useRef<ArrangeActions | null>(null)
  // 看译文时版面照样能排：段落一一对应，改的是稿子
  const pairedSources = showTranslated ? pairSourceBlocks : sourceBlocks
  const paired = !showTranslated || (!running && pairedSources.length === sourceBlocks.length && pairedSources.every((b, i) => b === sourceBlocks[i]))
  const talking = mode === 'preview' && marks.some((m) => m.comments.length && m.side === (showTranslated ? 'translated' : 'source'))
  const preview = (
    <div className="relative h-full">
      <ZoomBadge zoom={zoom} />
      <Zoomable ref={previewRef} zoom={zoom} data-place="line" className="h-full" onClick={markPlace}>
        <div className="reading-column relative px-12 py-8"><Markdown docId={doc.id}>{shown}</Markdown></div>
      </Zoomable>
      {text !== null && <ArrangeLayer scroller={previewRef} blocks={pairedSources} starts={starts} disabled={zoom.zoom !== 1 || !paired} actions={arrangeActions} onChange={relayout} />}
      {text !== null && (
        <MarkLayer
          docId={doc.id} scroller={previewRef} content={shown} side={showTranslated ? 'translated' : 'source'} draftNow={() => draftOf(showTranslated ? 'translated' : 'source')} beside={beside} zoomed={zoom.zoom !== 1} target={markTarget} actions={markActions}
          onAsk={(q) => { setPanelTab('ask'); setQuote(q); onOpenChat() }}
          onNote={takeNote}
          onQuote={openSource} onMissing={notFound} onReached={() => setMarkTarget(null)}
        />
      )}
    </div>
  )

  return (
    <div className="flex h-full flex-col">
      <div className="@container flex h-10 shrink-0 items-center gap-3 border-b pr-2 pl-4 select-none">
        <Tabs value={pressed ?? mode} onValueChange={(v) => press(v as Mode)}>
          <TabsList className="@max-xs:-ml-2 @max-xs:[&_button]:px-1 group-data-[orientation=horizontal]/tabs:h-7">
            {doc.hasPdf && <TabsTrigger value="source">原文</TabsTrigger>}
            <TabsTrigger value="edit">编辑</TabsTrigger>
            {hasPair && <TabsTrigger value="pair">翻译</TabsTrigger>}
            <TabsTrigger value="preview">预览</TabsTrigger>
          </TabsList>
        </Tabs>
        {mode !== 'pair' && (
          <span className="text-muted-foreground flex shrink-0 items-center gap-1 text-xs whitespace-nowrap @max-sm:hidden">
            {save === 'saved' ? <><Check className="size-3" /> 已保存</> : <><Loader2 className="size-3 animate-spin" /> {save === 'saving' ? '保存中…' : '未保存'}</>}
          </span>
        )}
        <div className="ml-auto flex items-center gap-0.5">
          {talking && <Button size="icon" variant="ghost" className={cn('size-7 [&_svg:not([class*=size-])]:size-3.5', beside && 'bg-accent')} aria-label="在右侧显示评论" aria-pressed={beside} onClick={toggleBeside}><MessageSquareText /></Button>}
          {mode === 'source' ? (
            <Tooltip>
              <TooltipTrigger asChild>
                <Button size="icon" variant="ghost" className="size-7 [&_svg:not([class*=size-])]:size-3.5" aria-label={sourceMode ? '切换到阅读版式' : '切换到源码模式'} onClick={() => toggleSource.current()}>
                  {sourceMode ? <PencilLine /> : <FileCode2 />}
                </Button>
              </TooltipTrigger>
              <TooltipContent>{sourceMode ? '阅读版式（⌘E）' : '源码模式（⌘E）'}</TooltipContent>
            </Tooltip>
          ) : (
          <PairControls marks={marks} pairs={pairsView} mode={mode} linked={linked} onLinkedChange={(v) => { stay(); setLinked(v) }} onStarted={() => changeMode('pair')} translated={showTranslated} onToggleTranslated={hasTranslation ? toggleTranslated : undefined} />
          )}
          <ExportMenu doc={doc} translated={hasTranslation} before={flush} />
          <Button size="icon" variant="ghost" className={cn('size-7 [&_svg:not([class*=size-])]:size-3.5', outline && 'bg-accent')} aria-label="目录" aria-pressed={outline} onClick={() => showOutline(!outline)}><List /></Button>
        </div>
      </div>
      <div ref={body} className="relative flex min-h-0 flex-1 overflow-clip">
      {text !== null && <Outline key={rawSource ? 'raw-source' : mode} root={content} pinned={outlineMounted} source={rawSource ? text : undefined} />}
      <div data-doc-body="" className="relative min-h-0 min-w-0 flex-1">
        {find && (
          <FindBar
            root={content} request={find} units={byRow && pairs.running ? null : units} replacing={replacing} canReplace note={note}
            onToggleReplace={() => {
              setReplaceOpen(!replacing)
              if (mode === 'preview') changeMode('edit')
            }}
            onReplace={async (changes) => (mode === 'pair' ? replaceRows(changes) : replaceBlocks(changes))}
            onReveal={onReveal} onClose={closeFind}
          />
        )}
        {search && !find && ready && <SearchMarks root={content} query={search} landing={landing} />}
        <TextMenu
          root={content} rows={rowActions} pairs={pairActions} pairRows={pairs.rows} running={pairs.running}
          marks={mode === 'preview' ? markActions : undefined} arrange={mode === 'preview' ? arrangeActions : undefined}
          onQuote={(t) => { if (panelTab() !== 'ask' && panelTab() !== 'edit') setPanelTab(mode === 'preview' ? 'ask' : 'edit'); setQuote(t); onOpenChat() }} onFind={(seed) => setFind((f) => ({ n: (f?.n ?? 0) + 1, seed }))}
          onRedoTable={doc.hasPdf && text !== null && mode !== 'pair' && !(mode === 'preview' && showTranslated) ? redoTable : undefined}
          docId={doc.id} onViewImage={(src) => setViewing({ src })}
          onEditSource={(row) => { setOpenBlock(row.source); changeMode('edit', true) }}
          translated={showTranslated} onToggleTranslated={mode === 'preview' && hasTranslation ? toggleTranslated : undefined}
        >
        <div ref={content} className="yi-paper h-full">
        {mode === 'pair' ? (
          <PairView at={arrival?.place.row ?? 0} actions={pairActions} doc={doc} pairs={pairsView} linked={linked} reveal={byRow ? reveal : null} zoom={zoom} />
        ) : text === null ? (
          <div className="space-y-3 p-8"><Skeleton className="h-6 w-1/2" /><Skeleton className="h-4 w-full" /><Skeleton className="h-4 w-5/6" /></div>
        ) : mode === 'source' ? (
          <ResizablePanelGroup orientation="horizontal" defaultLayout={sourceLayout.defaultLayout} onLayoutChanged={sourceLayout.onLayoutChanged}>
            <ResizablePanel id="pdf" defaultSize="50%" minSize="25%">
              <Suspense fallback={<div className="space-y-3 p-8"><Skeleton className="h-6 w-1/2" /><Skeleton className="h-4 w-full" /></div>}><PdfViewer docId={doc.id} onPdf={(pdf) => { pdfOpen.current = true; location.onPdf(pdf) }} onLocation={clickLocation ? location.fromPdf : undefined} destination={location.toPdf} /></Suspense>
            </ResizablePanel>
            <ResizableHandle withHandle />
            <ResizablePanel id="text" defaultSize="50%" minSize="25%">
              {sourceMode ? <div className="h-full overflow-auto">{editor}</div> : <RowEditor actions={rowActions} place={find ? null : arrival?.place} inline onLocation={clickLocation ? location.fromText : undefined} destination={location.toText} docId={doc.id} text={text} onChange={onChange} linked={linked} history={history.current} reveal={reveal} />}
            </ResizablePanel>
          </ResizablePanelGroup>
        ) : mode === 'edit' ? (
          <RowEditor actions={rowActions} place={find ? null : arrival?.place} destination={location.toText} open={openBlock} onOpened={() => setOpenBlock(null)} docId={doc.id} text={text} onChange={onChange} linked={linked} history={history.current} reveal={reveal} />
        ) : (
          preview
        )}
        </div>
        </TextMenu>
      </div>
        {/* 面板在 App 里右侧独立的一栏；翻译页改的是译文，不开对话 */}
        {chat && chatSlot && createPortal(<Suspense fallback={null}><SidePanel onNote={takeNote} onMark={(m) => openMark(m, true)} onSource={openSource} onLink={followLink} quote={quote} onQuoted={() => setQuote(null)} docId={doc.id} file={file} text={text} translated={reading} draftOf={draftOf} inputPlaceholder={mode === 'pair' ? '询问或修改原稿…' : undefined} questionCount={doc.reviewQuestions} onLocate={locateQuestion} onPage={doc.hasPdf ? openPage : undefined} onQuestions={onQuestions} onApply={applyProposal} /></Suspense>, chatSlot)}
        {/* 笔记是和论文并排的一页，同样放到 App 里自己的那一栏 */}
        {notes && createPortal(<Suspense fallback={null}><NotePage docId={doc.id} title={doc.title} file={file} text={text} translated={reading} {...notes} onLink={(a) => { notes.onReveal(); followLink(a) }} onTrouble={() => { setPanelTab('ask'); onOpenChat() }} /></Suspense>, notes.slot)}
      </div>
      <HoverPreview root={content} docId={doc.id} blocks={blocksFor} references={mode === 'pair' ? pairSourceBlocks : sourceBlocks} />
      <Lightbox root={content} enabled={readingMode} view={viewing} />
    </div>
  )
}
