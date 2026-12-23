/** 右侧面板：研究和修改是两个互不相干的 Agent；批注和它们共用同一份内容。 */
import { useState, type ComponentProps } from 'react'
import { Check, Copy, RotateCcw } from 'lucide-react'
import { toast } from 'sonner'
import { AskBubble } from '@/components/ask-bubble'
import { ChatPanel, resetChat, useChatState } from '@/components/chat-panel'
import { MarksPanel, marksMarkdown } from '@/components/marks-panel'
import { Button } from '@/components/ui/button'
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs'
import type { Mark } from '@shared/marks'
import type { ChatMode } from '@shared/types'
import { copyText } from '@/lib/copy'
import { useMarks, type Draft } from '@/lib/marks'
import { setPanelTab, usePanelTab, type PanelTab } from '@/lib/panel'

type Props = Omit<ComponentProps<typeof ChatPanel>, 'mode'> & { draftOf(side: Mark['side']): Draft; onMark(mark: Mark): void; onNote(mark: Mark): void; onSource(quote: string): void }

export function SidePanel({ onMark, onNote, onSource, draftOf, ...chat }: Props) {
  const tab = usePanelTab()
  const { docId, questionCount = 0 } = chat
  return (
    <aside className="bg-background flex h-full w-full min-w-0 flex-col" aria-label="右侧面板">
      <div className="flex h-10 shrink-0 items-center justify-between gap-1 border-b pr-2 pl-2 select-none">
        <Tabs value={tab} onValueChange={(v) => setPanelTab(v as PanelTab)}>
          <TabsList variant="line" className="gap-0 p-0 group-data-[orientation=horizontal]/tabs:h-10">
            {([['ask', '研究'], ['edit', '修改'], ['marks', '批注']] as const).map(([value, label]) => (
              <TabsTrigger key={value} value={value} className="flex-none px-2 group-data-[orientation=horizontal]/tabs:after:-bottom-px group-data-[orientation=horizontal]/tabs:after:inset-x-2">
                {label}
                {value === 'edit' && questionCount > 0 && tab !== 'edit' && <span className="bg-signal absolute top-2.5 right-0.5 size-1.5 rounded-full" />}
              </TabsTrigger>
            ))}
          </TabsList>
        </Tabs>
        {tab === 'marks' ? <MarkActions docId={docId} /> : <NewChat key={tab + docId} docId={docId} mode={tab} />}
      </div>
      {tab === 'marks' ? <MarksPanel key={docId} docId={docId} draftOf={draftOf} onOpen={onMark} onNote={onNote} onQuote={onSource} />
        : <ChatPanel key={tab + docId} mode={tab} {...chat} inputPlaceholder={tab === 'edit' ? chat.inputPlaceholder : undefined} />}
    </aside>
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
