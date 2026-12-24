/** 转录页：先定目标；开始后左边是 Agent 一步步在做什么，右边是正在写的稿子。要联网时在这里点头。 */
import { lazy, memo, Suspense, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { ArrowDown, ArrowUp, ChevronRight, CircleAlert, Ellipsis, FilePen, FileText, Globe, Image, Loader2, Pause, Play, RotateCcw, ScanText, Target, Terminal, Undo2 } from 'lucide-react'
import { toast } from 'sonner'
import { grow } from '@shared/live'
import { AT_ONCE, draftImages, SAID, type ScribeSnapshot, type ScribeView } from '@shared/scribe'
import type { ChatActivity, ChatReplyPart, DocRecord } from '@shared/types'
import { Left } from '@/components/convert-status'
import { LivePage } from '@/components/live-draft'
import { Markdown } from '@/components/markdown'
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/components/ui/alert-dialog'
import { Button } from '@/components/ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { Label } from '@/components/ui/label'
import { useLocationNotice } from '@/hooks/use-location-notice'
import { usePdfLocation } from '@/hooks/use-pdf-location'
import { useClaude } from '@/lib/claude'
import { useReading } from '@/lib/reading'
import { cn } from '@/lib/utils'

const PdfViewer = lazy(() => import('@/components/pdf-viewer').then((m) => ({ default: m.PdfViewer })))

const said = (e: unknown) => String(e instanceof Error ? e.message : e).replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '')
const act = (job: Promise<unknown>) => void job.catch((e) => toast.error('操作失败', { description: said(e) }))

function useScribe(id: string) {
  const [state, setState] = useState<ScribeSnapshot | null>(null)
  useEffect(() => {
    let alive = true
    // 先听着再去取：取回来的那一份已经包含之前的全部过程，之后的接着往上加
    const off = window.yi.scribe.onEvent((e) => {
      if (e.id !== id) return
      setState((s) => (!s ? s : e.type === 'view' ? { ...e.view, parts: e.view.state === 'setup' ? [] : s.parts } : { ...s, parts: grow({ parts: s.parts }, e.event).parts ?? [] }))
    })
    void window.yi.scribe.get(id).then((s) => { if (alive) setState(s) })
    return () => { alive = false; off() }
  }, [id])
  return state
}

type Ocr = { ocrReady: number; onLocationSettings(): void }

export function ScribePage({ doc, onKept, ...ocr }: { doc: DocRecord; /** 回到了原来的稿子 */ onKept(): void } & Ocr) {
  const view = useScribe(doc.id)
  if (!view) return <div data-scribe={doc.id} className="h-full" />
  return view.state === 'setup' ? <Setup doc={doc} view={view} onKept={onKept} /> : <Run doc={doc} view={view} onKept={onKept} {...ocr} />
}

const hasDraft = (doc: DocRecord) => doc.files.some((f) => f.endsWith('_cleaned.md'))
/** 重新识别时：不做了，回到原来的稿子 */
const Keep = ({ id, onKept }: { id: string; onKept(): void }) => <Button size="sm" variant="ghost" className="text-muted-foreground" onClick={() => act(window.yi.scribe.keep(id).then(onKept))}><Undo2 /> 沿用原来的稿子</Button>

const SETUP_PDF_KEY = 'yi.scribe.setup.pdf'

