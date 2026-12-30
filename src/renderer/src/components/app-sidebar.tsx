import { createContext, useContext, useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type MouseEvent } from 'react'
import type { DocStatus, Finished } from '@shared/status'
import { useDocStatus, useUrgent } from '@/lib/doc-status'
import { createPortal } from 'react-dom'
import { AnimatePresence, motion } from 'motion/react'
import { DndContext, DragOverlay, PointerSensor, useDraggable, useSensor, useSensors, type Modifier } from '@dnd-kit/core'
import {
  AlertCircle, ArrowDownUp, CaseSensitive, ChevronRight, Clock, Copy, Download, FileDown, FileText, Folder, FolderInput, FolderOpen, FolderPlus, Hand, Languages, Loader2, PanelLeft, Pause, Pencil, Plus, ScanText, Search, Settings, Trash2, WholeWord, X
} from 'lucide-react'
import type { DocRecord, ExportKind, FolderRecord } from '@shared/types'
import { copyMarkdown, exportFiles, KIND_NAME } from '@/lib/export'
import { folderPath, sortDocs, sortFolders, subtreeIds, type SortMode } from '@shared/tree'
import { matcher, type FoundDoc, type FoundPlace, type LibraryQuery } from '@shared/library-search'
import type { SearchTarget } from '@/components/document-view'
import { useLibrarySearch, type LibrarySearch } from '@/hooks/use-library-search'
import { pickedText } from '@/lib/keys'
import { useLibraryDrag } from '@/hooks/use-library-drag'
import {
  Sidebar, SidebarContent, SidebarFooter, SidebarGroup, SidebarGroupAction, SidebarGroupContent, SidebarGroupLabel, SidebarHeader,
  SidebarInput, SidebarMenu, SidebarMenuBadge, SidebarMenuButton, SidebarMenuItem, useSidebar
} from '@/components/ui/sidebar'
import { Button } from '@/components/ui/button'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import {
  ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuSeparator, ContextMenuSub, ContextMenuSubContent, ContextMenuSubTrigger, ContextMenuTrigger
} from '@/components/ui/context-menu'
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuSeparator, DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { offerGroup } from '@/lib/scroll-marks'
import { cn } from '@/lib/utils'

interface Props {
  docs: DocRecord[]
  folders: FolderRecord[]
  /** 手动排过的顺序 */
  order: string[]
  activeId: string | null
  onSelect(id: string): void
  /** 查找的词变了；没在查找为 null */
  onSearch(query: LibraryQuery | null): void
  /** 打开查找结果里的一处 */
  onOpenFound(target: SearchTarget): void
  onImportPdf(): void
  onImportMarkdown(): void
  onOpenSettings(): void
  onRename(doc: DocRecord): void
  onDelete(docs: DocRecord[]): void
  onAgain(docs: DocRecord[]): void
  onTranslate(docs: DocRecord[]): void
  onStopTranslate(docs: DocRecord[]): void
  onMoveDocs(docs: DocRecord[], folder: string | null, level?: string[]): void
  onCreateFolder(parent?: string, forDocs?: DocRecord[]): void
  onRenameFolder(folder: FolderRecord): void
  onDeleteFolder(folder: FolderRecord): void
  onMoveFolder(folder: FolderRecord, parent: string | null, level?: string[]): void
}

interface Ctx extends Props {
  /** 列表里有什么、怎么排：变了才量位置做移动动画。每次都量会让整个窗口多排一遍版 */
  shape: string
  /** 正显示着的查找结果；没在查找为 null */
  search: LibrarySearch | null
  /** 当前停在哪一条结果上 */
  current: string | null
  openPlace(doc: DocRecord, place: FoundPlace): void
  collapsed: string[]
  setOpen(id: string, open: boolean): void
  matches(d: DocRecord): boolean
  /** 多选中的文档 id；空表示没在多选 */
  selected: string[]
  /** 正拖着的文档或文件夹 id */
  held: string[]
  clickDoc(doc: DocRecord, e: MouseEvent): void
  clearSelection(): void
}
const SidebarCtx = createContext<Ctx>(null as never)
const COLLAPSED_KEY = 'yi.folders.collapsed'
const SORT_KEY = 'yi.library.sort'
const SORTS: Record<SortMode, string> = { manual: '手动排序', updated: '最近更新', title: '标题', year: '发表年份' }

/** 嵌套的右键区域：里层处理后不再冒泡，避免外层「空白处」菜单一起弹出。 */
const stop = (e: { stopPropagation(): void }) => e.stopPropagation()
const Item = ContextMenuItem
const Separator = ContextMenuSeparator
const Sub = ContextMenuSub
const SubTrigger = ContextMenuSubTrigger
const SubContent = ContextMenuSubContent

