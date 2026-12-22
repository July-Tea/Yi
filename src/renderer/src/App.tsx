import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { AnimatePresence, motion } from 'motion/react'
import { useDropzone } from 'react-dropzone'
import { FileDown, FileUp, KeyRound, MessageSquare } from 'lucide-react'
import { usePanelRef } from 'react-resizable-panels'
import { toast } from 'sonner'
import type { DocRecord, FolderRecord } from '@shared/types'
import type { LibraryQuery } from '@shared/library-search'
import { AppSidebar, SidebarToggle } from '@/components/app-sidebar'
import { ConvertStatus } from '@/components/convert-status'
import { DeleteDialog, DeleteFolderDialog, NameDialog, type NameRequest } from '@/components/doc-dialogs'
import { DocumentView, type SearchTarget } from '@/components/document-view'
import { useReadingKeys } from '@/hooks/use-reading-keys'
import { Button } from '@/components/ui/button'
import { isSliding, useSlide } from '@/lib/slide'
import { reorder } from '@shared/tree'
import { cn } from '@/lib/utils'
import { ResizableHandle, ResizablePanel, ResizablePanelGroup } from '@/components/ui/resizable'
import { SidebarProvider } from '@/components/ui/sidebar'
import { useLibrary } from '@/hooks/use-library'

const SettingsDialog = lazy(() => import('@/components/settings-dialog').then((m) => ({ default: m.SettingsDialog })))

const SIDEBAR_MIN = 240
const SIDEBAR_MAX = 420
const SIDEBAR_KEY = 'yi.sidebar.width'
const savedWidth = () => Math.min(SIDEBAR_MAX, Math.max(SIDEBAR_MIN, Number(localStorage.getItem(SIDEBAR_KEY)) || 280))
const CHAT_WIDTH_KEY = 'yi.chat.width'
const CHAT_MIN = 240
const CHAT_MAX = 720
const savedChatWidth = () => Math.min(CHAT_MAX, Math.max(CHAT_MIN, Number(localStorage.getItem(CHAT_WIDTH_KEY)) || 352))

const SIDEBAR_OPEN_KEY = 'yi.sidebar.open'