/** 开始前：左边是原件（可关），右边一张任务单。顶栏和进度页同一条，点了开始只是单子换成过程 */
function Setup({ doc, view, onKept }: { doc: DocRecord; view: ScribeView; onKept(): void }) {
  const [goal, setGoal] = useState(view.goal)
  const [rules, setRules] = useState(view.rules)
  const [own, setOwn] = useState<{ goal: string; rules: string } | null>(null)
  const [pdf, setPdf] = useState(() => localStorage.getItem(SETUP_PDF_KEY) !== '0')
  const [busy, setBusy] = useState(false)
  useEffect(() => { void window.yi.scribe.defaults().then(setOwn, () => {}) }, [])
  /** 边改边记：切到别的文档再回来还在 */
  const change = (goal: string, rules: string) => { setGoal(goal); setRules(rules); void window.yi.scribe.edit(doc.id, goal, rules).catch(() => {}) }
  const start = async () => {
    setBusy(true)
    try { await window.yi.scribe.start(doc.id, goal, rules) } catch (e) { toast.error('没有开始', { description: said(e) }) }
    setBusy(false)
  }
  const toggle = () => { localStorage.setItem(SETUP_PDF_KEY, pdf ? '0' : '1'); setPdf(!pdf) }
  const field = 'w-full resize-none bg-transparent px-5 outline-none'
  const changed = own && (goal !== own.goal || rules !== own.rules)
  return (
    <div data-scribe={doc.id} className="@container flex h-full flex-col">
      <header className="flex shrink-0 flex-wrap items-center justify-between gap-x-6 gap-y-2 border-b px-5 py-4">
        <h2 className="font-serif text-2xl leading-tight font-semibold">给 Agent 定个目标</h2>
        <div className="flex gap-1">
          {hasDraft(doc) && <Keep id={doc.id} onKept={onKept} />}
          <Button size="sm" variant={pdf ? 'secondary' : 'ghost'} aria-pressed={pdf} className="hidden @4xl:inline-flex" onClick={toggle}><FileText /> PDF</Button>
        </div>
      </header>
      <div className={cn('grid min-h-0 flex-1 grid-cols-[minmax(0,1fr)]', pdf && '@4xl:grid-cols-2 @4xl:divide-x')}>
        {pdf && <div className="hidden min-h-0 @4xl:block" aria-label="PDF 原件" data-scribe-pdf=""><Suspense fallback={null}><PdfViewer docId={doc.id} /></Suspense></div>}
        <div className="flex min-h-0 flex-col overflow-y-auto p-6">
          <section data-brief="" className="bg-card focus-within:border-ring mx-auto flex min-h-96 w-full max-w-3xl flex-1 flex-col rounded-xl border shadow-sm">
            <Label htmlFor="scribe-goal" className="text-muted-foreground px-5 pt-4 text-xs font-normal">目标</Label>
            <textarea id="scribe-goal" value={goal} onChange={(e) => change(e.target.value, rules)} placeholder="要它做成什么样" className={cn(field, 'placeholder:text-muted-foreground field-sizing-content max-h-[30vh] min-h-16 shrink-0 pt-1.5 pb-5 font-serif text-lg leading-relaxed')} />
            <div className="mx-5 flex h-10 shrink-0 items-end justify-between border-t">
              <Label htmlFor="scribe-rules" className="text-muted-foreground text-xs font-normal">排版和表格规则</Label>
              {changed && <Button size="xs" variant="ghost" className="text-muted-foreground -mr-1.5 -mb-1" onClick={() => change(own.goal, own.rules)}><RotateCcw /> 恢复自带的</Button>}
            </div>
            <textarea id="scribe-rules" value={rules} onChange={(e) => change(goal, e.target.value)} className={cn(field, 'min-h-32 flex-1 pt-2 pb-4 text-sm leading-relaxed')} />
            <div className="flex shrink-0 items-center justify-between gap-4 border-t py-3 pr-3 pl-5">
              <p className="text-muted-foreground min-w-0 text-xs">{view.using && `这篇从头到尾用 ${view.using}，要换先去设置里改。`}</p>
              <Button disabled={busy || !goal.trim()} onClick={() => void start()}><Play /> 开始转录</Button>
            </div>
          </section>
          <p className="text-muted-foreground mx-auto mt-3 w-full max-w-3xl shrink-0 px-5 text-xs leading-relaxed">改动只用在这一篇。Agent 只能动这篇文档的工作文件夹，要联网会先问你。{hasDraft(doc) && '现在的稿子等新的做完才换，换之前会另存一份。'}</p>
        </div>
      </div>
    </div>
  )
}

const ICON: Record<string, typeof Terminal> = { bash: Terminal, read: FileText, write: FilePen, edit: FilePen, view_page: ScanText, zoom_page: ScanText, capture_figure: Image, find_figure: Image, get_goal: Target, update_goal: Target }

/** 用户说的话 */
const Said = ({ text, waiting }: { text: string; waiting?: boolean }) => (
  <div className="my-1.5 ml-auto w-fit max-w-[85%]">
    <p className="bg-muted rounded-xl px-3 py-2 text-sm break-words whitespace-pre-wrap select-text">{text}</p>
    {waiting && <p className="text-muted-foreground mt-1 text-right text-xs">做完手头这一步就看</p>}
  </div>
)