/** 「移到…」子菜单：以完整路径平铺列出可选目标。excluded 为不可选（自身及其子孙）。 */
function MoveMenu({ current, excluded, onPick, onCreate }: { current?: string; excluded?: Set<string>; onPick(folder: string | null): void; onCreate(): void }) {
  const { folders } = useContext(SidebarCtx)
  const items = folders.map((f) => ({ f, path: folderPath(folders, f.id) })).sort((a, b) => a.path.localeCompare(b.path, 'zh'))
  return (
    <Sub>
      <SubTrigger><FolderInput className="text-muted-foreground size-4" /> 移到…</SubTrigger>
      <SubContent className="max-h-80 overflow-auto">
        <Item disabled={!current} onClick={() => onPick(null)}>文档库根目录</Item>
        {items.length > 0 && <Separator />}
        {items.map(({ f, path }) => (
          <Item key={f.id} disabled={f.id === current || excluded?.has(f.id)} onClick={() => onPick(f.id)}>
            <Folder /> <span className="truncate">{path}</span>
          </Item>
        ))}
        <Separator />
        <Item onClick={onCreate}><FolderPlus /> 新建文件夹…</Item>
      </SubContent>
    </Sub>
  )
}

/** 还没有译文、也没在翻译的可读文档才能发起翻译 */
const canTranslate = (d: DocRecord) => (d.stage === 'ready' || d.stage === 'imported') && !!d.primary && !d.translated && !d.translating


const canExport = (d: DocRecord) => (d.stage === 'ready' || d.stage === 'imported') && !!d.primary

/** 「导出」子菜单。多选时译文只导出已有译文的那些，篇数写在后面。 */
function ExportMenu({ docs, onDone }: { docs: DocRecord[]; onDone?(): void }) {
  const list = docs.filter(canExport)
  const translated = list.filter((d) => d.translated)
  if (!list.length) return null
  const options = ([['source', list], ['translated', translated]] as [ExportKind, DocRecord[]][]).filter(([, of]) => of.length)
  return (
    <Sub>
      <SubTrigger><Download className="text-muted-foreground size-4" /> 导出</SubTrigger>
      <SubContent>
        {docs.length === 1 && (
          <>
            {options.map(([kind, of]) => <Item key={kind} onClick={() => void copyMarkdown(of[0], kind)}><Copy /> 复制{KIND_NAME[kind]}</Item>)}
            <Separator />
          </>
        )}
        {options.map(([kind, of]) => <Item key={kind} onClick={() => { void exportFiles(of, kind); onDone?.() }}><FileDown /> 导出{KIND_NAME[kind]}{docs.length > 1 && ` ${of.length} 篇`}…</Item>)}
      </SubContent>
    </Sub>
  )
}

const canAgain = (d: DocRecord) => d.hasPdf && (d.stage === 'ready' || d.stage === 'failed')

function DocMenuItems({ doc }: { doc: DocRecord }) {
  const c = useContext(SidebarCtx)
  return (
    <>
      <Item onClick={() => c.onSelect(doc.id)}><FileText /> 打开</Item>
      <Item onClick={() => c.onRename(doc)}><Pencil /> 重命名</Item>
      <MoveMenu current={doc.folder} onPick={(f) => c.onMoveDocs([doc], f)} onCreate={() => c.onCreateFolder(undefined, [doc])} />
      {canTranslate(doc) && <Item onClick={() => c.onTranslate([doc])}><Languages /> 翻译</Item>}
      {doc.translating && <Item onClick={() => c.onStopTranslate([doc])}><X /> 停止翻译</Item>}
      {canAgain(doc) && <Item onClick={() => c.onAgain([doc])}><ScanText /> 重新识别</Item>}
      <ExportMenu docs={[doc]} />
      <Item onClick={() => void window.yi.library.reveal(doc.id)}><FolderOpen /> 在访达中显示</Item>
      <Separator />
      <Item variant="destructive" onClick={() => c.onDelete([doc])}><Trash2 /> 移到废纸篓</Item>
    </>
  )
}

