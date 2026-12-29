/** 右侧栏：笔记、提问、批注，和收成一支铅笔的「修改」（只在提问那一页露面）。把页签或铅笔拖到半边就分成两栏，拖到另一栏就并回去。 */
import { useEffect, useRef, useState, type ComponentProps, type CSSProperties, type DragEvent } from 'react'
import { Check, ChevronLeft, Copy, Minimize2, Pencil, RotateCcw } from 'lucide-react'
import { toast } from 'sonner'
import { AskBubble } from '@/components/ask-bubble'
import { ChatPanel, resetChat, useChatState, useEditWaiting } from '@/components/chat-panel'
import { MarksPanel, marksMarkdown } from '@/components/marks-panel'
import { NotePage, type NotePageProps } from '@/components/note-page'
import { Button } from '@/components/ui/button'
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { paneOf, seenIn, shownIn, TABS, type Drop, type Tab } from '@shared/dock'
import type { Mark } from '@shared/marks'
import type { ChatMode } from '@shared/types'
import { copyText } from '@/lib/copy'
import { useMarks, type Draft } from '@/lib/marks'
import { hideEdit, moveTab, selectTab, setRatio, useDock } from '@/lib/panel'
import { cn } from '@/lib/utils'

const NAMES: Record<Tab, string> = { note: '笔记', ask: '提问', edit: '修改', marks: '批注' }
const ALL: Tab[] = [...TABS, 'edit']
const DRAG = 'application/x-yi-tab'
/** 分屏时一栏最窄、最矮 */
const LEAST = { row: 218, column: 160 }

type Props = Omit<ComponentProps<typeof ChatPanel>, 'mode' | 'quote' | 'onTake'> & {
  quote: { text: string; to: ChatMode } | null
  note: Omit<NotePageProps, 'docId' | 'file' | 'text' | 'translated' | 'actions'>
  draftOf(side: Mark['side']): Draft
  onMark(mark: Mark): void
  onNote(mark: Mark): void
  onSource(quote: string): void
  /** 把「提问」的一段回答带进「修改」 */
  onTake(text: string): void
}

