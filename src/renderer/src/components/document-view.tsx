import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import CodeMirror from '@uiw/react-codemirror'
import { EditorView } from '@codemirror/view'
import { markdown } from '@codemirror/lang-markdown'
import { languages } from '@codemirror/language-data'
import { sourceHighlight } from '@/lib/source-theme'
import { Check, FileCode2, Loader2, PencilLine } from 'lucide-react'
import { toast } from 'sonner'
import { documentOwnsKeys, isSelectAll } from '@/lib/keys'
import { footnotesLast } from '@shared/footnotes'
import { splitParagraphs } from '@shared/paragraphs'
import { FindBar, TOAST, type Change, type FindRequest, type Undo, type Unit } from '@/components/find-bar'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { Markdown } from '@/components/markdown'
import { RowEditor, newHistory } from '@/components/row-editor'
import { PdfViewer } from '@/components/pdf-viewer'
import { PairView } from '@/components/pair-view'
import { PairControls } from '@/components/pair-controls'
import { usePairs } from '@/hooks/use-pairs'
import type { DocRecord } from '@shared/types'
import { useDefaultLayout } from 'react-resizable-panels'
import { ResizableHandle, ResizablePanel, ResizablePanelGroup } from '@/components/ui/resizable'
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { Skeleton } from '@/components/ui/skeleton'

type Mode = 'source' | 'edit' | 'preview' | 'pair'
type SaveState = 'saved' | 'dirty' | 'saving'