/** 多选后的右键菜单：只放对一批文档有意义的操作。 */
function BatchMenuItems({ docs }: { docs: DocRecord[] }) {
  const c = useContext(SidebarCtx)
  const translatable = docs.filter(canTranslate)
  const translating = docs.filter((d) => d.translating)
  const again = docs.filter(canAgain)
  // 所在位置不一致时，任何目标（含根目录）都可选
  const current = docs.every((d) => d.folder === docs[0].folder) ? docs[0].folder : '*'
  return (
    <>
      <MoveMenu current={current} onPick={(f) => { c.onMoveDocs(docs.filter((d) => (d.folder ?? null) !== f), f); c.clearSelection() }} onCreate={() => { c.onCreateFolder(undefined, docs); c.clearSelection() }} />
      {translatable.length > 0 && <Item onClick={() => { c.onTranslate(translatable); c.clearSelection() }}><Languages /> 翻译 {translatable.length} 篇</Item>}
      {translating.length > 0 && <Item onClick={() => { c.onStopTranslate(translating); c.clearSelection() }}><X /> 停止翻译 {translating.length} 篇</Item>}
      {again.length > 0 && <Item onClick={() => { c.onAgain(again); c.clearSelection() }}><ScanText /> 重新识别 {again.length} 篇</Item>}
      <ExportMenu docs={docs} onDone={c.clearSelection} />
      <Separator />
      <Item variant="destructive" onClick={() => c.onDelete(docs)}><Trash2 /> 将 {docs.length} 篇移到废纸篓</Item>
    </>
  )
}

function FolderMenuItems({ folder, ids }: { folder: FolderRecord; ids: Set<string> }) {
  const c = useContext(SidebarCtx)
  return (
    <>
      <Item onClick={() => c.onCreateFolder(folder.id)}><FolderPlus /> 新建子文件夹…</Item>
      <Item onClick={() => c.onRenameFolder(folder)}><Pencil /> 重命名</Item>
      <MoveMenu current={folder.parent} excluded={ids} onPick={(f) => c.onMoveFolder(folder, f)} onCreate={() => c.onCreateFolder()} />
      <Separator />
      <Item variant="destructive" onClick={() => c.onDeleteFolder(folder)}><Trash2 /> 删除文件夹</Item>
    </>
  )
}

/** 副标题：第一作者姓 + 等 + 年份，如「Zheng 等 · 2019」 */
function cardLine(doc: DocRecord): string | null {
  const first = doc.paper?.authors[0]
  if (!first && !doc.paper?.year) return null
  const surname = first ? (first.includes(',') ? first.split(',')[0] : first.trim().split(/\s+/).at(-1)) : ''
  return [surname && (doc.paper!.authors.length > 1 ? `${surname} 等` : surname), doc.paper?.year].filter(Boolean).join(' · ')
}

/** 标题里命中的部分标出来 */
function Title({ text }: { text: string }) {
  const { search } = useContext(SidebarCtx)
  const hits = useMemo(() => (search ? matcher(search)(text) : []), [search, text])
  if (!hits.length) return text
  return <>{hits.map((h, i) => <span key={h.start}>{text.slice(hits[i - 1]?.end ?? 0, h.start)}<mark className="yi-hit">{text.slice(h.start, h.end)}</mark></span>)}{text.slice(hits.at(-1)!.end)}</>
}

const SHOWN = 3
const SIDES = { source: '原文', translated: '译文', note: '笔记', comment: '评论' }
const placeKey = (id: string, p: FoundPlace) => `${id}/${p.side}/${p.row}`

/** 一篇里命中的段落，接在标题下面。 */
function FoundList({ doc, found }: { doc: DocRecord; found: FoundDoc }) {
  const c = useContext(SidebarCtx)
  const [all, setAll] = useState(false)
  useEffect(() => setAll(false), [c.search?.query])
  // 同一段原文、译文都命中：只列预览现在显示的那种语言
  const shown = localStorage.getItem('yi.previewTranslated') === 'true' ? 'translated' : 'source'
  const rows = new Set(found.places.filter((p) => p.side === shown).map((p) => p.row))
  const list = found.places.filter((p) => p.side === shown || !(p.side === 'source' || p.side === 'translated') || !rows.has(p.row))
  const places = all ? list : list.slice(0, SHOWN)
  const rest = list.length - places.length
  return (
    // 按下时不抢搜索框的焦点，好接着用方向键；也不开始拖文档
    <div data-found="" className="border-sidebar-border mt-0.5 mb-1.5 ml-4 border-l pl-1.5" onPointerDown={stop} onMouseDown={(e) => { if (e.button === 0) e.preventDefault() }}>
      {places.map((p) => {
        const key = placeKey(doc.id, p)
        return (
          <button key={key} data-result={key} aria-current={c.current === key || undefined} onClick={() => c.openPlace(doc, p)}
            className="yi-excerpt text-muted-foreground hover:bg-sidebar-accent/60 aria-current:bg-sidebar-accent aria-current:text-foreground block w-full rounded-md px-2 py-1 text-left">
            <span className="line-clamp-2">
              {p.side !== shown && <span className="text-signal mr-1.5 font-sans text-xs">{SIDES[p.side]}</span>}
              {p.parts.map((t, i) => (i % 2 ? <mark key={i}>{t}</mark> : t))}
            </span>
          </button>
        )
      })}
      {rest > 0 && <button className="text-muted-foreground hover:text-foreground px-2 py-1 text-xs" onClick={() => setAll(true)}>再显示 {rest} 段</button>}
      {all && found.total > found.places.length && <p className="text-muted-foreground px-2 py-1 text-xs">只列出前 {found.places.length} 段，共 {found.total} 段</p>}
    </div>
  )
}

