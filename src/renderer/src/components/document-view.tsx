import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import CodeMirror from '@uiw/react-codemirror'
import { EditorView } from '@codemirror/view'
import { markdown } from '@codemirror/lang-markdown'
import { languages } from '@codemirror/language-data'
import { sourceHighlight } from '@/lib/source-theme'
import { Check, FileCode2, Loader2, PencilLine } from 'lucide-react'
import { FindBar } from '@/components/find-bar'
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
  // 文档内查找：0 为关闭；每按一次 ⌘F 加一，让输入框重新全选
  const [find, setFind] = useState(0)
  const content = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || e.shiftKey || e.key.toLowerCase() !== 'f') return
      e.preventDefault()
      e.stopPropagation() // 不让编辑器弹出它自带的查找框
      setFind((n) => n + 1)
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
      <div className="flex items-center gap-3 border-b px-4 py-2">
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
        {find > 0 && <FindBar root={content} focusKey={find} onClose={() => setFind(0)} />}
        <div ref={content} className="h-full">
        {mode === 'pair' ? (
          <PairView doc={doc} pairs={pairsView} linked={linked} />
        ) : text === null ? (
          <div className="space-y-3 p-8"><Skeleton className="h-6 w-1/2" /><Skeleton className="h-4 w-full" /><Skeleton className="h-4 w-5/6" /></div>
        ) : mode === 'source' ? (
          <ResizablePanelGroup orientation="horizontal" defaultLayout={sourceLayout.defaultLayout} onLayoutChanged={sourceLayout.onLayoutChanged}>
            <ResizablePanel id="pdf" defaultSize="50%" minSize="25%">
              <Suspense fallback={<div className="space-y-3 p-8"><Skeleton className="h-6 w-1/2" /><Skeleton className="h-4 w-full" /></div>}><PdfViewer docId={doc.id} /></Suspense>
            </ResizablePanel>
            <ResizableHandle withHandle />
            <ResizablePanel id="text" defaultSize="50%" minSize="25%">
              {sourceMode ? <div className="h-full overflow-auto">{editor}</div> : <RowEditor inline docId={doc.id} text={text} onChange={onChange} linked={linked} history={history.current} />}
            </ResizablePanel>
          </ResizablePanelGroup>
        ) : mode === 'edit' ? (
          <RowEditor docId={doc.id} text={text} onChange={onChange} linked={linked} history={history.current} />
        ) : (
          preview
        )}
        </div>
      </div>
    </div>
  )
}
