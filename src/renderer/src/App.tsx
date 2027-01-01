import { FLOOR, share, type Columns } from '@shared/share-width'
import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { AnimatePresence, motion } from 'motion/react'
import { useDropzone } from 'react-dropzone'
import { FileDown, FileUp, KeyRound, PanelRight, RotateCcw } from 'lucide-react'
import { usePanelRef } from 'react-resizable-panels'
import { toast } from 'sonner'
import { agentReady, usedOf, whenOf } from '@/lib/claude'
import type { DocRecord, FolderRecord } from '@shared/types'
import type { LibraryQuery } from '@shared/library-search'
import { AppSidebar, SidebarToggle } from '@/components/app-sidebar'
import { ScribePage } from '@/components/scribe-page'
import { DeleteDialog, DeleteFolderDialog, NameDialog, type NameRequest } from '@/components/doc-dialogs'
import type { SearchTarget } from '@/components/document-view'
import { useReadingKeys } from '@/hooks/use-reading-keys'
import { Button } from '@/components/ui/button'
import { isSliding, SLID, useSlide } from '@/lib/slide'
import { CoverConfirm, confirmCover } from '@/components/cover-confirm'
import { coveredByTranslation } from '@shared/covered'
import { bindDock, dockWasOpen, isShown, showTab, useDock } from '@/lib/panel'
import { sideBySide } from '@shared/dock'
import { reorder } from '@shared/tree'
import { onManagePrompts } from '@/lib/prompts'
import { cn } from '@/lib/utils'
import { ResizableHandle, ResizablePanel, ResizablePanelGroup } from '@/components/ui/resizable'
import { SidebarProvider } from '@/components/ui/sidebar'
import { useLibrary } from '@/hooks/use-library'
import { setViewing } from '@/lib/doc-status'

// 阅读和编辑那一套代码很大，启动时还用不上：列表画出来之后马上在后台载入，点开文章时通常已经好了
let ready: typeof import('@/components/document-view').DocumentView | null = null
const loadView = () => import('@/components/document-view').then((m) => ({ default: (ready = m.DocumentView) }))
const LazyView = lazy(loadView)
const SettingsDialog = lazy(() => import('@/components/settings-dialog').then((m) => ({ default: m.SettingsDialog })))

const SIDEBAR_MAX = 420
const SIDEBAR_KEY = 'yi.sidebar.width'
const savedWidth = () => Math.min(SIDEBAR_MAX, Math.max(FLOOR.side, Number(localStorage.getItem(SIDEBAR_KEY)) || 280))
// 右侧栏左右分屏时是两栏的宽度，另记一份
const DOCK_KEY = 'yi.dock.width'
const SPLIT_KEY = 'yi.dock.split'
const DOCK_MAX = 1200
/** 正拖着侧栏或右侧栏的分隔条：这时去校正宽度，会把它从手里拽回去 */
const dragging = () => !!document.querySelector('#sidebar-resize[data-separator="active"], #dock-resize[data-separator="active"]')
const dockLeast = (split: boolean) => (split ? FLOOR.dock * 2 : FLOOR.dock)
const savedDockWidth = (split: boolean) => {
  const one = Number(localStorage.getItem(DOCK_KEY) ?? localStorage.getItem('yi.note.width') ?? localStorage.getItem('yi.chat.width')) || 400
  const want = split ? Number(localStorage.getItem(SPLIT_KEY)) || Math.max(one, 640) : one
  return Math.min(DOCK_MAX, Math.max(dockLeast(split), want))
}

const SIDEBAR_OPEN_KEY = 'yi.sidebar.open'