function DocNode({ doc }: { doc: DocRecord }) {
  const c = useContext(SidebarCtx)
  const { listeners, setNodeRef } = useDraggable({ id: 'doc:' + doc.id })
  const picked = c.selected.includes(doc.id)
  const batch = picked && c.selected.length > 1
  const found = c.search?.found.get(doc.id)
  const row = 'doc:' + doc.id
  const { status, fresh } = useDocStatus(doc)
  return (
    <motion.li data-doc={doc.id} ref={setNodeRef} {...(listeners as object)} layout={c.search ? false : 'position'} layoutDependency={c.shape} initial={c.search ? false : { opacity: 0, y: -6 }} animate={{ opacity: c.held.includes(doc.id) ? 0.4 : 1, y: 0 }} exit={c.search ? undefined : { opacity: 0, height: 0 }} transition={{ duration: 0.16 }} className="group/menu-item relative list-none select-none">
      <ContextMenu>
      <ContextMenuTrigger asChild onContextMenu={(e) => { stop(e); if (!picked) c.clearSelection() }}>
      <SidebarMenuItem>
        <SidebarMenuButton isActive={c.selected.length ? picked : doc.id === c.activeId} aria-selected={picked} onClick={(e) => c.clickDoc(doc, e)} data-result={c.search && !found ? row : undefined} className={cn('h-auto py-2', c.current === row && 'bg-sidebar-accent')}>
          <StatusIcon doc={doc} status={status} fresh={fresh} />
          <div className="min-w-0 flex-1">
            <div className="truncate"><Title text={doc.title} /></div>
            <div className="text-muted-foreground text-xs">
              {doc.stage === 'failed' && !status ? <span className="text-destructive line-clamp-2 break-words">{doc.error ?? '转换失败'}</span>
                : status ? <span title={status.more && [status.text, ...status.more].join('、')}><span className={TONE[status.kind]}>{status.text}</span>{status.more && <span className="ml-1.5">+{status.more.length}</span>}{fresh && <span className={cn('ml-2', freshTone(fresh))}>{fresh.text}</span>}</span>
                : fresh ? <span className={freshTone(fresh)}>{fresh.text}</span>
                : cardLine(doc) ?? new Date(doc.updated).toLocaleDateString('zh-CN')}{doc.duplicateOf && doc.stage === 'ready' && <span className="text-signal ml-1.5">疑似重复</span>}
            </div>
          </div>
          {found && <span className="text-muted-foreground self-start text-xs leading-5 tabular-nums" aria-label={`${found.count} 处`}>{found.count}</span>}
        </SidebarMenuButton>
        {found && <FoundList doc={doc} found={found} />}
      </SidebarMenuItem>
      </ContextMenuTrigger>
      <ContextMenuContent>{batch ? <BatchMenuItems docs={c.docs.filter((d) => c.selected.includes(d.id))} /> : <DocMenuItems doc={doc} />}</ContextMenuContent>
      </ContextMenu>
    </motion.li>
  )
}

const TONE = { need: 'text-amber-700 dark:text-amber-400', bad: 'text-destructive', run: '', wait: '', idle: '' }
const freshTone = (fresh: Finished) => (fresh.bad ? 'text-destructive' : 'text-signal')

function StatusIcon({ doc, status, fresh }: { doc: DocRecord; status?: DocStatus; fresh?: Finished }) {
  if (status?.kind === 'need') return <Hand className={TONE.need} />
  if (status?.kind === 'bad' || (!status && doc.stage === 'failed')) return <AlertCircle className="text-destructive" />
  if (status?.kind === 'run') return <Loader2 className="animate-spin" />
  if (status?.kind === 'wait') return <Clock className="text-muted-foreground" />
  if (status?.kind === 'idle' && status.text !== '未开始') return <Pause className="text-muted-foreground" />
  return fresh ? <span className="flex size-4 shrink-0 items-center justify-center"><span data-fresh={fresh.bad ? 'bad' : 'new'} className={cn('size-2 rounded-full', fresh.bad ? 'bg-destructive' : 'bg-signal')} /></span> : <FileText />
}