export default function App() {
  const { docs, folders, order, progress, refresh, edit } = useLibrary()
  const [activeId, setActiveId] = useState<string | null>(null)
  // 侧边栏的全局查找：正在查的词，和刚点开的那一处
  const [search, setSearch] = useState<LibraryQuery | null>(null)
  const [target, setTarget] = useState<SearchTarget | null>(null)
  const openFound = (t: SearchTarget) => { setTarget(t); setActiveId(t.id) }
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [locationRequest, setLocationRequest] = useState(0)
  const [ocrReady, setOcrReady] = useState(0)
  const openLocationSettings = () => { setLocationRequest((n) => n + 1); setSettingsOpen(true) }
  const [settingsEverOpen, setSettingsEverOpen] = useState(false)
  useEffect(() => { if (settingsOpen) setSettingsEverOpen(true) }, [settingsOpen])
  const [nameRequest, setNameRequest] = useState<NameRequest | null>(null)
  const [deletingFolder, setDeletingFolder] = useState<FolderRecord | null>(null)
  const [deleting, setDeleting] = useState<DocRecord[]>([])
  const [configured, setConfigured] = useState(true)
  // Agent 对话：按钮在顶部栏右上角，面板是顶部栏下面独立的一整列，不和阅读区里的大纲等挤在一起
  const [chat, setChat] = useState(() => localStorage.getItem('yi.chat') === 'true')
  useEffect(() => localStorage.setItem('yi.chat', String(chat)), [chat])
  const [chatSlot, setChatSlot] = useState<HTMLElement | null>(null)
  const chatPanel = usePanelRef()
  // 这一栏一直在，收起时宽 0；里面的对话滑出去以后才卸载
  const [chatMounted, setChatMounted] = useState(chat)
  const docBox = useRef<HTMLDivElement>(null)
  const chatWidth = useRef(0)
  const showChat = useSlide('agent', chat, {
    begin: (open, fresh) => {
      if (fresh) chatWidth.current = open ? savedChatWidth() : chatPanel.current?.getSize().inPixels ?? 0
      flushSync(() => { setChat(open); if (open) setChatMounted(true) })
      flushSync(() => chatPanel.current?.collapse())
    },
    frame: (p) => {
      const w = chatWidth.current
      if (docBox.current) docBox.current.style.marginRight = `${p * w}px`
      if (chatSlot) Object.assign(chatSlot.style, { width: `${w}px`, marginLeft: `${-p * w}px` })
    },
    end: (open) => {
      flushSync(() => { if (open) chatPanel.current?.resize(chatWidth.current); else setChatMounted(false) })
      if (docBox.current) docBox.current.style.marginRight = ''
      if (chatSlot) chatSlot.style.width = chatSlot.style.marginLeft = ''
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
    begin: (open, fresh) => {
      if (fresh) sidebarWidth.current = open ? savedWidth() : sidebarPanel.current?.getSize().inPixels ?? 0
      flushSync(() => setSidebarOpen(open))
      flushSync(() => sidebarPanel.current?.collapse())
      sidebarBox.current!.style.width = `${sidebarWidth.current}px`
    },
    frame: (p) => {
      const left = p * sidebarWidth.current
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
  const [asked, setAsked] = useState<number | undefined>()
  useReadingKeys(useCallback(() => setSettingsOpen(true), []))
  // 后台翻译完的文档：当前正看着的那篇由它自己的页面提示，其余在这里提示
  const watched = useRef({ activeId, docs })
  watched.current = { activeId, docs }
  useEffect(() => window.yi.translate.onEvent((e) => {
    if (e.type !== 'end' || e.cancelled || e.id === watched.current.activeId) return
    const title = watched.current.docs.find((d) => d.id === e.id)?.title
    if (!title) return
    if (e.saveError) toast.error('译文没有保存到磁盘', { description: `${title}：${e.saveError}` })
    else if (e.failed) toast.warning(`翻译完成，${e.failed} 段失败`, { description: `${title}：${e.reason ?? '打开「翻译」页可重试失败的段落'}` })
    else toast.success('翻译完成', { description: title })
  }), [])
  const lastStage = useRef<Record<string, string>>({})
  useEffect(() => {
    void window.yi.settings.get().then(async (s) => {
      const extractor = s.extractEngine === 'marker' ? (await window.yi.marker.status({ version: false })).installed : !!(s.datalabKey && s.pipelineId)
      setConfigured(extractor && !!s.agentKey)
    })
  }, [settingsOpen])
  // 转换完成时若用户正停留在该文档，则刷新为可阅读状态；不抢走用户当前所在文档。
  useEffect(() => {
    for (const d of docs) {
      if ((lastStage.current[d.id] === 'converting' || lastStage.current[d.id] === 'queued') && d.stage === 'ready' && d.id === activeId) setActiveId(null), setTimeout(() => setActiveId(d.id), 0)
      lastStage.current[d.id] = d.stage
    }
  }, [docs, activeId])
  const active = docs.find((d) => d.id === activeId) ?? null

  const startConversion = useCallback(async (paths: string[]) => {
    if (!paths.length) return
    const s = await window.yi.settings.get()
    if (s.extractEngine === 'marker' ? !(await window.yi.marker.status({ version: false })).installed : !s.datalabKey || !s.pipelineId) {
      toast.error(s.extractEngine === 'marker' ? '请先在设置里安装 Marker' : '请先在设置中填写 Datalab 密钥')
      setSettingsOpen(true)
      return
    }
    if (!s.agentKey) {
      toast.error('请先在设置中填写 Agent 模型的密钥')
      setSettingsOpen(true)
      return
    }
    const { ids, reused } = await window.yi.convert.startMany(paths)
    setActiveId(ids[0])
    if (reused.length) toast.info(reused.length === ids.length ? '这份 PDF 已经在文档库里了' : `${reused.length} 篇已在文档库里，已跳过`)
    else if (ids.length > 1) toast.success(`已加入 ${ids.length} 篇，按顺序处理`)
    void refresh()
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
  const reviewDocs = async (list: DocRecord[]) => {
    // 正开着这篇时先收起编辑器，让没落盘的修改写完再开始复核。
    const open = list.some((d) => d.id === activeId) ? activeId : null
    if (open) { setActiveId(null); await new Promise((r) => setTimeout(r, 400)) }
    try { for (const d of list) await window.yi.convert.review(d.id) } catch (e) { fail(e) }
    void refresh()
    if (open) setActiveId(open)
  }
  const translateDocs = async (list: DocRecord[]) => {
    const s = await window.yi.settings.get()
    if (!s.agentKey) {
      toast.error('请先在设置中填写 Agent 模型的密钥')
      setSettingsOpen(true)
      return
    }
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
  const dismissReview = async (list: DocRecord[]) => { try { for (const d of list) await window.yi.convert.dismissReview(d.id) } catch (e) { fail(e) } void refresh() }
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

  const importPdf = async () => startConversion(await window.yi.convert.pickPdfs())
  const importMarkdown = async () => {
    const id = await window.yi.library.importMarkdown()
    if (id) { await refresh(); setActiveId(id) }
  }

  const viewing = !!active && active.stage !== 'converting' && active.stage !== 'queued' && active.stage !== 'failed' && active.files.length > 0
  useEffect(() => setAsked(undefined), [active?.id, active?.reviewQuestions])
  const questions = asked ?? active?.reviewQuestions ?? 0

  const { getRootProps, isDragActive, rootRef: mainBox } = useDropzone({
    accept: { 'application/pdf': ['.pdf'] }, noClick: true, noKeyboard: true, multiple: true,
    onDrop: (files) => void startConversion(files.map((f) => window.yi.pathForFile(f))),
    onDropRejected: () => toast.error('只支持 PDF 文件')
  })

  return (
    <SidebarProvider className="h-svh" open={sidebarOpen} onOpenChange={showSidebar}>
      <ResizablePanelGroup orientation="horizontal" onLayoutChanged={(_layout, { isUserInteraction }) => {
        const width = Math.round(sidebarPanel.current?.getSize().inPixels ?? 0)
        if (isUserInteraction && width) localStorage.setItem(SIDEBAR_KEY, String(width))
      }}>
      <ResizablePanel id="sidebar-panel" panelRef={sidebarPanel} defaultSize={sidebarStart} minSize={SIDEBAR_MIN} maxSize={SIDEBAR_MAX} collapsible collapsedSize={0} groupResizeBehavior="preserve-pixel-size" onResize={(size) => { if (!isSliding()) setSidebarOpen(size.inPixels > 0) }} style={{ overflow: 'hidden' }}>
      {/* 收起后内容保持原宽：再展开时不必重排 */}
      <div ref={sidebarBox} data-sidebar-box="" inert={!sidebarOpen} className={cn('h-full', !sidebarOpen && 'invisible')} style={{ minWidth: SIDEBAR_MIN, width: sidebarOpen ? undefined : savedWidth() }}>
      <AppSidebar
        docs={docs} folders={folders} order={order} activeId={activeId} onSelect={setActiveId} onSearch={setSearch} onOpenFound={openFound} onImportPdf={importPdf} onImportMarkdown={importMarkdown}
        onOpenSettings={() => setSettingsOpen(true)} onRename={renameDoc} onDelete={setDeleting} onReview={reviewDocs} onTranslate={translateDocs} onStopTranslate={stopTranslate} onDismissReview={dismissReview}
        onMoveDocs={moveDocs} onMoveFolder={moveFolder} onCreateFolder={createFolder} onRenameFolder={renameFolder} onDeleteFolder={setDeletingFolder}
      />
      </div>
      </ResizablePanel>
      <ResizableHandle id="sidebar-resize" aria-label="调整侧边栏宽度" className={cn(!sidebarOpen && 'bg-transparent')} />
      <ResizablePanel id="main" minSize={480}>
      <div {...getRootProps()} data-main="" className="bg-background relative flex h-full min-w-0 flex-col overflow-hidden">
        <header ref={header} className={cn('flex h-11 shrink-0 items-center gap-2 border-b px-3 select-none [-webkit-app-region:drag]', !sidebarOpen && 'pl-20')}>
          <div ref={headerToggle} data-header-toggle="" inert={sidebarOpen} className={cn('shrink-0', sidebarOpen && 'hidden')}><SidebarToggle /></div>
          <h1 className="truncate text-sm font-medium">{active?.title ?? 'Yi'}</h1>
          {viewing && (
            <Button size="icon" variant="ghost" className={cn('relative ml-auto size-8 [-webkit-app-region:no-drag]', chat && 'bg-accent')} aria-label="Agent 对话" aria-pressed={chat} onClick={() => showChat(!chat)}>
              <MessageSquare />
              {questions > 0 && !chat && <span className="bg-primary absolute top-1 right-1 size-2 rounded-full" />}
            </Button>
          )}
        </header>
        <div className="flex min-h-0 flex-1">
        <ResizablePanelGroup orientation="horizontal" onLayoutChanged={(_layout, { isUserInteraction }) => {
          if (!isUserInteraction || !chatPanel.current) return
          const width = Math.round(chatPanel.current.getSize().inPixels)
          if (width) localStorage.setItem(CHAT_WIDTH_KEY, String(width))
          else { setChat(false); setChatMounted(false) } // 一直拖到右边：收起
        }}>
        <ResizablePanel id="document" minSize={230} className="min-h-0 min-w-0">
          {/* 不等旧页淡出：点击即换，新页淡入 */}
          <div ref={docBox} className="h-full">
            <motion.div key={active?.id ?? 'empty'} className="h-full" initial={{ opacity: 0.3 }} animate={{ opacity: 1 }} transition={{ duration: 0.12 }}>
              {!active ? (
                <div className="flex h-full flex-col items-center justify-center gap-4 text-center">
                  <FileUp className="text-muted-foreground size-10" />
                  <div>
                    <p className="text-lg font-medium">把 PDF 拖到这里</p>
                    <p className="text-muted-foreground text-sm">转成 Markdown，再逐段翻译、对照阅读、随手校对</p>
                  </div>
                  {!configured && (
                    <button onClick={() => setSettingsOpen(true)} className="text-muted-foreground hover:text-foreground flex items-center gap-1.5 text-sm underline-offset-4 hover:underline">
                      <KeyRound className="size-4" /> 先在设置里完成 PDF 提取与模型的配置，才能转换和翻译
                    </button>
                  )}
                  <div className="flex gap-2">
                    <Button onClick={importPdf}>导入 PDF</Button>
                    <Button variant="outline" onClick={importMarkdown}><FileDown /> 导入 Markdown</Button>
                  </div>
                </div>
              ) : active.stage === 'converting' || active.stage === 'queued' || active.stage === 'failed' ? (
                <ConvertStatus doc={active} event={progress[active.id]} />
              ) : active.files.length ? (
                <DocumentView key={active.id} doc={active} chat={chatMounted} onOpenChat={() => showChat(true)} chatSlot={chatSlot} onQuestions={setAsked} onLocationSettings={openLocationSettings} ocrReady={ocrReady} search={search} target={target} onArrived={() => setTarget(null)} />
              ) : (
                <p className="text-muted-foreground p-8 text-sm">该文档没有 Markdown 文件。</p>
              )}
            </motion.div>
          </div>
        </ResizablePanel>
        {/* 对话面板由当前文档页传送到这里 */}
        {viewing && <ResizableHandle id="agent-resize" disabled={!chat} aria-label="调整 Agent 侧栏宽度" className={cn('hover:bg-muted-foreground data-[separator=active]:bg-muted-foreground', !chat && 'invisible w-0')} />}
        {viewing && (
          <ResizablePanel id="agent-panel" panelRef={chatPanel} defaultSize={chat ? savedChatWidth() : 0} minSize={CHAT_MIN} maxSize={CHAT_MAX} collapsible collapsedSize={0} groupResizeBehavior="preserve-pixel-size" style={{ overflow: 'hidden' }}>
            <div data-agent-box="" inert={!chat} ref={setChatSlot} className="bg-background h-full min-w-0" />
          </ResizablePanel>
        )}
        </ResizablePanelGroup>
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
      {settingsEverOpen && <Suspense fallback={null}><SettingsDialog open={settingsOpen} onOpenChange={setSettingsOpen} locationRequest={locationRequest} onOcrReady={() => setOcrReady((n) => n + 1)} /></Suspense>}
      <NameDialog request={nameRequest} onClose={() => setNameRequest(null)} />
      <DeleteFolderDialog folder={deletingFolder} docs={docs.filter((d) => d.folder === deletingFolder?.id).length} subfolders={folders.filter((f) => f.parent === deletingFolder?.id).length} onClose={() => setDeletingFolder(null)} onConfirm={async (id) => { await window.yi.library.removeFolder(id); setDeletingFolder(null); void refresh() }} />
      <DeleteDialog docs={deleting} onClose={() => setDeleting([])} onConfirm={async (ids) => { setDeleting([]); try { for (const id of ids) { await window.yi.library.remove(id); if (id === activeId) setActiveId(null) } } catch (e) { fail(e) } void refresh() }} />
    </SidebarProvider>
  )
}