export function DocumentView({ doc }: { doc: DocRecord }) {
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
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // 按住 ⌥ 时 e.key 是别的字符，看物理键位
      if (!(e.metaKey || e.ctrlKey) || e.shiftKey || (e.altKey ? e.code !== 'KeyF' : e.key.toLowerCase() !== 'f')) return
      e.preventDefault()
      e.stopPropagation() // 不让编辑器弹出它自带的查找框
      // 跨段选区的文字在代理框里
      const held = document.activeElement
      const picked = held instanceof HTMLTextAreaElement && 'selection' in held.dataset ? held.value : (window.getSelection()?.toString() ?? '')
      setFind((f) => ({ n: (f?.n ?? 0) + 1, seed: picked.includes('\n') || picked.length > 200 ? '' : picked }))
      if (e.altKey) {
        setReplaceOpen(true)
        setMode((m) => (m === 'preview' ? 'edit' : m)) // 预览只读，替换在编辑页做
      }
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [])
  // ⌘A：预览页选正文，纯源码选编辑器全文（阅读版式、编辑页、对照页各自处理）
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
  // 有译文（或正在翻译）才出现「对照」；没有时回落到编辑
  const hasPair = pairs.stats.done > 0 || pairs.stats.failed > 0 || pairs.running
  const modes = useMemo<Mode[]>(() => [...(doc.hasPdf ? (['source'] as const) : []), 'edit', 'preview', ...(hasPair ? (['pair'] as const) : [])], [doc.hasPdf, hasPair])
  const modesRef = useRef(modes)
  modesRef.current = modes
  const mode: Mode = modes.includes(pickedMode) ? pickedMode : 'edit'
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

  // 「对照」与翻译都以磁盘上的最新内容分段：进入对照、翻译结束时先落盘再重读
  const { reload, running } = pairs
  useEffect(() => {
    if (mode === 'pair' && !running) void flush().then(reload)
  }, [mode, running, flush, reload])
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
      if (n >= 1 && n <= 4 && modesRef.current[n - 1]) { e.preventDefault(); setMode(modesRef.current[n - 1]) }
      else if (e.key === 'e') { e.preventDefault(); setSourceMode((r) => !r) }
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
  // 编辑页一直按源码找（替换要改的就是它，也免得左右两栏各数一遍）；阅读版式与对照页展开替换后才换成源码
  const byBlock = !!find && text !== null && (mode === 'edit' || (replacing && mode === 'source' && !rawSource))
  const byRow = replacing && mode === 'pair'
  const units = useMemo<Unit[] | null>(() => {
    if (byRow) {
      const done = (pairs.rows ?? []).filter((r) => !r.verbatim && r.status === 'done' && r.translation)
      return footnotesLast(done, (r) => r.source).map((r) => ({ key: r.index, text: r.translation! }))
    }
    if (!byBlock) return null
    const list = splitParagraphs(text ?? '').map((t, key) => ({ key, text: t }))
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

  const extensions = useMemo(
    () => [
      markdown({ codeLanguages: languages }),
      EditorView.lineWrapping,
      sourceHighlight
    ],
    []
  )
  const editor = (
    <CodeMirror
      value={text ?? ''}
      height="100%"
      className="yi-editor h-full text-sm"
      theme="none"
      basicSetup={{ highlightActiveLine: false, highlightActiveLineGutter: false, foldGutter: false, syntaxHighlighting: false }}
      extensions={extensions}
      onChange={onChange}
    />
  )
  const preview = (
    <div ref={previewRef} className="h-full overflow-auto">
      <div className="mx-auto max-w-3xl px-8 py-8"><Markdown docId={doc.id}>{text ?? ''}</Markdown></div>
    </div>
  )

  return (
    <div className="flex h-full flex-col">
      <div className="flex items-center gap-3 border-b px-4 py-2 select-none">
        <Tabs value={mode} onValueChange={(v) => setMode(v as Mode)}>
          <TabsList>
            {doc.hasPdf && <TabsTrigger value="source">原文</TabsTrigger>}
            <TabsTrigger value="edit">编辑</TabsTrigger>
            <TabsTrigger value="preview">预览</TabsTrigger>
            {hasPair && <TabsTrigger value="pair">对照</TabsTrigger>}
          </TabsList>
        </Tabs>
        {mode !== 'pair' && (
          <span className="text-muted-foreground flex items-center gap-1 text-xs">
            {save === 'saved' ? <><Check className="size-3" /> 已保存</> : <><Loader2 className="size-3 animate-spin" /> {save === 'saving' ? '保存中…' : '未保存'}</>}
          </span>
        )}
        {mode === 'source' ? (
          <Tooltip>
            <TooltipTrigger asChild>
              <Button size="icon" variant="outline" className="ml-auto size-8" aria-label={sourceMode ? '切换到阅读版式' : '切换到源码模式'} onClick={() => setSourceMode((r) => !r)}>
                {sourceMode ? <PencilLine /> : <FileCode2 />}
              </Button>
            </TooltipTrigger>
            <TooltipContent>{sourceMode ? '阅读版式（⌘E）' : '源码模式（⌘E）'}</TooltipContent>
          </Tooltip>
        ) : (
        <PairControls pairs={pairsView} mode={mode} linked={linked} onLinkedChange={setLinked} onStarted={() => setMode('pair')} />
        )}
      </div>
      <div className="relative min-h-0 flex-1">
        {find && (
          <FindBar
            root={content} request={find} units={byRow && pairs.running ? null : units} replacing={replacing} canReplace note={note}
            onToggleReplace={() => {
              setReplaceOpen(!replacing)
              if (mode === 'preview') setMode('edit')
            }}
            onReplace={async (changes) => (mode === 'pair' ? replaceRows(changes) : replaceBlocks(changes))}
            onReveal={onReveal} onClose={closeFind}
          />
        )}
        <div ref={content} className="h-full">
        {mode === 'pair' ? (
          <PairView doc={doc} pairs={pairsView} linked={linked} reveal={byRow ? reveal : null} />
        ) : text === null ? (
          <div className="space-y-3 p-8"><Skeleton className="h-6 w-1/2" /><Skeleton className="h-4 w-full" /><Skeleton className="h-4 w-5/6" /></div>
        ) : mode === 'source' ? (
          <ResizablePanelGroup orientation="horizontal" defaultLayout={sourceLayout.defaultLayout} onLayoutChanged={sourceLayout.onLayoutChanged}>
            <ResizablePanel id="pdf" defaultSize="50%" minSize="25%">
              <Suspense fallback={<div className="space-y-3 p-8"><Skeleton className="h-6 w-1/2" /><Skeleton className="h-4 w-full" /></div>}><PdfViewer docId={doc.id} /></Suspense>
            </ResizablePanel>
            <ResizableHandle withHandle />
            <ResizablePanel id="text" defaultSize="50%" minSize="25%">
              {sourceMode ? <div className="h-full overflow-auto">{editor}</div> : <RowEditor inline docId={doc.id} text={text} onChange={onChange} linked={linked} history={history.current} reveal={reveal} />}
            </ResizablePanel>
          </ResizablePanelGroup>
        ) : mode === 'edit' ? (
          <RowEditor docId={doc.id} text={text} onChange={onChange} linked={linked} history={history.current} reveal={reveal} />
        ) : (
          preview
        )}
        </div>
      </div>
    </div>
  )
}