/** 收起来的文件夹：里面有要紧的事，点一个点 */
function FolderDot({ docs }: { docs: DocRecord[] }) {
  const urgent = useUrgent(docs)
  if (!urgent) return null
  const color = { need: 'bg-amber-600 dark:bg-amber-400', bad: 'bg-destructive', new: 'bg-signal', run: 'bg-muted-foreground/60' }[urgent]
  return <span data-urgent={urgent} className={cn('mr-6 ml-auto size-2 shrink-0 rounded-full', color)} />
}

/** 拖拽时「放进这里」的高亮，由 useLibraryDrag 打标记 */
const OVER = 'data-[over]:bg-signal/10 data-[over]:ring-signal/60 data-[over]:ring-1'

function FolderNode({ folder }: { folder: FolderRecord }) {
  const c = useContext(SidebarCtx)
  const children = c.folders.filter((f) => f.parent === folder.id)
  const own = c.docs.filter((d) => d.folder === folder.id)
  const ids = useMemo(() => subtreeIds(c.folders, folder.id), [c.folders, folder.id])
  const total = c.docs.filter((d) => d.folder && ids.has(d.folder)).length
  const hits = c.search ? c.docs.filter((d) => d.folder && ids.has(d.folder) && c.matches(d)).length : 0
  const { listeners, setNodeRef: dragRef, isDragging } = useDraggable({ id: 'folder:' + folder.id })
  if (c.search && !hits) return null
  const open = c.search ? true : !c.collapsed.includes(folder.id)
  return (
    <Collapsible open={open} onOpenChange={(o) => c.setOpen(folder.id, o)} asChild>
      <SidebarMenuItem className={isDragging ? 'opacity-40' : ''}>
        <ContextMenu>
          <ContextMenuTrigger asChild onContextMenu={stop}>
            <div data-folder={folder.id} ref={dragRef} {...(listeners as object)} className={cn('rounded-md', OVER)}>
              <CollapsibleTrigger asChild>
                <SidebarMenuButton>
                  <ChevronRight className={'transition-transform ' + (open ? 'rotate-90' : '')} />
                  {open ? <FolderOpen /> : <Folder />}
                  <span className="truncate">{folder.name}</span>
                  {!open && <FolderDot docs={c.docs.filter((d) => d.folder && ids.has(d.folder))} />}
                </SidebarMenuButton>
              </CollapsibleTrigger>
            </div>
          </ContextMenuTrigger>
          <ContextMenuContent><FolderMenuItems folder={folder} ids={ids} /></ContextMenuContent>
        </ContextMenu>
        <SidebarMenuBadge className="top-1.5">{c.search ? hits : total}</SidebarMenuBadge>
        <CollapsibleContent>
          <ul className="border-sidebar-border empty:hidden mt-0.5 ml-3.5 flex min-w-0 flex-col gap-1 border-l pl-1.5">
            {children.map((f) => <FolderNode key={f.id} folder={f} />)}
            <AnimatePresence initial={false}>{own.filter(c.matches).map((d) => <DocNode key={d.id} doc={d} />)}</AnimatePresence>
          </ul>
        </CollapsibleContent>
      </SidebarMenuItem>
    </Collapsible>
  )
}

/** 拖着的小标签跟在指针右下，不挡住落点 */
const besidePointer: Modifier = ({ activatorEvent, activeNodeRect, transform }) => {
  const e = activatorEvent as PointerEvent | null
  return e && activeNodeRect ? { ...transform, x: transform.x + e.clientX - activeNodeRect.left + 12, y: transform.y + e.clientY - activeNodeRect.top + 8 } : transform
}

/** 展开时在侧边栏右上角，收起后在正文标题左边。 */
export function SidebarToggle({ className }: { className?: string }) {
  const { open, toggleSidebar } = useSidebar()
  return (
    <Button
      size="icon" variant="ghost" aria-label={open ? '收起侧边栏' : '展开侧边栏'} aria-expanded={open}
      className={cn('text-muted-foreground hover:text-foreground size-8 shrink-0 [-webkit-app-region:no-drag]', className)}
      onClick={toggleSidebar}
    >
      <PanelLeft />
    </Button>
  )
}