export default function App() {
  const { docs, folders, order, loaded, refresh, edit } = useLibrary()
  const [activeId, setActiveId] = useState<string | null>(window.yi.app.lastPage?.id ?? null)
  useEffect(() => { if (!activeId) window.yi.app.keepPage(null) }, [activeId])
  // 侧边栏的全局查找：正在查的词，和刚点开的那一处
  const [search, setSearch] = useState<LibraryQuery | null>(null)
  const [target, setTarget] = useState<SearchTarget | null>(null)
  const openFound = (t: SearchTarget) => { setTarget(t); setActiveId(t.id) }
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [locationRequest, setLocationRequest] = useState(0)
  const [promptsRequest, setPromptsRequest] = useState(0)
  useEffect(() => onManagePrompts(() => { setPromptsRequest((n) => n + 1); setSettingsOpen(true) }), [])
  const [ocrReady, setOcrReady] = useState(0)
  const openLocationSettings = () => { setLocationRequest((n) => n + 1); setSettingsOpen(true) }
  const [settingsEverOpen, setSettingsEverOpen] = useState(false)
  useEffect(() => { if (settingsOpen) setSettingsEverOpen(true) }, [settingsOpen])
  const [nameRequest, setNameRequest] = useState<NameRequest | null>(null)
  const [deletingFolder, setDeletingFolder] = useState<FolderRecord | null>(null)
  const [deleting, setDeleting] = useState<DocRecord[]>([])
  const [configured, setConfigured] = useState(true)
  const active = docs.find((d) => d.id === activeId) ?? null
  const viewing = !!active && active.stage !== 'scribe' && active.stage !== 'failed' && active.files.length > 0
  // 右侧栏（笔记、提问、修改、批注）：按钮在顶部栏右上角。内容放在贴着右边的一层里，下面的面板只负责给它占地方；
  // 点了「铺满」时，这一层盖住论文，论文不用跟着重排
  const [dock, setDock] = useState(dockWasOpen)
  const [dockMounted, setDockMounted] = useState(dock)
  const [dockSlot, setDockSlot] = useState<HTMLElement | null>(null)
  const [wide, setWide] = useState(false)
  const split = sideBySide(useDock())
  const dockPanel = usePanelRef()
  const docBox = useRef<HTMLDivElement>(null)
  const pageBox = useRef<HTMLDivElement>(null)
  const dockWidth = useRef(savedDockWidth(split))
  const dockOpening = useRef(false)
  const sideOpening = useRef(false)
  /** 眼下各栏该多宽：按用户自己拖的宽度，放不下就一起变窄。next 是正要开合的那一栏 */
  const planned = (next: Partial<Record<keyof Columns, boolean>> = {}): Columns => {
    const on = { side: next.side ?? sidebarOpen, dock: viewing && !wide && (next.dock ?? dock) }
    return share(window.innerWidth - 2, { side: on.side ? savedWidth() : 0, dock: on.dock ? savedDockWidth(split) : 0 }, dockLeast(split)) // 两条分隔线
  }
  const widths = (): Columns => ({ side: sidebarPanel.current?.getSize().inPixels ?? 0, dock: dockPanel.current?.getSize().inPixels ?? 0 })
  const sized = { side: (w: number) => sidebarPanel.current?.resize(w), dock: (w: number) => { dockPanel.current?.resize(w); dockSlot?.style.setProperty('--dock', `${w}px`) } }
  /** 一栏滑动时，另一栏跟着让出或收回地方 */
  const others = useRef<{ from: Columns; to: Columns }>(null)
  const yieldTo = (p: number, me: keyof Columns, open: boolean) => {
    if (!others.current) return
    const { from, to } = others.current
    const k = open ? p : 1 - p
    for (const c of ['side', 'dock'] as const) if (c !== me && from[c] && to[c] && Math.abs(from[c] - to[c]) >= 1) sized[c](from[c] + (to[c] - from[c]) * k)
  }
  const showDock = useSlide('dock', dock, {
    read: (open) => { others.current = { from: widths(), to: planned({ dock: open }) }; dockOpening.current = open; if (!wide) { dockWidth.current = (open ? others.current.to.dock : others.current.from.dock) || dockWidth.current; dockSlot?.style.setProperty('--dock', `${dockWidth.current}px`) } },
    begin: (open) => {
      flushSync(() => { setDock(open); if (open) setDockMounted(true) })
      flushSync(() => dockPanel.current?.collapse())
    },
    frame: (p) => {
      yieldTo(p, 'dock', dockOpening.current)
      if (pageBox.current && !wide) pageBox.current.style.marginRight = `${p * dockWidth.current}px`
      if (dockSlot) dockSlot.style.transform = `translateX(${(1 - p) * 100}%)`
    },
    end: (open) => {
      flushSync(() => { if (open && !wide) dockPanel.current?.resize(dockWidth.current); else if (!open) { setDockMounted(false); setWide(false) } })
      if (pageBox.current) pageBox.current.style.marginRight = ''
      if (dockSlot) dockSlot.style.transform = ''
    }
  })
  const [sidebarOpen, setSidebarOpen] = useState(() => localStorage.getItem(SIDEBAR_OPEN_KEY) !== 'false')
  useEffect(() => localStorage.setItem(SIDEBAR_OPEN_KEY, String(sidebarOpen)), [sidebarOpen])
  const [sidebarStart] = useState(() => (sidebarOpen ? savedWidth() : 0))
  const sidebarPanel = usePanelRef()
  const sidebarBox = useRef<HTMLDivElement>(null)
  const header = useRef<HTMLElement>(null)
  const headerToggle = useRef<HTMLDivElement>(null)
  const sidebarWidth = useRef(0)
  /** 拖到底收起不走这里，由面板的 onResize 回报。 */
  const showSidebar = useSlide('left', sidebarOpen, {
    read: (open) => { others.current = { from: widths(), to: planned({ side: open }) }; sidebarWidth.current = open ? others.current.to.side : others.current.from.side; sideOpening.current = open },
    begin: (open) => {
      flushSync(() => setSidebarOpen(open))
      flushSync(() => sidebarPanel.current?.collapse())
      sidebarBox.current!.style.width = `${sidebarWidth.current}px`
    },
    frame: (p) => {
      const left = p * sidebarWidth.current
      yieldTo(p, 'side', sideOpening.current)
      mainBox.current!.style.marginLeft = `${left}px`
      header.current!.style.paddingLeft = `${Math.max(12, 80 - left)}px` // 始终让开窗口的红绿灯
      Object.assign(headerToggle.current!.style, { width: `${32 * (1 - p)}px`, marginRight: `${-8 * p}px`, opacity: String(1 - p) })
    },
    end: (open) => {
      if (open) flushSync(() => sidebarPanel.current?.resize(sidebarWidth.current))
      sidebarBox.current!.style.width = open ? '' : `${savedWidth()}px`
      mainBox.current!.style.marginLeft = header.current!.style.paddingLeft = ''
      Object.assign(headerToggle.current!.style, { width: '', marginRight: '', opacity: '' })
    }
  })
  // 复核时拿不准的处数；在对话里处理掉后先用本地的数，库列表刷新后再以它为准
  const DocumentView = ready ?? LazyView
  useEffect(() => { requestAnimationFrame(() => setTimeout(() => void loadView().catch(() => {}))) }, [])
  useReadingKeys(useCallback(() => setSettingsOpen(true), []))
  // 后台翻译完的文档：当前正看着的那篇由它自己的页面提示，其余在这里提示
  const watched = useRef({ activeId, docs })
  watched.current = { activeId, docs }
  useEffect(() => window.yi.translate.onEvent((e) => {
    if (e.type !== 'end' || e.cancelled || e.id === watched.current.activeId) return
    const title = watched.current.docs.find((d) => d.id === e.id)?.title
    if (!title) return
    if (e.saveError) toast.error('译文没有保存到磁盘', { description: `${title}：${e.saveError}` })
    else if (e.failed && e.left) toast.warning(`翻译停下了，还有 ${e.failed + e.left} 段没译`, { description: `${title}：${e.reason}` })
    else if (e.failed) toast.warning(`翻译完成，${e.failed} 段失败`, { description: `${title}：${e.reason ?? '打开「翻译」页可重试失败的段落'}` })
    else toast.success('翻译完成', { description: title })
  }), [])
  // 翻译在用 Claude Code 或 Codex，额度用过 90%：每多用 1% 说一次，同一项只留最新的一条
  useEffect(() => window.yi.settings.onClaudeUsage(({ source, low }) => {
    for (const l of low) toast.warning(`${source === 'codex' ? 'Codex' : 'Claude Code'} 的${/^\d/.test(l.name) ? ' ' : ''}${l.name}额度${usedOf(l) < 100 ? `已用 ${usedOf(l)}%` : '用完了'}`, { id: `${source}-${l.name}`, description: `翻译正在用它${l.resets ? `，${whenOf(l.resets)} 恢复` : ''}。可以在设置里换成自定义。` })
  }), [])
  useEffect(() => window.yi.app.onOpenDoc(setActiveId), [])
  useEffect(() => setViewing(activeId), [activeId])
  const lastStage = useRef<Record<string, string>>({})
  useEffect(() => {
    void window.yi.settings.get().then((s) => {
      setConfigured(agentReady(s))
    })
  }, [settingsOpen])
  // 转录完成时若用户正停留在该文档，则刷新为可阅读状态；不抢走用户当前所在文档。
  useEffect(() => {
    for (const d of docs) {
      if (lastStage.current[d.id] === 'scribe' && d.stage === 'ready' && d.id === activeId) setActiveId(null), setTimeout(() => setActiveId(d.id), 0)
      lastStage.current[d.id] = d.stage
    }
  }, [docs, activeId])

  const startScribing = useCallback(async (paths: string[]) => {
    if (!paths.length) return
    // 导入的 PDF 交给转录 Agent
    const s = await window.yi.settings.get()
    if (!agentReady(s)) {
      toast.error('请先在设置中填写 Agent 模型')
      setSettingsOpen(true)
      return
    }
    const ids = await window.yi.scribe.create(paths)
    await refresh()
    setActiveId(ids[0])
    if (ids.length > 1) toast.success(`已加入 ${ids.length} 篇，逐篇开始`)
  }, [refresh])
  const fail = (e: unknown) => toast.error('操作失败', { description: String(e instanceof Error ? e.message : e).replace(/^Error invoking remote method '[^']+': Error: /, '') })
  const moveDocs = (list: DocRecord[], folder: string | null, level?: string[]) => {
    const ids = list.map((d) => d.id)
    return edit(
      (s) => ({ ...s, docs: s.docs.map((d) => (ids.includes(d.id) ? { ...d, folder: folder ?? undefined } : d)), order: reorder(s.order, ids, level) }),
      () => window.yi.library.moveDoc(ids, folder, level)
    ).catch(fail)
  }
  const moveFolder = (f: FolderRecord, parent: string | null, level?: string[]) =>
    edit(
      (s) => ({ ...s, folders: s.folders.map((x) => (x.id === f.id ? { ...x, parent: parent ?? undefined } : x)), order: reorder(s.order, [f.id], level) }),
      () => window.yi.library.moveFolder(f.id, parent, level)
    ).catch(fail)
  /** 重新识别：回到定目标那一步。现在的稿子等新的做完才换 */
  const againDocs = async (list: DocRecord[]) => {
    const marks = (await Promise.all(list.map((d) => window.yi.marks.list(d.id).catch(() => [])))).flat().filter((m) => m.side === 'source')
    if (!(await confirmCover({ title: '重新识别？', what: '做完后会换掉整篇稿子，批注可能对不上原来的位置。', action: '重新识别', covered: { marks, manual: 0 } }))) return
    // 正开着的先收起编辑器，让没落盘的修改写完
    if (list.some((d) => d.id === activeId)) { setActiveId(null); await new Promise((r) => setTimeout(r, 400)) }
    try { for (const d of list) await window.yi.scribe.again(d.id) } catch (e) { fail(e) }
    await refresh()
    setActiveId(list[0].id)
    if (list.length > 1) toast.success(`已加入 ${list.length} 篇，逐篇开始`)
  }
  const translateDocs = async (list: DocRecord[]) => {
    const s = await window.yi.settings.get()
    if (!agentReady(s)) {
      toast.error('请先在设置中填写 Agent 模型')
      setSettingsOpen(true)
      return
    }
    const found = await Promise.all(list.filter((d) => d.primary).map(async (d) => {
      try { const [state, marks] = await Promise.all([window.yi.translate.load(d.id, d.primary!), window.yi.marks.list(d.id)]); return coveredByTranslation(state.rows, marks) } catch { return { marks: [], manual: 0 } }
    }))
    const covered = { marks: found.flatMap((f) => f.marks), manual: found.reduce((n, f) => n + f.manual, 0) }
    if (!(await confirmCover({ title: '重新翻译过时的段落？', what: `过时的译文会被换掉。${covered.manual ? `其中 ${covered.manual} 段你手动改过。` : ''}`, action: '开始翻译', covered }))) return
    try {
      await window.yi.translate.startMany(list.filter((d) => d.primary).map((d) => ({ id: d.id, file: d.primary! })))
      toast.success(list.length > 1 ? `已加入翻译：${list.length} 篇，同时翻译 2 篇，其余排队` : '开始翻译，可在文档的「翻译」页查看进度')
    } catch (e) { fail(e) }
    void refresh()
  }
  const stopTranslate = async (list: DocRecord[]) => {
    try { await window.yi.translate.cancelMany(list.filter((d) => d.primary).map((d) => ({ id: d.id, file: d.primary! }))) } catch (e) { fail(e) }
    void refresh()
  }
  const createFolder = (parent?: string, forDocs?: DocRecord[]) =>
    setNameRequest({
      title: forDocs ? '新建文件夹并移入' : parent ? '新建子文件夹' : '新建文件夹', initial: '', submit: '创建',
      onSubmit: async (name) => {
        try {
          const id = await window.yi.library.createFolder(name, parent)
          if (forDocs?.length) await window.yi.library.moveDoc(forDocs.map((d) => d.id), id)
          setNameRequest(null); void refresh()
        } catch (e) { fail(e) }
      }
    })
  const renameFolder = (f: FolderRecord) =>
    setNameRequest({ title: '重命名文件夹', initial: f.name, submit: '确定', onSubmit: async (name) => { try { await window.yi.library.renameFolder(f.id, name); setNameRequest(null); void refresh() } catch (e) { fail(e) } } })
  const renameDoc = (d: DocRecord) =>
    setNameRequest({ title: '重命名', initial: d.title, submit: '确定', onSubmit: async (name) => { await window.yi.library.rename(d.id, name); setNameRequest(null); void refresh() } })

  const importPdf = async () => startScribing(await window.yi.library.pickPdfs())
  const importMarkdown = async () => {
    const id = await window.yi.library.importMarkdown()
    if (id) { await refresh(); setActiveId(id) }
  }

  // 铺满 ⇄ 并排、分屏 ⇄ 合并：盖着的时候才动下面的论文，看不到它重排
  useLayoutEffect(() => {
    if (!dockSlot || !viewing || !dock) return
    dockSlot.dataset.easing = ''
    if (!wide && !isSliding()) { const w = planned().dock; dockWidth.current = w; sized.dock(w) }
    // 面板刚换了限制时，这一下偶尔不作数：下一帧、滑完各看一眼，没让出地方就再来一次
    const check = () => { if (!wide && !isSliding() && !dragging() && Math.abs(widths().dock - dockWidth.current) >= 1) sized.dock(dockWidth.current) }
    const raf = requestAnimationFrame(check)
    const timer = window.setTimeout(() => { delete dockSlot.dataset.easing; if (wide) dockPanel.current?.collapse(); else check() }, 280)
    return () => { cancelAnimationFrame(raf); window.clearTimeout(timer); delete dockSlot.dataset.easing }
  }, [wide, dock, dockSlot, viewing, split])
  // 窗口变窄变宽、哪一栏开合之后：重新分一次。拖分隔条时不管，以手上的为准
  const fit = useRef(() => {})
  fit.current = () => {
    if (isSliding() || dragging()) return
    const [now, to] = [widths(), planned()]
    for (const c of ['side', 'dock'] as const) if (now[c] && to[c] && Math.abs(now[c] - to[c]) >= 1) sized[c](to[c])
    if (to.dock) dockWidth.current = to.dock
  }
  useEffect(() => {
    let raf = 0
    const later = () => { cancelAnimationFrame(raf); raf = requestAnimationFrame(() => fit.current()) }
    later()
    window.addEventListener('resize', later)
    window.addEventListener(SLID, later)
    return () => { cancelAnimationFrame(raf); window.removeEventListener('resize', later); window.removeEventListener(SLID, later) }
  }, [viewing])
  /** 开着的栏各自最少要多宽，分隔条拖到这里为止 */
  const docLeast = FLOOR.doc + (dock && !wide && viewing ? dockLeast(split) : 0)
  const dockKey = useRef(showDock)
  dockKey.current = showDock
  useLayoutEffect(() => bindDock(dock && viewing, (open) => dockKey.current(open)), [dock, viewing])
  // ⌘⇧N：打开笔记；眼前已经是笔记就收起右侧栏
  useEffect(() => {
    if (!viewing) return
    const key = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || !e.shiftKey || e.altKey || e.code !== 'KeyN' || document.querySelector('[role="dialog"][aria-modal="true"], [role="alertdialog"]')) return
      e.preventDefault()
      if (isShown('note')) dockKey.current(false)
      else showTab('note')
    }
    window.addEventListener('keydown', key, true)
    return () => window.removeEventListener('keydown', key, true)
  }, [viewing])

  // ⌘[ 开合侧边栏，⌘] 开合右侧面板。在捕获阶段接：笔记编辑器里这两个键本来是缩进
  const toggles = useRef({ left: () => {}, right: () => {} })
  toggles.current = { left: () => showSidebar(!sidebarOpen), right: () => { if (viewing) showDock(!dock) } }
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      const side = e.code === 'BracketLeft' ? 'left' : e.code === 'BracketRight' ? 'right' : null
      if (!side || !(e.metaKey || e.ctrlKey) || e.shiftKey || e.altKey || document.querySelector('[role="dialog"][aria-modal="true"], [role="alertdialog"]')) return
      e.preventDefault()
      e.stopPropagation()
      if (!e.repeat) toggles.current[side]()
    }
    window.addEventListener('keydown', key, true)
    return () => window.removeEventListener('keydown', key, true)
  }, [])

  const { getRootProps, isDragActive, rootRef: mainBox } = useDropzone({
    accept: { 'application/pdf': ['.pdf'] }, noClick: true, noKeyboard: true, multiple: true,
    onDrop: (files) => void startScribing(files.map((f) => window.yi.pathForFile(f))),
    onDropRejected: () => toast.error('只支持 PDF 文件')
  })

  return (
    <SidebarProvider className="h-svh" open={sidebarOpen} onOpenChange={showSidebar}>
      <ResizablePanelGroup orientation="horizontal" onLayoutChanged={(_layout, { isUserInteraction }) => {
        const width = Math.round(sidebarPanel.current?.getSize().inPixels ?? 0)
        if (isUserInteraction && width) localStorage.setItem(SIDEBAR_KEY, String(width))
      }}>
      <ResizablePanel id="sidebar-panel" panelRef={sidebarPanel} defaultSize={sidebarStart} minSize={FLOOR.side} maxSize={SIDEBAR_MAX} collapsible collapsedSize={0} groupResizeBehavior="preserve-pixel-size" onResize={(size) => { if (!isSliding()) setSidebarOpen(size.inPixels > 0) }} style={{ overflow: 'hidden' }}>
      {/* 收起后内容保持原宽：再展开时不必重排 */}
      <div ref={sidebarBox} data-sidebar-box="" inert={!sidebarOpen} className={cn('h-full', !sidebarOpen && 'invisible')} style={{ minWidth: FLOOR.side, width: sidebarOpen ? undefined : savedWidth() }}>
      <AppSidebar
        docs={docs} folders={folders} order={order} activeId={activeId} onSelect={setActiveId} onSearch={setSearch} onOpenFound={openFound} onImportPdf={importPdf} onImportMarkdown={importMarkdown}
        onOpenSettings={() => setSettingsOpen(true)} onRename={renameDoc} onDelete={setDeleting} onAgain={againDocs} onTranslate={translateDocs} onStopTranslate={stopTranslate}
        onMoveDocs={moveDocs} onMoveFolder={moveFolder} onCreateFolder={createFolder} onRenameFolder={renameFolder} onDeleteFolder={setDeletingFolder}
      />
      </div>
      </ResizablePanel>
      <ResizableHandle id="sidebar-resize" aria-label="调整侧边栏宽度" className={cn(!sidebarOpen && 'bg-transparent')} />
      <ResizablePanel id="main" minSize={Math.max(480, docLeast)}>
      <div {...getRootProps()} data-main="" className="bg-background relative flex h-full min-w-0 flex-col overflow-hidden">
        <header ref={header} className={cn('flex h-11 shrink-0 items-center gap-2 border-b px-3 select-none [-webkit-app-region:drag]', !sidebarOpen && 'pl-20')}>
          <div ref={headerToggle} data-header-toggle="" inert={sidebarOpen} className={cn('shrink-0', sidebarOpen && 'hidden')}><SidebarToggle /></div>
          <h1 className="truncate text-sm font-medium">{active?.title ?? 'Yi'}</h1>
          {viewing && (
            <Button size="icon" variant="ghost" className={cn('ml-auto size-8 [-webkit-app-region:no-drag]', dock && 'bg-accent')} aria-label="右侧面板" aria-pressed={dock} onClick={() => showDock(!dock)}>
              <PanelRight />
            </Button>
          )}
        </header>
        <div className="flex min-h-0 flex-1">
          {/* 不等旧页淡出：点击即换，新页淡入 */}
          <div ref={docBox} className="relative h-full min-w-0 flex-1 overflow-clip">
          <ResizablePanelGroup orientation="horizontal" onLayoutChanged={(_layout, { isUserInteraction }) => {
            if (!isUserInteraction || !dockPanel.current) return
            const width = Math.round(dockPanel.current.getSize().inPixels)
            if (width) { dockWidth.current = width; localStorage.setItem(split ? SPLIT_KEY : DOCK_KEY, String(width)) }
            else { setDock(false); setDockMounted(false) } // 一直拖到右边：收起
          }}>
          <ResizablePanel id="page" minSize={FLOOR.doc} className="min-h-0 min-w-0">
          <div ref={pageBox} inert={dock && viewing && wide} className="isolate h-full">
            <motion.div key={active?.id ?? 'empty'} className="h-full" initial={{ opacity: 0.3 }} animate={{ opacity: 1 }} transition={{ duration: 0.12 }}>
              {!active && activeId && !loaded ? null : !active ? (
                <div className="flex h-full flex-col items-center justify-center gap-4 text-center">
                  <FileUp className="text-muted-foreground size-10" />
                  <div>
                    <p className="text-lg font-medium">把 PDF 拖到这里</p>
                    <p className="text-muted-foreground text-sm">转成 Markdown，再逐段翻译、对照阅读、随手校对</p>
                  </div>
                  {!configured && (
                    <button onClick={() => setSettingsOpen(true)} className="text-muted-foreground hover:text-foreground flex items-center gap-1.5 text-sm underline-offset-4 hover:underline">
                      <KeyRound className="size-4" /> 先在设置里填好 Agent 模型，才能转录和翻译
                    </button>
                  )}
                  <div className="flex gap-2">
                    <Button onClick={importPdf}>导入 PDF</Button>
                    <Button variant="outline" onClick={importMarkdown}><FileDown /> 导入 Markdown</Button>
                  </div>
                </div>
              ) : active.stage === 'scribe' ? (
                <ScribePage key={active.id} doc={active} onKept={() => void refresh()} onLocationSettings={openLocationSettings} ocrReady={ocrReady} />
              ) : active.stage === 'failed' ? (
                <div className="mx-auto flex w-full max-w-2xl flex-col items-start gap-3 px-8 pt-24" data-failed="">
                  <h2 className="font-serif text-2xl font-semibold">转换失败</h2>
                  <p className="text-destructive text-sm break-words select-text">{active.error}</p>
                  {active.hasPdf && <Button onClick={() => void againDocs([active])}><RotateCcw /> 重新识别</Button>}
                </div>
              ) : active.files.length ? (
                <Suspense fallback={null}><DocumentView key={active.id} doc={active} dock={dockMounted && dockSlot ? { slot: dockSlot, full: wide, onFull: setWide } : null} onLocationSettings={openLocationSettings} ocrReady={ocrReady} search={search} target={target} onArrived={() => setTarget(null)} /></Suspense>
              ) : (
                <p className="text-muted-foreground p-8 text-sm">该文档没有 Markdown 文件。</p>
              )}
            </motion.div>
          </div>
          </ResizablePanel>
          {viewing && <ResizableHandle id="dock-resize" disabled={!dock || wide} aria-label="调整右侧栏宽度" className={cn('hover:bg-muted-foreground data-[separator=active]:bg-muted-foreground z-30', (!dock || wide) && 'invisible w-0')} />}
          {viewing && (
            <ResizablePanel id="dock-panel" panelRef={dockPanel} defaultSize={dock && !wide ? dockWidth.current : 0} minSize={dockLeast(split)} maxSize={DOCK_MAX} collapsible collapsedSize={0} groupResizeBehavior="preserve-pixel-size"
              onResize={(size) => { if (dockSlot && size.inPixels && !document.documentElement.hasAttribute('data-slide-dock')) dockSlot.style.setProperty('--dock', `${size.inPixels}px`) }} />
          )}
          </ResizablePanelGroup>
          {/* 右侧栏由当前文档页传送到这里 */}
          {viewing && <div data-dock-box="" ref={setDockSlot} inert={!dock} data-full={wide || undefined} className={cn('bg-background absolute inset-y-0 right-0 z-20', !dockMounted && 'invisible')} style={{ '--dock': `${dockWidth.current}px` } as React.CSSProperties} />}
          </div>
        </div>
        <AnimatePresence>
          {isDragActive && (
            <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} className="bg-background/80 absolute inset-0 z-50 flex items-center justify-center border-2 border-dashed backdrop-blur-sm">
              <p className="text-lg font-medium">松开以导入 PDF</p>
            </motion.div>
          )}
        </AnimatePresence>
      </div>
      </ResizablePanel>
      </ResizablePanelGroup>
      {/* 第一次打开设置时才加载 */}
      {settingsEverOpen && <Suspense fallback={null}><SettingsDialog open={settingsOpen} onOpenChange={setSettingsOpen} locationRequest={locationRequest} promptsRequest={promptsRequest} onOcrReady={() => setOcrReady((n) => n + 1)} /></Suspense>}
      <CoverConfirm />
      <NameDialog request={nameRequest} onClose={() => setNameRequest(null)} />
      <DeleteFolderDialog folder={deletingFolder} docs={docs.filter((d) => d.folder === deletingFolder?.id).length} subfolders={folders.filter((f) => f.parent === deletingFolder?.id).length} onClose={() => setDeletingFolder(null)} onConfirm={async (id) => { await window.yi.library.removeFolder(id); setDeletingFolder(null); void refresh() }} />
      <DeleteDialog docs={deleting} onClose={() => setDeleting([])} onConfirm={async (ids) => { setDeleting([]); try { for (const id of ids) { await window.yi.library.remove(id); if (id === activeId) setActiveId(null) } } catch (e) { fail(e) } void refresh() }} />
    </SidebarProvider>
  )
}
