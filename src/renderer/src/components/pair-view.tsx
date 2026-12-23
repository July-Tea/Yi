import { flushSync } from 'react-dom'
import { memo, useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState } from 'react'
import { AnimatePresence, motion } from 'motion/react'
import { AlertCircle, Pencil, RefreshCw } from 'lucide-react'
import type { DocRecord, PairRow } from '@shared/types'
import type { Pairs } from '@/components/pair-controls'
import { footnotesLast } from '@shared/footnotes'
import { Markdown } from '@/components/markdown'
import { GroupIcon, GroupLine, useGroups, type InGroup } from '@/components/group-mark'
import { confirmCover } from '@/components/cover-confirm'
import { coveredByTranslation } from '@shared/covered'
import type { Mark } from '@shared/marks'
import { useMarks } from '@/lib/marks'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Progress } from '@/components/ui/progress'
import { Skeleton } from '@/components/ui/skeleton'
import { Textarea } from '@/components/ui/textarea'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { cn } from '@/lib/utils'
import { columnSelect, SplitHandle, useSplit } from '@/components/split'
import { documentOwnsKeys, isSelectAll, lentToMenu } from '@/lib/keys'
import { useGradual } from '@/hooks/use-gradual'
import { useKept } from '@/hooks/use-kept'
import { useZoom, Zoomable, ZoomBadge, type Zoom } from '@/components/zoomable'

/** 右键菜单对某段译文的操作。 */
export interface PairActions { edit(index: number): void; retranslate(index: number): void }

function RowAction({ label, onClick, children }: { label: string; onClick(): void; children: React.ReactNode }) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button size="icon" variant="ghost" className="size-7" aria-label={label} onClick={onClick}>{children}</Button>
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  )
}

const dot: Record<PairRow['status'], string> = {
  done: 'bg-signal/70', stale: 'bg-warn', pending: 'bg-border', running: 'bg-signal animate-pulse', failed: 'bg-destructive'
}

/** 左侧栏：段号 + 状态点（青灰＝已译，琥珀＝原文已改，红＝失败，空心灰＝未译）。 */
const Gutter = memo(function Gutter({ row, n, group }: { row: PairRow; n: number; group?: InGroup }) {
  return (
    <div className="relative flex w-12 shrink-0 flex-col items-center gap-2 pt-5 pl-2 select-none">
      <span className="text-muted-foreground/70 text-[11px] tabular-nums">{n}</span>
      {!row.verbatim && <span className={cn('size-1.5 rounded-full', dot[row.status])} />}
      <GroupIcon at={group} />
      <GroupLine at={group} className="right-0" />
    </div>
  )
})

const TranslationCell = memo(function TranslationCell({ row, docId, busy, asSource, editNow, onRetranslate, onSave }: {
  /** 换成新对象就进入编辑 */
  editNow: object | null; row: PairRow; docId: string; busy: boolean; asSource: boolean; onRetranslate(index: number): void; onSave(index: number, text: string): Promise<void>
}) {
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState('')
  const arrived = useRef(row.translation) // 打开页面时就有的译文直接显示，后来译好的才淡入
  const begin = () => { setDraft(row.translation ?? ''); setEditing(true) }
  useEffect(() => { if (editNow) begin() }, [editNow])
  const commit = async () => {
    setEditing(false)
    if (draft.trim() && draft !== row.translation) await onSave(row.index, draft.trim())
  }

  if (row.verbatim) return <Markdown fragment docId={docId}>{row.source}</Markdown>
  if (editing)
    return (
      <Textarea
        autoFocus value={draft} onChange={(e) => setDraft(e.target.value)} onBlur={(e) => { if (!lentToMenu(e)) void commit() }}
        onKeyDown={(e) => {
          if (e.key === 'Escape') setEditing(false)
          if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) void commit()
        }}
        className="reading min-h-32 resize-y bg-card"
      />
    )
  // 查找替换停在这一段：显示译文源码，匹配处才对得准
  if (asSource && row.translation) return <pre data-pre={row.index} className="yi-row-src">{row.translation}</pre>
  return (
    <div className="group/cell relative">
      {row.status === 'running' && !row.translation ? (
        <div className="space-y-2 pt-2"><Skeleton className="h-4 w-full" /><Skeleton className="h-4 w-11/12" /><Skeleton className="h-4 w-2/3" /></div>
      ) : row.translation ? (
        <div key={row.translation.length} className={cn(row.translation !== arrived.current && 'yi-arrive')} onDoubleClick={begin}>
          <Markdown fragment docId={docId} className={cn(row.status === 'stale' && 'opacity-60')}>{row.translation}</Markdown>
        </div>
      ) : (
        <p className="text-muted-foreground/50 text-sm select-none">—</p>
      )}
      {row.status === 'failed' && <p className="text-destructive mt-2 flex items-center gap-1.5 text-sm select-none"><AlertCircle className="size-4 shrink-0" />{row.error}</p>}
      {row.status === 'stale' && <Badge variant="outline" className="border-warn/40 text-warn mt-2 font-normal select-none">原文已改</Badge>}
      {!busy && (
        <div className="bg-background/90 absolute -top-2 right-0 flex rounded-md border opacity-0 backdrop-blur transition-opacity group-hover/cell:opacity-100 focus-within:opacity-100">
          <RowAction label={row.translation ? '重新翻译此段' : '翻译此段'} onClick={() => onRetranslate(row.index)}><RefreshCw className="size-3.5" /></RowAction>
          <RowAction label="编辑译文（⌘↵ 保存）" onClick={begin}><Pencil className="size-3.5" /></RowAction>
        </div>
      )}
    </div>
  )
})