function Step({ step }: { step: ChatActivity }) {
  const [open, setOpen] = useState(false)
  const Icon = ICON[step.tool ?? ''] ?? FileText
  const more = !!(step.detail || step.output)
  const seconds = step.finishedAt ? Math.round((step.finishedAt - step.startedAt) / 1000) : 0
  return (
    <li>
      <button type="button" disabled={!more} aria-expanded={more ? open : undefined} onClick={() => setOpen(!open)}
        className="text-muted-foreground enabled:hover:text-foreground focus-visible:ring-ring flex w-full items-center gap-2 rounded px-1 py-1 text-left text-xs outline-none focus-visible:ring-2">
        <Icon aria-hidden className="size-3.5 shrink-0" />
        <span className={cn('min-w-0 truncate', step.status === 'running' && 'agent-activity-shimmer')}>{step.label}</span>
        {more && <ChevronRight aria-hidden className={cn('size-3 shrink-0 motion-safe:transition-transform', open && 'rotate-90')} />}
        <span className="ml-auto shrink-0 tabular-nums">
          {step.status === 'failed' ? <span className="text-destructive">失败</span> : step.status === 'interrupted' ? '中断' : step.status === 'running' ? '' : seconds > 1 ? `${seconds} 秒` : ''}
        </span>
      </button>
      {open && more && (
        <div className="mt-1 mb-2 ml-6 grid gap-1.5">
          {[step.detail, step.output].map((text, i) => text && <pre key={i} aria-label={i ? '输出' : '内容'} className={cn('max-h-64 overflow-auto rounded-md border px-2.5 py-2 font-mono text-xs leading-relaxed break-words whitespace-pre-wrap select-text', i ? 'text-muted-foreground' : 'bg-muted/50')}>{text}</pre>)}
        </div>
      )}
    </li>
  )
}

const Part = memo(function Part({ docId, part, last }: { docId: string; part: ChatReplyPart; last: boolean }) {
  return (
    <div className={cn(!last && '[contain-intrinsic-size:auto_4rem] [content-visibility:auto]')}>
      {part.type === 'text' ? <Markdown docId={docId} sidebar className="px-1">{part.text}</Markdown> : <ol>{part.steps.map((s) => (s.tool === SAID ? <li key={s.key}><Said text={s.label} /></li> : <Step key={s.key} step={s} />))}</ol>}
    </div>
  )
})

/** 过程：跟着最新的一行走；往回翻时不抢，点一下再回到底 */
function Log({ docId, view }: { docId: string; view: ScribeSnapshot }) {
  const box = useRef<HTMLDivElement>(null)
  const [follow, setFollow] = useState(true)
  useLayoutEffect(() => { if (follow && box.current) box.current.scrollTop = box.current.scrollHeight }, [view.parts, view.doing, view.notes, follow])
  const live = view.state === 'running'
  return (
    <div className="relative min-h-0 flex-1">
      <div ref={box} tabIndex={0} aria-label="运作过程" className="h-full overflow-y-auto px-5 py-4 outline-none"
        onScroll={(e) => { const el = e.currentTarget; setFollow(el.scrollHeight - el.scrollTop - el.clientHeight < 40) }}>
        <div className="grid grid-cols-[minmax(0,1fr)] gap-3">
          {view.parts.map((p, i) => <Part key={i} docId={docId} part={p} last={i >= view.parts.length - 2} />)}
          {view.notes?.map((n, i) => <Said key={i} text={n.text} waiting={live} />)}
          {view.state === 'queued' && <p className="text-muted-foreground px-1 text-sm">最多同时转录 {AT_ONCE} 篇，前面有一篇做完就自动开始。</p>}
          {live && !view.ask && <p className="text-muted-foreground flex items-center gap-2 px-1 text-xs"><Loader2 aria-hidden className="size-3.5 shrink-0 motion-safe:animate-spin" /><span className="min-w-0 break-words">{view.doing}</span></p>}
        </div>
      </div>
      {!follow && <Button size="xs" variant="outline" className="bg-popover hover:bg-accent dark:bg-popover dark:hover:bg-accent absolute bottom-3 left-1/2 -translate-x-1/2 shadow-md" onClick={() => setFollow(true)}><ArrowDown /> 回到最新</Button>}
    </div>
  )
}

function Ask({ id, ask }: { id: string; ask: NonNullable<ScribeView['ask']> }) {
  return (
    <section role="alertdialog" aria-label="联网请求" className="mx-4 mb-3 rounded-lg border p-3 shadow-sm">
      <h3 className="flex items-center gap-2 text-sm font-medium"><Globe aria-hidden className="text-signal size-4 shrink-0" /><span className="min-w-0 break-all">允许访问 {ask.host} 吗？</span></h3>
      {ask.command && <pre className="bg-muted/50 mt-2 max-h-28 overflow-auto rounded-md px-2.5 py-2 font-mono text-xs break-words whitespace-pre-wrap select-text">{ask.command}</pre>}
      <p className="text-muted-foreground mt-2 text-xs">允许后，这一篇再访问它不用再问。能读写的仍只有工作文件夹。</p>
      <div className="mt-3 flex justify-end gap-2">
        <Button size="sm" variant="outline" onClick={() => act(window.yi.scribe.answer(id, false))}>不允许</Button>
        <Button size="sm" onClick={() => act(window.yi.scribe.answer(id, true))}>允许</Button>
      </div>
    </section>
  )
}