export function AppSidebar(input: Props) {
  const { open: shown } = useSidebar()
  const [sort, setSort] = useState<SortMode>(() => { const s = localStorage.getItem(SORT_KEY); return s && s in SORTS ? (s as SortMode) : 'manual' })
  useEffect(() => localStorage.setItem(SORT_KEY, sort), [sort])
  const docs = useMemo(() => sortDocs(input.docs, sort, input.order), [input.docs, sort, input.order])
  const folders = useMemo(() => sortFolders(input.folders, sort, input.order), [input.folders, sort, input.order])
  const props: Props = { ...input, docs, folders }
  const finder = useLibrarySearch(input.docs)
  const { query, result: search } = finder
  const box = useRef<HTMLInputElement>(null)
  const [current, setCurrent] = useState<string | null>(null)
  const { setOpen: showSidebar } = useSidebar()
  const word = search?.query
  useEffect(() => { input.onSearch(search && { query: search.query, caseSensitive: search.caseSensitive, wholeWord: search.wholeWord }) }, [word, search?.caseSensitive, search?.wholeWord])
  useEffect(() => {
    setCurrent(null)
    // 收起结果后，让正开着的那篇留在眼前
    if (!word) list.current?.querySelector('[data-active="true"]')?.scrollIntoView({ block: 'nearest' })
    else list.current?.closest('[data-slot="sidebar-content"]')?.scrollTo({ top: 0 })
  }, [word])
  // ⌘⇧F：展开侧边栏，光标进搜索框，选中的文字直接拿来查
  const summon = useRef(() => {})
  summon.current = () => {
    const seed = pickedText().trim()
    showSidebar(true)
    if (seed) finder.setQuery(seed)
    finder.refresh()
    box.current?.focus({ preventScroll: true })
    requestAnimationFrame(() => box.current?.select())
  }
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || !e.shiftKey || e.altKey || e.code !== 'KeyF' || document.querySelector('[role="dialog"], [role="alertdialog"], [role="menu"]')) return
      e.preventDefault()
      e.stopPropagation()
      summon.current()
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [])
  /** 光标一直留在搜索框：↑↓ 挑一条，回车打开，Esc 清空。 */
  const onSearchKey = (e: ReactKeyboardEvent) => {
    if (e.nativeEvent.isComposing) return
    if (e.key === 'Escape') {
      e.preventDefault()
      if (query) finder.setQuery('')
      else box.current?.blur()
      return
    }
    const step = e.key === 'ArrowDown' ? 1 : e.key === 'ArrowUp' ? -1 : 0
    if (!step && e.key !== 'Enter') return
    e.preventDefault()
    const results = [...(list.current?.querySelectorAll<HTMLElement>('[data-result]') ?? [])]
    if (!results.length) return
    const at = results.findIndex((el) => el.dataset.result === current)
    const next = results[step ? Math.max(0, Math.min(results.length - 1, at + step)) : Math.max(0, at)]
    setCurrent(next.dataset.result!)
    next.scrollIntoView({ block: 'nearest' })
    if (!step) next.click()
  }
  const [collapsed, setCollapsed] = useState<string[]>(() => JSON.parse(localStorage.getItem(COLLAPSED_KEY) ?? '[]'))
  useEffect(() => localStorage.setItem(COLLAPSED_KEY, JSON.stringify(collapsed)), [collapsed])
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 6 } }))

  const [selection, setSelection] = useState<string[]>([])
  const anchor = useRef<string | null>(null)
  const list = useRef<HTMLDivElement>(null)
  const line = useRef<HTMLDivElement>(null)
  // 拖滚动条时报出眼前是哪一组：手动排序按文件夹，其余按排序的那一项
  const grouped = useRef<(row: Element) => string>(() => '')
  grouped.current = (row) => {
    const doc = docs.find((d) => d.id === (row as HTMLElement).dataset.doc)
    const folder = folders.find((f) => f.id === ((row as HTMLElement).dataset.folder ?? doc?.folder))
    if (sort === 'manual' || !doc) return folder?.name ?? (folders.length ? '未分类' : '')
    if (sort === 'title') return doc.title.trim().slice(0, 1).toUpperCase()
    if (sort === 'year') return String(doc.paper?.year ?? '年份不详')
    const at = new Date(doc.updated)
    return at.getFullYear() === new Date().getFullYear() ? `${at.getMonth() + 1}月` : `${at.getFullYear()}年${at.getMonth() + 1}月`
  }
  useEffect(() => {
    const box = list.current?.closest('[data-sidebar="content"]')
    if (!box) return
    return offerGroup(box, () => {
      const top = box.getBoundingClientRect().top + 4
      const row = [...box.querySelectorAll('[data-doc], [data-folder]')].find((el) => el.getBoundingClientRect().bottom > top)
      return row ? grouped.current(row) : ''
    })
  }, [])
  // 已删掉的文档不再算选中
  const selected = selection.filter((id) => props.docs.some((d) => d.id === id))
  const clearSelection = () => setSelection([])
  useEffect(() => {
    if (!selection.length) return
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape' && !e.defaultPrevented && !document.querySelector('[data-drop-line]:not([hidden]), [data-over]')) setSelection([]) }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [selection.length])
  /** ⇧ 选一段（按界面上的显示顺序），⌘ 单个增减，普通点击打开。 */
  const clickDoc = (doc: DocRecord, e: MouseEvent) => {
    const from = anchor.current ?? props.activeId
    if (e.shiftKey && from) {
      const order = [...(list.current?.querySelectorAll<HTMLElement>('[data-doc]') ?? [])].map((el) => el.dataset.doc!)
      const a = order.indexOf(from)
      const b = order.indexOf(doc.id)
      setSelection(a < 0 ? [doc.id] : order.slice(Math.min(a, b), Math.max(a, b) + 1))
      return
    }
    anchor.current = doc.id
    if (e.metaKey || e.ctrlKey) {
      const base = selected.length ? selected : props.activeId ? [props.activeId] : []
      setSelection(base.includes(doc.id) ? base.filter((x) => x !== doc.id) : [...base, doc.id])
      return
    }
    clearSelection()
    props.onSelect(doc.id)
  }

  const matches = (d: DocRecord) => !search || search.matches(d)
  const matched = search ? docs.filter(matches).length : 0
  const places = search ? [...search.found.values()].reduce((n, f) => n + f.count, 0) : 0
  const topFolders = props.folders.filter((f) => !f.parent)
  const loose = props.docs.filter((d) => !d.folder && matches(d))

  const { dragging, start, finish } = useLibraryDrag({
    list, line, docs, folders, manual: sort === 'manual', collapsed: search ? [] : collapsed, setCollapsed, selected,
    onMoveDocs: (moved, folder, level) => { props.onMoveDocs(moved, folder, level); clearSelection() }, onMoveFolder: props.onMoveFolder
  })
  const shape = useMemo(() => JSON.stringify([docs.map((d) => [d.id, d.folder, d.stage, d.error]), folders.map((f) => [f.id, f.parent]), collapsed]), [docs, folders, collapsed])
  const ctx: Ctx = {
    ...props, shape, search, current, collapsed,
    openPlace: (doc, p) => {
      setCurrent(placeKey(doc.id, p))
      clearSelection()
      props.onOpenFound({ id: doc.id, side: p.side, row: p.row, mark: p.mark, query: search!.query, caseSensitive: search!.caseSensitive, wholeWord: search!.wholeWord })
    }, selected, held: dragging?.ids ?? [], clickDoc, clearSelection,
    // 收起文件夹或改搜索词会藏起文档，一并取消多选，免得误操作看不见的
    setOpen: (id, open) => { clearSelection(); setCollapsed((c) => (open ? c.filter((x) => x !== id) : [...c, id])) },
    matches
  }
  const held = dragging && (dragging.kind === 'doc' ? docs.find((d) => d.id === dragging.id)?.title : folders.find((f) => f.id === dragging.id)?.name)

  return (
    <SidebarCtx.Provider value={ctx}>
      <Sidebar collapsible="none" className="w-full select-none">
        {/* 收起后还在正文底下，不能再占着拖动窗口的区域 */}
        <SidebarHeader className={cn('relative gap-3 pt-12', shown && '[-webkit-app-region:drag]')}>
          <SidebarToggle className="absolute top-1.5 right-2" />
          <div className="flex gap-2 [-webkit-app-region:no-drag]">
            <Button className="flex-1" size="sm" onClick={props.onImportPdf}><Plus /> 导入 PDF</Button>
            <Button size="sm" variant="outline" onClick={props.onImportMarkdown}><FileDown /> MD</Button>
          </div>
          <div className="relative [-webkit-app-region:no-drag]">
            <Search className="pointer-events-none absolute top-1/2 left-2 size-4 -translate-y-1/2 opacity-50" />
            <SidebarInput
              ref={box} className={cn('pl-8', query && 'pr-21')} placeholder="搜索标题与全文" aria-label="搜索标题与全文" value={query}
              onFocus={finder.warm} onChange={(e) => { finder.setQuery(e.target.value); clearSelection() }} onKeyDown={onSearchKey}
              onCompositionStart={() => finder.setComposing(true)} onCompositionEnd={() => finder.setComposing(false)}
            />
            {query && (
              <div className="absolute inset-y-0 right-1 flex items-center gap-0.5" onMouseDown={(e) => e.preventDefault()}>
                {([['caseSensitive', '区分大小写', CaseSensitive], ['wholeWord', '全字匹配', WholeWord]] as const).map(([name, label, Icon]) => (
                  <Button key={name} size="icon" variant="ghost" aria-label={label} aria-pressed={finder.options[name]} onClick={() => finder.toggle(name)}
                    className={cn('text-muted-foreground size-6', finder.options[name] && 'bg-signal/20 text-signal hover:bg-signal/25 hover:text-signal')}><Icon /></Button>
                ))}
                <Button size="icon" variant="ghost" aria-label="清空搜索" className="text-muted-foreground size-6" onClick={() => finder.setQuery('')}><X /></Button>
              </div>
            )}
          </div>
        </SidebarHeader>
        <SidebarContent>
          <DndContext sensors={sensors} onDragStart={start} onDragEnd={() => finish(true)} onDragCancel={() => finish(false)}>
            <ContextMenu>
            <ContextMenuTrigger asChild>
            <SidebarGroup ref={list} className={cn('min-h-full pb-10', dragging && '*:pointer-events-none')}>
              <SidebarGroupLabel data-root="" className={OVER}>{search ? (matched ? `${matched} 篇${places ? `，${places} 处` : ''}` : '') : `文档库 · ${docs.length}`}{selected.length > 0 && <span className="text-signal ml-2">已选 {selected.length}</span>}</SidebarGroupLabel>
              <DropdownMenu>
                <DropdownMenuTrigger asChild><SidebarGroupAction aria-label="排序" className="right-9"><ArrowDownUp /></SidebarGroupAction></DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  <DropdownMenuRadioGroup value={sort} onValueChange={(v) => { clearSelection(); setSort(v as SortMode) }}>
                    {Object.entries(SORTS).map(([value, name]) => <DropdownMenuRadioItem key={value} value={value}>{name}</DropdownMenuRadioItem>)}
                  </DropdownMenuRadioGroup>
                  {folders.length > 0 && (
                    <>
                      <DropdownMenuSeparator />
                      <DropdownMenuItem onSelect={() => setCollapsed([])}>全部展开</DropdownMenuItem>
                      <DropdownMenuItem onSelect={() => { clearSelection(); setCollapsed(folders.map((f) => f.id)) }}>全部折叠</DropdownMenuItem>
                    </>
                  )}
                </DropdownMenuContent>
              </DropdownMenu>
              <SidebarGroupAction aria-label="新建文件夹" onClick={() => props.onCreateFolder()}><FolderPlus /></SidebarGroupAction>
              <div ref={line} data-drop-line="" hidden className="bg-signal absolute z-10 h-0.5 rounded-full" />
              <SidebarGroupContent>
                <SidebarMenu>
                  {topFolders.map((f) => <FolderNode key={f.id} folder={f} />)}
                  {props.folders.length > 0 && loose.length > 0 && <li className="text-muted-foreground px-2 pt-3 pb-1 text-xs">未分类</li>}
                  <AnimatePresence initial={false}>{loose.map((d) => <DocNode key={d.id} doc={d} />)}</AnimatePresence>
                </SidebarMenu>
                {!props.docs.length && !props.folders.length && <p className="text-muted-foreground px-2 py-6 text-center text-sm">还没有文档</p>}
                {search && !matched && <p className="text-muted-foreground px-2 py-6 text-center text-sm">标题、正文、笔记和评论里都没有找到</p>}
              </SidebarGroupContent>
            </SidebarGroup>
            </ContextMenuTrigger>
            <ContextMenuContent>
              <ContextMenuItem onClick={props.onImportPdf}><Plus /> 导入 PDF</ContextMenuItem>
              <ContextMenuItem onClick={props.onImportMarkdown}><FileDown /> 导入 Markdown</ContextMenuItem>
              <ContextMenuSeparator />
              <ContextMenuItem onClick={() => props.onCreateFolder()}><FolderPlus /> 新建文件夹…</ContextMenuItem>
            </ContextMenuContent>
            </ContextMenu>
            {createPortal(
              <DragOverlay dropAnimation={null} modifiers={[besidePointer]} className="pointer-events-none">
                {held && (
                  <div className="bg-popover text-popover-foreground flex w-fit max-w-56 items-center gap-2 rounded-md border px-2.5 py-1.5 text-sm shadow-md">
                    {dragging!.kind === 'folder' ? <Folder className="text-muted-foreground size-4 shrink-0" /> : <FileText className="text-muted-foreground size-4 shrink-0" />}
                    <span className="truncate">{held}</span>
                    {dragging!.ids.length > 1 && <span className="bg-signal text-background rounded-full px-1.5 text-xs tabular-nums">{dragging!.ids.length}</span>}
                  </div>
                )}
              </DragOverlay>, document.body)}
          </DndContext>
        </SidebarContent>
        <SidebarFooter>
          <SidebarMenu>
            <SidebarMenuItem><SidebarMenuButton onClick={props.onOpenSettings}><Settings /> 设置</SidebarMenuButton></SidebarMenuItem>
          </SidebarMenu>
        </SidebarFooter>
      </Sidebar>
    </SidebarCtx.Provider>
  )
}