const SourceCell = memo(function SourceCell({ docId, text }: { docId: string; text: string }) {
  return <div className="text-foreground/70"><Markdown fragment docId={docId}>{text}</Markdown></div>
})

/** 屏外的段落先不排版，滚近了再排 */
const LAZY = '[content-visibility:auto] [contain-intrinsic-size:auto_8rem]'

export function PairView({ at, doc, pairs, linked, reveal, zoom, actions }: { /** 从第几段看起 */ at: number; actions: React.RefObject<PairActions | null>; doc: DocRecord; pairs: Pairs; linked: boolean; reveal: { row: number } | null; zoom: Zoom }) {
  const { rows, running, stats } = pairs
  const wrap = useRef<HTMLDivElement>(null)
  const layout = useGroups(useMemo(() => (rows ?? []).map((r) => r.source), [rows]))
  // 回调保持同一个引用，段落组件才能跳过无关的重绘
  const latest = useRef(pairs)
  latest.current = pairs
  const marks = useRef<Mark[]>([])
  marks.current = useMarks(doc.id)
  const [editing, setEditing] = useState<{ index: number } | null>(null)
  const retranslate = useCallback((index: number) => {
    const { rows } = latest.current
    if (!rows) return
    const covered = coveredByTranslation(rows, marks.current, [index])
    void confirmCover({ title: '重新翻译这一段？', what: covered.manual ? '这段译文你手动改过，重新翻译会覆盖它。' : '现在的译文会被换掉。', action: '重新翻译', covered }).then((ok) => { if (ok) void latest.current.start([index]) })
  }, [])
  useImperativeHandle(actions, () => ({ edit: (index) => setEditing({ index }), retranslate }), [retranslate])
  const saveOne = useCallback((index: number, text: string) => latest.current.saveRow(index, text), [])
  const split = useSplit()
  const keep = useKept()
  const [whole, setWhole] = useState(false) // 全选、复制要用到整篇，等不及分批
  const near = useGradual(rows?.length ?? 0, at, whole || !!reveal)
  // 不联动时两栏各放各的
  const zoomA = useZoom()
  const zoomB = useZoom()
  useEffect(() => { zoomA.reset(); zoomB.reset() }, [linked, zoomA.reset, zoomB.reset])
  // ⌘A：选最后点过的那一栏（没点过就是译文栏），另一栏不参与复制
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const root = wrap.current
      if (!root || !isSelectAll(e) || !documentOwnsKeys()) return
      e.preventDefault()
      flushSync(() => setWhole(true))
      const col = (root.dataset.selecting ??= 'b')
      const cells = root.querySelectorAll(`[data-col="${col}"]`)
      if (!cells.length) return
      const range = document.createRange()
      range.setStart(cells[0], 0)
      range.setEnd(cells[cells.length - 1], cells[cells.length - 1].childNodes.length)
      window.getSelection()?.removeAllRanges()
      window.getSelection()?.addRange(range)
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [])
  if (!rows) return <div className="space-y-3 p-8"><Skeleton className="h-6 w-1/2" /><Skeleton className="h-4 w-full" /></div>
  if (!rows.length) return <p className="text-muted-foreground p-8 text-sm">原文是空的，没有可对照的段落。</p>

  const source = (row: PairRow) => near(row.index) && <SourceCell docId={doc.id} text={row.source} />
  const ordered = footnotesLast(layout.hidden.size ? rows.filter((r) => !layout.hidden.has(r.index)) : rows, (r) => r.source)
  /** 一行里会变的东西；都没变就沿用上次的元素 */
  const shared = (row: PairRow) => [doc.id, row, running, near(row.index), layout.number(row.index), layout.groups.get(row.index), reveal?.row === row.index, editing?.index === row.index ? editing : null]
  const translation = (row: PairRow) => (
    <div data-unit={row.index}>
      {near(row.index) && <TranslationCell row={row} docId={doc.id} busy={running} asSource={reveal?.row === row.index} editNow={editing?.index === row.index ? editing : null} onRetranslate={retranslate} onSave={saveOne} />}
    </div>
  )

  return (
    <div ref={wrap} className="@container relative flex h-full flex-col" {...columnSelect}>
      {/* 放大后分栏线和手柄对不上，先收起手柄 */}
      {zoom.zoom === 1 && (linked || (zoomA.zoom === 1 && zoomB.zoom === 1)) && <SplitHandle split={split} />}
      {linked && <ZoomBadge zoom={zoom} />}
      <AnimatePresence>
        {running && (
          <motion.div className="absolute inset-x-0 top-0 z-10" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}>
            <Progress value={stats.total ? (100 * stats.done) / stats.total : 0} className="h-0.5 rounded-none bg-transparent *:data-[slot=progress-indicator]:bg-signal" />
          </motion.div>
        )}
      </AnimatePresence>

      {linked ? (
        // 联动：同一个滚动容器，段落逐行对齐，每段以虚线分隔
        <Zoomable zoom={zoom} data-place="pair" className="min-h-0 flex-1">
          {ordered.map((row) => keep(row.index * 2, [...shared(row), split.ratio], () => (
            <section key={row.index} data-pos="" data-pair={row.index} style={split.rows} className={cn('grid border-b border-dashed last:border-0', LAZY)}>
              <Gutter row={row} n={layout.number(row.index)} group={layout.groups.get(row.index)} />
              <div data-col="a" className="min-w-0 px-6 py-4 @max-2xl:px-3">{source(row)}</div>
              <div data-col="b" className="min-w-0 border-l py-4 pr-10 pl-6 @max-2xl:pr-8 @max-2xl:pl-3">{translation(row)}</div>
            </section>
          )))}
          <div className="h-24" />
        </Zoomable>
      ) : (
        // 独立：两栏各自滚动，互不影响
        <div className="relative grid min-h-0 flex-1" style={split.columns}>
          <div className="min-h-0 min-w-0">
            <ZoomBadge zoom={zoomA} />
            <Zoomable expandable zoom={zoomA} data-place="pair" data-col="a" className="h-full">
              {ordered.map((row) => keep(row.index * 2, [...shared(row), 'a'], () => (
                <div key={row.index} data-pos="" data-pair={row.index} className={cn('flex pr-6', LAZY)}>
                  <Gutter row={row} n={layout.number(row.index)} group={layout.groups.get(row.index)} />
                  <div className="min-w-0 flex-1 py-4">{source(row)}</div>
                </div>
              )))}
              <div className="h-24" />
            </Zoomable>
          </div>
          <div className="min-h-0 min-w-0 border-l">
            <ZoomBadge zoom={zoomB} />
            <Zoomable expandable zoom={zoomB} data-place="pair" data-col="b" className="h-full">
              {ordered.map((row) => keep(row.index * 2 + 1, [...shared(row), 'b'], () => <div key={row.index} data-pos="" data-pair={row.index} className={cn('py-4 pr-10 pl-6', LAZY)}>{translation(row)}</div>))}
              <div className="h-24" />
            </Zoomable>
          </div>
        </div>
      )}
    </div>
  )
}
