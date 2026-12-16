import { createContext, useContext, useEffect, useMemo, useState } from 'react'
import { AnimatePresence, motion } from 'motion/react'
import { DndContext, DragOverlay, PointerSensor, pointerWithin, useDraggable, useDroppable, useSensor, useSensors, type CollisionDetection, type DragEndEvent } from '@dnd-kit/core'
import {
  AlertCircle, ChevronRight, Clock, FileDown, FileText, Folder, FolderInput, FolderOpen, FolderPlus, Loader2, MoreHorizontal, Pencil, Plus, Search, Settings, Trash2
} from 'lucide-react'
import type { DocRecord, FolderRecord } from '@shared/types'
import { folderPath, subtreeIds } from '@shared/tree'
import {
  Sidebar, SidebarContent, SidebarFooter, SidebarGroup, SidebarGroupAction, SidebarGroupContent, SidebarGroupLabel, SidebarHeader,
  SidebarInput, SidebarMenu, SidebarMenuAction, SidebarMenuBadge, SidebarMenuButton, SidebarMenuItem
} from '@/components/ui/sidebar'
import { Button } from '@/components/ui/button'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuSub, DropdownMenuSubContent, DropdownMenuSubTrigger, DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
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
  onDelete(doc: DocRecord): void
  onMoveDoc(doc: DocRecord, folder: string | null): void
  onCreateFolder(parent?: string, forDoc?: DocRecord): void
  onRenameFolder(folder: FolderRecord): void
  onDeleteFolder(folder: FolderRecord): void
  onMoveFolder(folder: FolderRecord, parent: string | null): void
}

interface Ctx extends Props {
  q: string
  collapsed: string[]
  setOpen(id: string, open: boolean): void
  matches(d: DocRecord): boolean
}
const SidebarCtx = createContext<Ctx>(null as never)
const COLLAPSED_KEY = 'yi.folders.collapsed'

/** 「…」菜单与右键菜单共用同一份菜单项，只是换一套外壳组件。 */
/* eslint-disable @typescript-eslint/no-explicit-any */
interface Kit { Item: any; Separator: any; Sub: any; SubTrigger: any; SubContent: any }
/* eslint-enable @typescript-eslint/no-explicit-any */
/** 嵌套的右键区域：里层处理后不再冒泡，避免外层「空白处」菜单一起弹出。 */
const stop = (e: { stopPropagation(): void }) => e.stopPropagation()
const dropdownKit: Kit = { Item: DropdownMenuItem, Separator: DropdownMenuSeparator, Sub: DropdownMenuSub, SubTrigger: DropdownMenuSubTrigger, SubContent: DropdownMenuSubContent }
const contextKit: Kit = { Item: ContextMenuItem, Separator: ContextMenuSeparator, Sub: ContextMenuSub, SubTrigger: ContextMenuSubTrigger, SubContent: ContextMenuSubContent }