export function DockPanel({ quote, note, onMark, onNote, onSource, draftOf, onTake, ...chat }: Props) {
  const dock = useDock()
  const { docId } = chat
  const split = dock.panes.length > 1
  const root = useRef<HTMLElement>(null)
  const [slots, setSlots] = useState<(HTMLElement | null)[]>([null, null])
  const [dragging, setDragging] = useState<Tab | null>(null)
  const [over, setOver] = useState<Drop | null>(null)
  // 按下页签就会切过去；拖走以后，原来那一栏应当还是刚才在看的那一页
  const before = useRef<Tab | null>(null)
  // 笔记看过一次就留着：切走再回来，光标、撤销记录和读到的地方都还在
  const noteSeen = useRef(false)
  if (shownIn(dock, 'note')) noteSeen.current = true
  useEffect(() => {
    if (!dragging) return
    const end = () => { setDragging(null); setOver(null) }
    window.addEventListener('dragend', end)
    window.addEventListener('drop', end)
    return () => { window.removeEventListener('dragend', end); window.removeEventListener('drop', end) }
  }, [dragging])

  const drag = (tab: Tab, seen: Tab) => ({
    draggable: true,
    onPointerDownCapture: () => { before.current = seen },
    onDragStart: (e: DragEvent) => { e.dataTransfer.setData(DRAG, tab); e.dataTransfer.effectAllowed = 'move'; requestAnimationFrame(() => setDragging(tab)) }
  })

  /** 第几栏占哪一块（百分比） */
  const box = (i: number) => {
    const from = split && i ? dock.ratio : 0
    const size = !split ? 1 : i ? 1 - dock.ratio : dock.ratio
    return dock.split === 'row' ? { left: from, top: 0, width: size, height: 1 } : { left: 0, top: from, width: 1, height: size }
  }
  const pct = (n: number) => `${n * 100}%`
  const place = (i: number, head = 0): CSSProperties => {
    const b = box(i)
    return { left: pct(b.left), top: `calc(${pct(b.top)} + ${head}px)`, width: pct(b.width), height: `calc(${pct(b.height)} - ${head}px)` }
  }
  const line = (i: number) => cn(split && i === 1 && (dock.split === 'row' ? 'border-l' : 'border-t'))

  const zone = (e: DragEvent, i: number): Drop => {
    if (split) return i
    const r = e.currentTarget.getBoundingClientRect()
    return (e.clientY - r.top) / r.height > 0.65 ? 'bottom' : e.clientX < r.left + r.width / 2 ? 'left' : 'right'
  }
  const resize = (e: React.PointerEvent) => {
    e.preventDefault()
    const r = root.current!.getBoundingClientRect()
    const row = dock.split === 'row'
    const total = row ? r.width : r.height
    const move = (ev: PointerEvent) => {
      const least = Math.min(0.5, LEAST[dock.split] / total)
      setRatio(Math.min(1 - least, Math.max(least, ((row ? ev.clientX - r.left : ev.clientY - r.top)) / total)))
    }
    const up = () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up) }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
  }

  return (
    <aside ref={root} className="bg-background relative h-full w-full min-w-0 overflow-clip" aria-label="右侧面板">
      {dock.panes.map((pane, i) => {
        const seen = seenIn(pane)
        return (
        <div key={i} data-pane={i} className={cn('absolute', line(i))} style={{ ...place(i), height: 40 }}>
          <div className="flex h-10 items-center justify-between gap-1 border-b pr-2 pl-2 select-none">
            {pane.edit ? (
              <div className="flex min-w-0 items-center gap-0.5">
                <Button size="icon" variant="ghost" className="text-muted-foreground size-7" aria-label="收起修改" onClick={hideEdit}><ChevronLeft className="size-4" /></Button>
                <h2 {...drag('edit', 'edit')} className="px-1 text-sm font-medium">{NAMES.edit}</h2>
              </div>
            ) : <Tabs value={seen} onValueChange={(v) => selectTab(v as Tab)} className="min-w-0">
              <TabsList variant="line" data-no-scrollbar="" className="max-w-full justify-start gap-0 overflow-x-auto overflow-y-hidden p-0 group-data-[orientation=horizontal]/tabs:h-10">
                {pane.tabs.map((t) => (
                  <TabsTrigger
                    key={t} value={t} {...drag(t, seen)}
                    className="flex-none px-2 group-data-[orientation=horizontal]/tabs:after:-bottom-px group-data-[orientation=horizontal]/tabs:after:inset-x-2">
                    {NAMES[t]}
                  </TabsTrigger>
                ))}
              </TabsList>
            </Tabs>}
            <div className="flex shrink-0 items-center gap-0.5">
              <div ref={(el) => { if (el && slots[i] !== el) setSlots((s) => s.map((x, k) => (k === i ? el : x))) }} className="contents" />
              {seen === 'marks' ? <MarkActions docId={docId} /> : seen !== 'note' && <NewChat key={seen + docId} docId={docId} mode={seen} />}
              {note.full && !shownIn(dock, 'note') && i === dock.panes.length - 1 && <Button size="icon" variant="ghost" className="size-7" aria-label="和论文并排" onClick={() => note.onFull(false)}><Minimize2 className="size-3.5" /></Button>}
              {seen === 'ask' && !shownIn(dock, 'edit') && <EditPencil docId={docId} file={chat.file} {...drag('edit', seen)} />}
            </div>
          </div>
        </div>
        )
      })}
      {ALL.map((tab) => {
        const i = paneOf(dock, tab)
        if (i < 0) return null
        const shown = seenIn(dock.panes[i]) === tab
        if (!shown && !(tab === 'note' && noteSeen.current)) return null
        return (
          <div key={tab} data-tab-body={tab} inert={!shown} className={cn('absolute flex min-h-0 flex-col overflow-clip', line(i), !shown && 'invisible')} style={place(i, 40)}>
            {tab === 'note' ? <NotePage docId={docId} file={chat.file} text={chat.text} translated={chat.translated} actions={shown ? slots[i] : null} {...note} />
              : tab === 'marks' ? <MarksPanel key={docId} docId={docId} draftOf={draftOf} onOpen={onMark} onNote={onNote} onQuote={onSource} />
              : <ChatPanel key={tab + docId} mode={tab} {...chat} onTake={tab === 'ask' ? onTake : undefined} quote={quote?.to === tab ? quote.text : null} />}
          </div>
        )
      })}
      {split && (
        <div
          role="separator" aria-label="调整分屏" aria-orientation={dock.split === 'row' ? 'vertical' : 'horizontal'} onPointerDown={resize}
          className={cn('hover:bg-muted-foreground active:bg-muted-foreground absolute z-30', dock.split === 'row' ? 'inset-y-0 w-1 -translate-x-1/2 cursor-col-resize' : 'inset-x-0 h-1 -translate-y-1/2 cursor-row-resize')}
          style={dock.split === 'row' ? { left: pct(dock.ratio) } : { top: pct(dock.ratio) }}
        />
      )}
      {dragging && dock.panes.map((_, i) => {
        const from = paneOf(dock, dragging)
        if (split && i === from) return null
        const half: Record<string, string> = { left: 'inset-y-0 left-0 w-1/2', right: 'inset-y-0 right-0 w-1/2', bottom: 'inset-x-0 bottom-0 h-1/2' }
        return (
          <div
            key={i} data-drop={i} className="absolute z-40" style={place(i)}
            onDragOver={(e) => { e.preventDefault(); e.stopPropagation(); setOver(zone(e, i)) }}
            onDragLeave={() => setOver(null)}
            onDrop={(e) => { e.preventDefault(); e.stopPropagation(); const tab = e.dataTransfer.getData(DRAG) as Tab; if (ALL.includes(tab)) { const to = zone(e, i); if (tab !== 'edit' && before.current && before.current !== tab && paneOf(dock, before.current) === paneOf(dock, tab)) selectTab(before.current); moveTab(tab, to) } setDragging(null); setOver(null) }}
          >
            {over !== null && (split ? over === i : true) && <div className={cn('border-signal bg-signal/10 text-signal pointer-events-none absolute flex items-center justify-center border-2 border-dashed text-sm font-medium', typeof over === 'number' ? 'inset-0' : half[over])}>{typeof over === 'number' ? '并到这一栏' : over === 'bottom' ? '放到下面' : over === 'left' ? '放到左边' : '放到右边'}</div>}
          </div>
        )
      })}
    </aside>
  )
}

