import { createContext, useContext, useEffect, useMemo, useRef, useState, type MouseEvent } from 'react'
import { AnimatePresence, motion } from 'motion/react'
import { DndContext, DragOverlay, PointerSensor, pointerWithin, useDraggable, useDroppable, useSensor, useSensors, type CollisionDetection, type DragEndEvent } from '@dnd-kit/core'
import {
  AlertCircle, ChevronRight, Clock, FileDown, FileText, Folder, FolderInput, FolderOpen, EyeOff, FolderPlus, Languages, Loader2, Pencil, Plus, RotateCcw, Search, Settings, ShieldCheck, Trash2, X
} from 'lucide-react'
import type { DocRecord, FolderRecord } from '@shared/types'
import { folderPath, subtreeIds } from '@shared/tree'
import {
  Sidebar, SidebarContent, SidebarFooter, SidebarGroup, SidebarGroupAction, SidebarGroupContent, SidebarGroupLabel, SidebarHeader,
  SidebarInput, SidebarMenu, SidebarMenuBadge, SidebarMenuButton, SidebarMenuItem
} from '@/components/ui/sidebar'
import { Button } from '@/components/ui/button'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import {
  ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuSeparator, ContextMenuSub, ContextMenuSubContent, ContextMenuSubTrigger, ContextMenuTrigger
} from '@/components/ui/context-menu'
import { cn } from '@/lib/utils'

interface Props {
  docs: DocRecord[]
  folders: FolderRecord[]
  activeId: string | null
  onSelect(id: string): void
  onImportPdf(): void
  onImportMarkdown(): void
  onOpenSettings(): void
  onRename(doc: DocRecord): void
  onDelete(docs: DocRecord[]): void
  onReview(docs: DocRecord[]): void
  onDismissReview(docs: DocRecord[]): void
  onTranslate(docs: DocRecord[]): void
  onStopTranslate(docs: DocRecord[]): void
  onMoveDocs(docs: DocRecord[], folder: string | null): void
  onCreateFolder(parent?: string, forDocs?: DocRecord[]): void
  onRenameFolder(folder: FolderRecord): void
  onDeleteFolder(folder: FolderRecord): void
  onMoveFolder(folder: FolderRecord, parent: string | null): void
}

interface Ctx extends Props {
  q: string
  collapsed: string[]
  setOpen(id: string, open: boolean): void
  matches(d: DocRecord): boolean
  /** 多选中的文档 id；空表示没在多选 */
  selected: string[]
  clickDoc(doc: DocRecord, e: MouseEvent): void
  clearSelection(): void
}
const SidebarCtx = createContext<Ctx>(null as never)
const COLLAPSED_KEY = 'yi.folders.collapsed'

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

const canReview = (d: DocRecord) => d.stage === 'ready' && d.hasPdf && d.files.some((f) => f.endsWith('_cleaned.md'))

function DocMenuItems({ doc }: { doc: DocRecord }) {
  const c = useContext(SidebarCtx)
  return (
    <>
      <Item onClick={() => c.onSelect(doc.id)}><FileText /> 打开</Item>
      <Item onClick={() => c.onRename(doc)}><Pencil /> 重命名</Item>
      <MoveMenu current={doc.folder} onPick={(f) => c.onMoveDocs([doc], f)} onCreate={() => c.onCreateFolder(undefined, [doc])} />
      {canTranslate(doc) && <Item onClick={() => c.onTranslate([doc])}><Languages /> 翻译</Item>}
      {doc.translating && <Item onClick={() => c.onStopTranslate([doc])}><X /> 停止翻译</Item>}
      {canReview(doc) && <Item onClick={() => c.onReview([doc])}><ShieldCheck /> 重新复核</Item>}
      {doc.reviewIncomplete && doc.stage === 'ready' && <Item onClick={() => c.onDismissReview([doc])}><EyeOff /> 忽略复核提示</Item>}
      <Item onClick={() => void window.yi.library.reveal(doc.id)}><FolderOpen /> 在访达中显示</Item>
      <Separator />
      <Item variant="destructive" onClick={() => c.onDelete([doc])}><Trash2 /> 移到废纸篓</Item>
    </>
  )
}