/** 「移到…」子菜单：以完整路径平铺列出可选目标。excluded 为不可选（自身及其子孙）。 */
function MoveMenu({ kit, current, excluded, onPick, onCreate }: { kit: Kit; current?: string; excluded?: Set<string>; onPick(folder: string | null): void; onCreate(): void }) {
  const { folders } = useContext(SidebarCtx)
  const { Item, Separator, Sub, SubTrigger, SubContent } = kit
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

function DocMenuItems({ doc, kit }: { doc: DocRecord; kit: Kit }) {
  const c = useContext(SidebarCtx)
  const { Item, Separator } = kit
  return (
    <>
      <Item onClick={() => c.onSelect(doc.id)}><FileText /> 打开</Item>
      <Item onClick={() => c.onRename(doc)}><Pencil /> 重命名</Item>
      <MoveMenu kit={kit} current={doc.folder} onPick={(f) => c.onMoveDoc(doc, f)} onCreate={() => c.onCreateFolder(undefined, doc)} />
      <Item onClick={() => void window.yi.library.reveal(doc.id)}><FolderOpen /> 在访达中显示</Item>
      <Separator />
      <Item variant="destructive" onClick={() => c.onDelete(doc)}><Trash2 /> 移到废纸篓</Item>
    </>
  )
}

function FolderMenuItems({ folder, ids, kit }: { folder: FolderRecord; ids: Set<string>; kit: Kit }) {
  const c = useContext(SidebarCtx)
  const { Item, Separator } = kit
  return (
    <>
      <Item onClick={() => c.onCreateFolder(folder.id)}><FolderPlus /> 新建子文件夹…</Item>
      <Item onClick={() => c.onRenameFolder(folder)}><Pencil /> 重命名</Item>
      <MoveMenu kit={kit} current={folder.parent} excluded={ids} onPick={(f) => c.onMoveFolder(folder, f)} onCreate={() => c.onCreateFolder()} />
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
  return (
    <motion.li ref={setNodeRef} {...(listeners as object)} layout initial={{ opacity: 0, y: -6 }} animate={{ opacity: isDragging ? 0.4 : 1, y: 0 }} exit={{ opacity: 0, height: 0 }} transition={{ duration: 0.16 }} className="group/menu-item relative list-none">
      <ContextMenu>
      <ContextMenuTrigger asChild onContextMenu={stop}>
      <SidebarMenuItem>
        <SidebarMenuButton isActive={doc.id === c.activeId} onClick={() => c.onSelect(doc.id)} className="h-auto py-2">
          {doc.stage === 'converting' ? <Loader2 className="animate-spin" /> : doc.stage === 'queued' ? <Clock className="text-muted-foreground" /> : doc.stage === 'failed' ? <AlertCircle className="text-destructive" /> : <FileText />}
          <div className="min-w-0">
            <div className="truncate">{doc.title}</div>
            <div className="text-muted-foreground text-xs">
              {doc.stage === 'converting' ? '转换中…' : doc.stage === 'queued' ? '排队中' : doc.stage === 'failed' ? '转换失败' : doc.translated?.done ? `已译 ${doc.translated.done}/${doc.translated.total}` : cardLine(doc) ?? new Date(doc.updated).toLocaleDateString('zh-CN')}{doc.duplicateOf && doc.stage === 'ready' && <span className="text-signal ml-1.5" title="文档库里有 DOI 或标题相同的另一篇">疑似重复</span>}
            </div>
          </div>
        </SidebarMenuButton>
        <DropdownMenu>
          <DropdownMenuTrigger asChild><SidebarMenuAction showOnHover><MoreHorizontal /></SidebarMenuAction></DropdownMenuTrigger>
          <DropdownMenuContent side="right" align="start">
            <DocMenuItems doc={doc} kit={dropdownKit} />
          </DropdownMenuContent>
        </DropdownMenu>
      </SidebarMenuItem>
      </ContextMenuTrigger>
      <ContextMenuContent><DocMenuItems doc={doc} kit={contextKit} /></ContextMenuContent>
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
          <ContextMenuContent><FolderMenuItems folder={folder} ids={ids} kit={contextKit} /></ContextMenuContent>
        </ContextMenu>
        <SidebarMenuBadge className="top-1.5 group-hover/menu-item:opacity-0">{total}</SidebarMenuBadge>
        <DropdownMenu>
          <DropdownMenuTrigger asChild><SidebarMenuAction showOnHover className="top-1.5"><MoreHorizontal /></SidebarMenuAction></DropdownMenuTrigger>
          <DropdownMenuContent side="right" align="start">
            <FolderMenuItems folder={folder} ids={ids} kit={dropdownKit} />
          </DropdownMenuContent>
        </DropdownMenu>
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

  const q = query.trim().toLowerCase()
  const ctx: Ctx = {
    ...props, q, collapsed,
    setOpen: (id, open) => setCollapsed((c) => (open ? c.filter((x) => x !== id) : [...c, id])),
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
      if (doc && (doc.folder ?? null) !== target) props.onMoveDoc(doc, target)
    } else {
      const folder = props.folders.find((f) => f.id === id)
      if (folder && (folder.parent ?? null) !== target && !(target && subtreeIds(props.folders, id).has(target))) props.onMoveFolder(folder, target)
    }
  }
  const draggingLabel = dragging
    ? dragging.startsWith('doc:') ? props.docs.find((d) => 'doc:' + d.id === dragging)?.title : props.folders.find((f) => 'folder:' + f.id === dragging)?.name
    : null

  return (
    <SidebarCtx.Provider value={ctx}>
      <Sidebar collapsible="none" className="w-full">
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
            <SidebarInput className="pl-8" placeholder="搜索文档" value={query} onChange={(e) => setQuery(e.target.value)} />
          </div>
        </SidebarHeader>
        <SidebarContent>
          <DndContext sensors={sensors} collisionDetection={collision} onDragStart={(e) => setDragging(String(e.active.id))} onDragEnd={onDragEnd} onDragCancel={() => setDragging(null)}>
            <ContextMenu>
            <ContextMenuTrigger asChild>
            <SidebarGroup ref={rootRef} className={cn('min-h-full transition-colors', overRoot && dragging && 'bg-accent/60')}>
              <SidebarGroupLabel>文档库 · {props.docs.length}{dragging && <span className="text-signal ml-2">拖到空白处移回根目录</span>}</SidebarGroupLabel>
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