function Clock({ view }: { view: ScribeView }) {
  const [, tick] = useState(0)
  useEffect(() => { if (!view.startedAt) return; const t = setInterval(() => tick((n) => n + 1), 10_000); return () => clearInterval(t) }, [view.startedAt])
  const minutes = Math.floor((view.spent + (view.startedAt ? Date.now() - view.startedAt : 0)) / 60_000)
  return <span>{minutes < 1 ? '不到 1 分钟' : minutes < 60 ? `已用 ${minutes} 分钟` : `已用 ${Math.floor(minutes / 60)} 小时 ${minutes % 60} 分`}</span>
}

/** 随时插话：做着的时候有字就是发送，没字就是暂停；停着的时候没字就是继续 */
function Composer({ id, live }: { id: string; live: boolean }) {
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  const words = text.trim()
  const run = async () => {
    if (busy) return
    setBusy(true)
    try {
      if (words) { await window.yi.scribe.tell(id, words); setText('') }
      else if (live) await window.yi.scribe.stop(id)
      else await window.yi.scribe.resume(id, '')
    } catch (e) { toast.error(words ? '没有发出去' : '操作失败', { description: said(e) }) }
    setBusy(false)
  }
  const [name, Icon] = words ? ['发送', ArrowUp] as const : live ? ['暂停', Pause] as const : ['继续', Play] as const
  return (
    <form className="bg-card focus-within:border-ring mx-4 mb-4 flex shrink-0 items-end gap-1 rounded-xl border p-1.5 shadow-sm" onSubmit={(e) => { e.preventDefault(); void run() }}>
      <textarea
        rows={1} value={text} aria-label="和 Agent 说" placeholder={live ? '请输入...' : '补充一句，或者直接继续'} onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); if (words) void run() } }}
        className="placeholder:text-muted-foreground field-sizing-content max-h-40 min-h-8 min-w-0 flex-1 resize-none bg-transparent px-2 py-1.5 text-sm leading-5 outline-none"
      />
      <Button type="submit" size="icon-sm" className="rounded-[calc(var(--radius-xl)-0.375rem)]" aria-label={name} title={name} disabled={busy}><Icon /></Button>
    </form>
  )
}

const PDF_KEY = 'yi.scribe.pdf'
type Side = 'log' | 'pdf' | 'draft'

/** 一个字都还没抄时，在正文开头的位置留一行灰字，说清楚为什么空着 */
const blank = (view: ScribeView) => view.state === 'queued' ? '轮到这篇后，抄好的稿子会显示在这里。'
  : view.ask ? '答复联网请求后，它会接着做。'
  : view.state === 'running' ? '抄好的稿子会显示在这里。'
  : '还没有稿子，继续后会显示在这里。'