/** 「修改」收着时的样子；有改动等着采纳，就亮一个点 */
function EditPencil({ docId, file, ...drag }: { docId: string; file: string } & Pick<ComponentProps<'button'>, 'draggable' | 'onPointerDownCapture' | 'onDragStart'>) {
  const waiting = useEditWaiting(docId, file)
  return (
    <Button size="icon" variant="ghost" className="relative size-7" aria-label={waiting ? '修改，有改动等你采纳' : '修改'} title="修改" onClick={() => selectTab('edit')} {...drag}>
      <Pencil className="size-3.5" />
      {waiting && <span data-waiting="" className="bg-signal ring-background absolute top-1 right-1 size-1.5 rounded-full ring-2" />}
    </Button>
  )
}

/** 新对话：现在这段会删掉、找不回来，先问一句。 */
function NewChat({ docId, mode }: { docId: string; mode: ChatMode }) {
  const state = useChatState(docId, mode)
  const [asking, setAsking] = useState(false)
  const off = state.busy || !state.msgs.length
  const pending = state.msgs.some((m) => m.proposal?.state === 'pending')
  return (
    <AskBubble
      open={asking && !off} onOpenChange={setAsking} title="开始新对话？" action="删掉并新开" onConfirm={() => resetChat(docId, mode)}
      trigger={<Button variant="ghost" size="icon" className="data-[state=open]:bg-accent size-7" aria-label="新对话" disabled={off}><RotateCcw className="size-3.5" /></Button>}
    >
      现在这段对话会删掉，找不回来。{pending && '还没采纳的改动也会丢掉。'}{state.work && `没做完的${state.work.goal ? '目标' : '任务'}也会清掉。`}{mode === 'ask' ? '笔记和批注不受影响。' : '稿子不受影响。'}
    </AskBubble>
  )
}

function CopyButton({ docId, label, text }: { docId: string; label: string; text(): string }) {
  const [done, setDone] = useState(false)
  return <Button variant="ghost" size="icon" className="size-7" aria-label={label} onClick={() => void copyText(docId, text()).then(() => { setDone(true); window.setTimeout(() => setDone(false), 1600) }, () => toast.error('复制失败'))}>{done ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}</Button>
}

function MarkActions({ docId }: { docId: string }) {
  const marks = useMarks(docId)
  return marks.length ? <CopyButton docId={docId} label="复制全部批注" text={() => marksMarkdown(marks)} /> : null
}