/** 多选后的右键菜单：只放对一批文档有意义的操作。 */
function BatchMenuItems({ docs }: { docs: DocRecord[] }) {
  const c = useContext(SidebarCtx)
  const reviewable = docs.filter(canReview)
  const translatable = docs.filter(canTranslate)
  const translating = docs.filter((d) => d.translating)
  const flagged = docs.filter((d) => d.reviewIncomplete && d.stage === 'ready')
  const retryable = docs.filter((d) => d.stage === 'failed' && d.hasPdf)
  const cancellable = docs.filter((d) => d.stage === 'converting' || d.stage === 'queued')
  // 所在位置不一致时，任何目标（含根目录）都可选
  const current = docs.every((d) => d.folder === docs[0].folder) ? docs[0].folder : '*'
  return (
    <>
      <MoveMenu current={current} onPick={(f) => { c.onMoveDocs(docs.filter((d) => (d.folder ?? null) !== f), f); c.clearSelection() }} onCreate={() => { c.onCreateFolder(undefined, docs); c.clearSelection() }} />
      {retryable.length > 0 && <Item onClick={() => { retryable.forEach((d) => void window.yi.convert.retry(d.id)); c.clearSelection() }}><RotateCcw /> 重试 {retryable.length} 篇</Item>}
      {cancellable.length > 0 && <Item onClick={() => { cancellable.forEach((d) => void window.yi.convert.cancel(d.id)); c.clearSelection() }}><X /> 取消 {cancellable.length} 篇</Item>}
      {translatable.length > 0 && <Item onClick={() => { c.onTranslate(translatable); c.clearSelection() }}><Languages /> 翻译 {translatable.length} 篇</Item>}
      {translating.length > 0 && <Item onClick={() => { c.onStopTranslate(translating); c.clearSelection() }}><X /> 停止翻译 {translating.length} 篇</Item>}
      {reviewable.length > 0 && <Item onClick={() => { c.onReview(reviewable); c.clearSelection() }}><ShieldCheck /> 重新复核 {reviewable.length} 篇</Item>}
      {flagged.length > 0 && <Item onClick={() => { c.onDismissReview(flagged); c.clearSelection() }}><EyeOff /> 忽略 {flagged.length} 篇的复核提示</Item>}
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

function DocNode({ doc }: { doc: DocRecord }) {
  const c = useContext(SidebarCtx)
  const { attributes: _a, listeners, setNodeRef, isDragging } = useDraggable({ id: 'doc:' + doc.id })
  const picked = c.selected.includes(doc.id)
  const batch = picked && c.selected.length > 1
  return (
    <motion.li data-doc={doc.id} ref={setNodeRef} {...(listeners as object)} layout initial={{ opacity: 0, y: -6 }} animate={{ opacity: isDragging ? 0.4 : 1, y: 0 }} exit={{ opacity: 0, height: 0 }} transition={{ duration: 0.16 }} className="group/menu-item relative list-none select-none">
      <ContextMenu>
      <ContextMenuTrigger asChild onContextMenu={(e) => { stop(e); if (!picked) c.clearSelection() }}>
      <SidebarMenuItem>
        <SidebarMenuButton isActive={c.selected.length ? picked : doc.id === c.activeId} aria-selected={picked} onClick={(e) => c.clickDoc(doc, e)} className="h-auto py-2">
          {doc.stage === 'converting' || (doc.translating && doc.stage !== 'queued') ? <Loader2 className="animate-spin" /> : doc.stage === 'queued' ? <Clock className="text-muted-foreground" /> : doc.stage === 'failed' ? <AlertCircle className="text-destructive" /> : <FileText />}
          <div className="min-w-0">
            <div className="truncate">{doc.title}</div>
            <div className="text-muted-foreground text-xs">
              {doc.stage === 'converting' ? (doc.reviewing ? '复核中…' : '转换中…') : doc.translating ? '翻译中…' : doc.stage === 'queued' ? '排队中' : doc.stage === 'failed' ? '转换失败' : cardLine(doc) ?? new Date(doc.updated).toLocaleDateString('zh-CN')}{doc.duplicateOf && doc.stage === 'ready' && <span className="text-signal ml-1.5" title="文档库里有 DOI 或标题相同的另一篇">疑似重复</span>}{doc.reviewIncomplete && doc.stage === 'ready' && <span className="text-destructive ml-1.5" title="有 Agent 没能完成复核，右键可补跑或忽略">{doc.reviewCount ? `复核 ${doc.reviewCount}` : '复核未完成'}</span>}
            </div>
          </div>
        </SidebarMenuButton>
      </SidebarMenuItem>
      </ContextMenuTrigger>
      <ContextMenuContent>{batch ? <BatchMenuItems docs={c.docs.filter((d) => c.selected.includes(d.id))} /> : <DocMenuItems doc={doc} />}</ContextMenuContent>
      </ContextMenu>
    </motion.li>
  )
}

function FolderNode({ folder }: { folder: FolderRecord }) {
  const c = useContext(SidebarCtx)
  const children = c.folders.filter((f) => f.parent === folder.id)
  const own = c.docs.filter((d) => d.folder === folder.id)
  const ids = useMemo(() => subtreeIds(c.folders, folder.id), [c.folders, folder.id])
  const total = c.docs.filter((d) => d.folder && ids.has(d.folder)).length
  const hit = c.docs.some((d) => d.folder && ids.has(d.folder) && c.matches(d))
  const { setNodeRef: dropRef, isOver } = useDroppable({ id: 'folder:' + folder.id })
  const { listeners, setNodeRef: dragRef, isDragging } = useDraggable({ id: 'folder:' + folder.id })
  if (c.q && !hit) return null
  const open = c.q ? true : !c.collapsed.includes(folder.id)
  return (
    <Collapsible open={open} onOpenChange={(o) => c.setOpen(folder.id, o)} asChild>
      <SidebarMenuItem className={isDragging ? 'opacity-40' : ''}>
        <ContextMenu>
          <ContextMenuTrigger asChild onContextMenu={stop}>
            <div ref={(n) => { dropRef(n); dragRef(n) }} {...(listeners as object)} className={cn('rounded-md transition-colors', isOver && 'bg-accent ring-signal/60 ring-1')}>
              <CollapsibleTrigger asChild>
                <SidebarMenuButton>
                  <ChevronRight className={'transition-transform ' + (open ? 'rotate-90' : '')} />
                  {open ? <FolderOpen /> : <Folder />}
                  <span className="truncate">{folder.name}</span>
                </SidebarMenuButton>
              </CollapsibleTrigger>
            </div>
          </ContextMenuTrigger>
          <ContextMenuContent><FolderMenuItems folder={folder} ids={ids} /></ContextMenuContent>
        </ContextMenu>
        <SidebarMenuBadge className="top-1.5">{total}</SidebarMenuBadge>
        <CollapsibleContent>
          <ul className="border-sidebar-border mt-0.5 ml-3.5 flex min-w-0 flex-col gap-1 border-l pl-1.5">
            {children.map((f) => <FolderNode key={f.id} folder={f} />)}
            <AnimatePresence initial={false}>{own.filter(c.matches).map((d) => <DocNode key={d.id} doc={d} />)}</AnimatePresence>
            {!children.length && !own.length && <li className="text-muted-foreground px-2 py-1.5 text-xs">空文件夹，把文档拖进来</li>}
          </ul>
        </CollapsibleContent>
      </SidebarMenuItem>
    </Collapsible>
  )
}

/** 指针所在位置优先命中文件夹行，其次才是整个文档库（根目录）。 */
const collision: CollisionDetection = (args) => {
  const hits = pointerWithin(args)
  return [...hits.filter((h) => h.id !== 'root'), ...hits.filter((h) => h.id === 'root')].slice(0, 1)
}

export function AppSidebar(props: Props) {
  const [query, setQuery] = useState('')
  const [collapsed, setCollapsed] = useState<string[]>(() => JSON.parse(localStorage.getItem(COLLAPSED_KEY) ?? '[]'))
  const [dragging, setDragging] = useState<string | null>(null)
  useEffect(() => localStorage.setItem(COLLAPSED_KEY, JSON.stringify(collapsed)), [collapsed])
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 6 } }))
  const { setNodeRef: rootRef, isOver: overRoot } = useDroppable({ id: 'root' })

  const [selection, setSelection] = useState<string[]>([])
  const anchor = useRef<string | null>(null)
  const list = useRef<HTMLDivElement>(null)
  // 已删掉的文档不再算选中
  const selected = selection.filter((id) => props.docs.some((d) => d.id === id))
  const clearSelection = () => setSelection([])
  useEffect(() => {
    if (!selection.length) return
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape' && !e.defaultPrevented) setSelection([]) }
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

  const q = query.trim().toLowerCase()
  const ctx: Ctx = {
    ...props, q, collapsed, selected, clickDoc, clearSelection,
    // 收起文件夹或改搜索词会藏起文档，一并取消多选，免得误操作看不见的
    setOpen: (id, open) => { clearSelection(); setCollapsed((c) => (open ? c.filter((x) => x !== id) : [...c, id])) },
    matches: (d) => !q || [d.title, ...(d.paper?.authors ?? []), d.paper?.year, d.paper?.venue, d.paper?.doi].some((v) => String(v ?? '').toLowerCase().includes(q))
  }
  const busy = props.docs.filter((d) => d.stage === 'converting' || d.stage === 'queued').length
  const topFolders = props.folders.filter((f) => !f.parent)
  const loose = props.docs.filter((d) => !d.folder && ctx.matches(d))

  const onDragEnd = (e: DragEndEvent) => {
    setDragging(null)
    if (!e.over) return
    const [kind, id] = String(e.active.id).split(':')
    const target = e.over.id === 'root' ? null : String(e.over.id).split(':')[1]
    if (kind === 'doc') {
      const doc = props.docs.find((d) => d.id === id)
      if (!doc) return
      const moving = selected.includes(doc.id) ? props.docs.filter((d) => selected.includes(d.id)) : [doc]
      const changed = moving.filter((d) => (d.folder ?? null) !== target)
      if (changed.length) props.onMoveDocs(changed, target)
      clearSelection()
    } else {
      const folder = props.folders.find((f) => f.id === id)
      if (folder && (folder.parent ?? null) !== target && !(target && subtreeIds(props.folders, id).has(target))) props.onMoveFolder(folder, target)
    }
  }
  const draggingLabel = dragging
    ? dragging.startsWith('doc:') && selected.length > 1 && selected.includes(dragging.slice(4)) ? `${selected.length} 篇文档` : dragging.startsWith('doc:') ? props.docs.find((d) => 'doc:' + d.id === dragging)?.title : props.folders.find((f) => 'folder:' + f.id === dragging)?.name
    : null

  return (
    <SidebarCtx.Provider value={ctx}>
      <Sidebar collapsible="none" className="w-full select-none">
        <SidebarHeader className="gap-3 pt-12 [-webkit-app-region:drag]">
          <div className="flex gap-2 [-webkit-app-region:no-drag]">
            <Button className="flex-1" size="sm" onClick={props.onImportPdf}><Plus /> 导入 PDF</Button>
            <Button size="sm" variant="outline" onClick={props.onImportMarkdown} title="导入已有 Markdown"><FileDown /> MD</Button>
          </div>
          {busy > 0 && (
            <div className="text-muted-foreground flex items-center justify-between px-1 text-xs [-webkit-app-region:no-drag]">
              <span>处理中 {props.docs.filter((d) => d.stage === 'converting').length} · 排队 {props.docs.filter((d) => d.stage === 'queued').length}</span>
              {busy > 1 && <button className="hover:text-foreground underline-offset-2 hover:underline" onClick={() => void window.yi.convert.cancelAll()}>全部取消</button>}
            </div>
          )}
          <div className="relative [-webkit-app-region:no-drag]">
            <Search className="pointer-events-none absolute top-1/2 left-2 size-4 -translate-y-1/2 opacity-50" />
            <SidebarInput className="pl-8" placeholder="搜索文档" value={query} onChange={(e) => { setQuery(e.target.value); clearSelection() }} />
          </div>
        </SidebarHeader>
        <SidebarContent ref={list}>
          <DndContext sensors={sensors} collisionDetection={collision} onDragStart={(e) => setDragging(String(e.active.id))} onDragEnd={onDragEnd} onDragCancel={() => setDragging(null)}>
            <ContextMenu>
            <ContextMenuTrigger asChild>
            <SidebarGroup ref={rootRef} className={cn('min-h-full transition-colors', overRoot && dragging && 'bg-accent/60')}>
              <SidebarGroupLabel>文档库 · {props.docs.length}{selected.length > 0 && !dragging && <span className="text-signal ml-2">已选 {selected.length}</span>}{dragging && <span className="text-signal ml-2">拖到空白处移回根目录</span>}</SidebarGroupLabel>
              <SidebarGroupAction title="新建文件夹" onClick={() => props.onCreateFolder()}><FolderPlus /></SidebarGroupAction>
              <SidebarGroupContent>
                <SidebarMenu>
                  {topFolders.map((f) => <FolderNode key={f.id} folder={f} />)}
                  {props.folders.length > 0 && loose.length > 0 && <li className="text-muted-foreground px-2 pt-3 pb-1 text-xs">未分类</li>}
                  <AnimatePresence initial={false}>{loose.map((d) => <DocNode key={d.id} doc={d} />)}</AnimatePresence>
                </SidebarMenu>
                {!props.docs.length && !props.folders.length && <p className="text-muted-foreground px-2 py-6 text-center text-sm">还没有文档</p>}
                {q && !props.docs.some(ctx.matches) && <p className="text-muted-foreground px-2 py-6 text-center text-sm">没有匹配的文档</p>}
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
            <DragOverlay dropAnimation={null}>
              {draggingLabel && <div className="bg-popover text-popover-foreground w-fit max-w-56 truncate rounded-md border px-3 py-1.5 text-sm shadow-md">{draggingLabel}</div>}
            </DragOverlay>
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