function Run({ doc, view, onKept, ocrReady, onLocationSettings }: { doc: DocRecord; view: ScribeSnapshot; onKept(): void } & Ocr) {
  const [side, setSide] = useState<Side>('log')
  const [pdf, setPdf] = useState(() => localStorage.getItem(PDF_KEY) === '1')
  const [asking, setAsking] = useState(false)
  const live = view.state === 'running'
  const { status } = useClaude(!!view.using?.startsWith('Claude Code'))
  const load = useCallback(async () => draftImages(await window.yi.scribe.draft(doc.id)), [doc.id])
  // PDF 和稿子互相点着跳：两栏都看得见时才有意义
  const [text, setText] = useState<string | null>(null) // null：还没取回来
  const { clickLocation } = useReading()
  const linked = clickLocation && (pdf || side === 'pdf')
  const location = usePdfLocation(doc.id, text ?? '', linked, view.state === 'done' ? undefined : '稿子里没找到这一处，可能还没抄到')
  useLocationNotice(doc.id, location, linked, ocrReady, onLocationSettings)
  const pdfColumn = useRef<HTMLDivElement>(null), draftColumn = useRef<HTMLDivElement>(null)
  const both = () => !!pdfColumn.current?.clientWidth && !!draftColumn.current?.clientWidth
  const queued = view.state === 'queued'
  const headline = queued ? '排队中' : view.ask ? '等你点头' : live ? '正在转录' : view.state === 'done' ? '转录完成' : view.error ? '停下了' : '已暂停'
  const toggle = () => { localStorage.setItem(PDF_KEY, pdf ? '0' : '1'); setPdf(!pdf) }
  /** 窄的时候一次看一栏，宽的时候并排 */
  const column = (key: Side) => cn('min-h-0 min-w-0 flex-col', side === key ? 'flex' : 'hidden', key === 'pdf' && !pdf ? '@4xl:hidden' : '@4xl:flex')
  return (
    <div data-scribe={doc.id} className="@container flex h-full flex-col">
      <header className="shrink-0 border-b px-5 py-4">
        <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2">
          <h2 role="status" className="font-serif text-2xl leading-tight font-semibold">{headline}</h2>
          <div className="text-muted-foreground flex flex-wrap items-center gap-x-4 text-xs leading-5 tabular-nums">
            {view.using && <span className="max-w-56 truncate">{view.using}</span>}
            <Left limits={status?.limits} />
            <Clock view={view} />
            <span className="flex gap-1">
              <Button size="sm" variant={pdf ? 'secondary' : 'ghost'} aria-pressed={pdf} className="hidden @4xl:inline-flex" onClick={toggle}><FileText /> PDF</Button>
              <DropdownMenu>
                <DropdownMenuTrigger asChild><Button size="icon-sm" variant="ghost" aria-label="更多"><Ellipsis /></Button></DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  <DropdownMenuItem className="pl-2" onSelect={() => setAsking(true)}><RotateCcw className="size-4" /> 重新开始…</DropdownMenuItem>
                  {hasDraft(doc) && <DropdownMenuItem className="pl-2" onSelect={() => act(window.yi.scribe.keep(doc.id).then(onKept))}><Undo2 className="size-4" /> 沿用原来的稿子</DropdownMenuItem>}
                </DropdownMenuContent>
              </DropdownMenu>
            </span>
          </div>
        </div>
        <div role="tablist" aria-label="看哪一边" className="mt-3 flex gap-1 @4xl:hidden">
          {([['log', '过程'], ['pdf', 'PDF'], ['draft', '稿子']] as const).map(([key, name]) => <Button key={key} role="tab" aria-selected={side === key} size="sm" variant={side === key ? 'secondary' : 'ghost'} onClick={() => setSide(key)}>{name}</Button>)}
        </div>
      </header>
      <div className={cn('grid min-h-0 flex-1 grid-cols-[minmax(0,1fr)] @4xl:divide-x', pdf ? '@4xl:grid-cols-[minmax(0,4fr)_minmax(0,5fr)_minmax(0,5fr)]' : '@4xl:grid-cols-[minmax(0,5fr)_minmax(0,6fr)]')}>
        <div className={column('log')}>
          <Log docId={doc.id} view={view} />
          {view.ask && <Ask id={doc.id} ask={view.ask} />}
          {view.error && <p role="alert" className="text-destructive mx-5 mb-3 flex gap-2 text-sm break-words select-text"><CircleAlert aria-hidden className="mt-0.5 size-4 shrink-0" /><span className="min-w-0">{view.error}</span></p>}
          {view.state !== 'done' && <Composer id={doc.id} live={live || queued} />}
        </div>
        <div ref={pdfColumn} className={column('pdf')} aria-label="PDF 原件" data-scribe-pdf="">
          {(pdf || side === 'pdf') && <Suspense fallback={null}><PdfViewer docId={doc.id} onPdf={location.onPdf} destination={location.toPdf} onLocation={linked ? (...at) => { if (both()) location.fromPdf(...at) } : undefined} /></Suspense>}
        </div>
        <div ref={draftColumn} className={cn('relative', column('draft'))} aria-label="正在写的稿子">
          <LivePage docId={doc.id} load={load} live={live} onText={setText} destination={location.toText} onLocation={linked ? (...at) => { if (both()) location.fromText(...at) } : undefined} />
          {text !== null && !text.trim() && view.state !== 'done' && <div data-blank="" className="pointer-events-none absolute inset-x-0 top-0 px-8 py-10"><p className="reading-column text-muted-foreground font-serif leading-relaxed">{blank(view)}</p></div>}
        </div>
      </div>
      <AlertDialog open={asking} onOpenChange={setAsking}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>丢掉已经抄的，重新开始？</AlertDialogTitle>
            <AlertDialogDescription>这次写的稿子和过程都会删掉，回到定目标那一步。</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>取消</AlertDialogCancel>
            <AlertDialogAction onClick={() => act(window.yi.scribe.reset(doc.id))}>重新开始</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  )
}
