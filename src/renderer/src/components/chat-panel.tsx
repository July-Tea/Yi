import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { Check, Loader2, RotateCcw, Send, Square, X } from 'lucide-react'
import { toast } from 'sonner'
import type { ChatEvent, ImageEdit, Preference, ReviewQuestion, StoredChatMessage } from '@shared/types'
import { assetUrl, bumpAssets } from '@/lib/asset-version'
import { paragraphDiff } from '@shared/diff'
import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'
import { cn } from '@/lib/utils'

/* ── 对话状态放在模块里：关掉面板、切换文档都不会丢，请求也不会因此中断 ── */

/** base / after 只在本次运行里有；重启后恢复的提议只剩状态 */
interface Proposal { base?: string; after?: string; state: 'pending' | 'applied' | 'discarded' | 'expired' }
interface Msg {
  role: 'user' | 'agent'
  text: string
  quote?: string
  remembered?: { preference: Preference; removed?: boolean }[]
  images?: { edit: ImageEdit; restored?: boolean }[]
  proposal?: Proposal
  error?: string
  live?: boolean
}
interface ChatState { msgs: Msg[]; busy: boolean; doing: string; loaded: boolean }

const EMPTY: ChatState = { msgs: [], busy: false, doing: '', loaded: false }
const chats = new Map<string, ChatState>()
const listeners = new Set<() => void>()
const read = (id: string) => chats.get(id) ?? EMPTY
const update = (id: string, fn: (s: ChatState) => ChatState) => {
  chats.set(id, fn(read(id)))
  listeners.forEach((l) => l())
  saveSoon(id)
}

/* 对话记录落盘：没处理完的消息不存；还没处理的提议重启后已无意义，存成「已过期」 */
const saveTimers = new Map<string, number>()
const toStored = (msgs: Msg[]): StoredChatMessage[] =>
  msgs
    .filter((m) => !m.live)
    .map((m) => ({
      role: m.role, text: m.text, quote: m.quote, remembered: m.remembered, images: m.images, error: m.error,
      proposal: m.proposal ? { state: m.proposal.state === 'pending' ? 'expired' : m.proposal.state } : undefined
    }))
function saveSoon(id: string) {
  const s = read(id)
  if (!s.loaded || s.busy) return
  window.clearTimeout(saveTimers.get(id))
  saveTimers.set(id, window.setTimeout(() => void window.yi.chat.save(id, toStored(read(id).msgs)).catch(() => {}), 400))
}

const loading = new Set<string>()
/** 第一次打开某篇文档的对话时，读回上次的记录。 */
function ensureLoaded(id: string) {
  if (read(id).loaded || loading.has(id)) return
  loading.add(id)
  void window.yi.chat.history(id).catch(() => [] as StoredChatMessage[]).then((stored) => {
    loading.delete(id)
    chats.set(id, { ...read(id), msgs: [...stored.map((m): Msg => ({ ...m, proposal: m.proposal && { state: m.proposal.state } })), ...read(id).msgs], loaded: true })
    listeners.forEach((l) => l())
  })
}
const subscribe = (l: () => void) => (listeners.add(l), () => void listeners.delete(l))
const lastAgent = (s: ChatState, fn: (m: Msg) => Msg): ChatState => {
  const i = s.msgs.length - 1
  return i >= 0 && s.msgs[i].live ? { ...s, msgs: [...s.msgs.slice(0, i), fn(s.msgs[i])] } : s
}

let wired = false
function wire() {
  if (wired) return
  wired = true
  window.yi.chat.onEvent((e: ChatEvent) =>
    update(e.id, (s) => {
      if (e.type === 'step') return { ...s, doing: e.doing }
      if (e.type === 'text') return lastAgent(s, (m) => ({ ...m, text: m.text + e.delta }))
      if (e.type === 'image') {
        bumpAssets(e.id) // 文档里这张图要重新加载
        return lastAgent(s, (m) => ({ ...m, images: [...(m.images ?? []), { edit: e.edit }] }))
      }
      return lastAgent(s, (m) => ({ ...m, remembered: [...(m.remembered ?? []), { preference: e.preference }] }))
    })
  )
}

async function send(id: string, text: string, message: string, selection?: string) {
  wire()
  update(id, (s) => ({ ...s, msgs: [...s.msgs, { role: 'user', text: message, quote: selection }, { role: 'agent', text: '', live: true }], busy: true, doing: '思考中' }))
  try {
    const r = await window.yi.chat.send(id, { text, selection, message })
    update(id, (s) => ({
      ...lastAgent(s, (m) => ({
        ...m,
        live: false,
        text: m.text.trim() ? r.reply || m.text : r.reply || (r.proposal ? '改好了，请看下面的改动。' : r.stopped ?? ''),
        proposal: r.proposal ? { base: text, after: r.proposal, state: 'pending' } : undefined,
        error: r.stopped && r.stopped !== '已停止' ? r.stopped : undefined
      })),
      busy: false,
      doing: ''
    }))
  } catch (e) {
    const error = (e instanceof Error ? e.message : String(e)).replace(/^Error invoking remote method '[^']+': (Error: )?/, '')
    update(id, (s) => ({ ...lastAgent(s, (m) => ({ ...m, live: false, error })), busy: false, doing: '' }))
  }
}

const setMsg = (id: string, index: number, fn: (m: Msg) => Msg) =>
  update(id, (s) => ({ ...s, msgs: s.msgs.map((m, i) => (i === index ? fn(m) : m)) }))

/* ── 界面 ── */

const clip = (s: string, n = 200) => (s.length > n ? s.slice(0, n) + '…' : s).replace(/\n+/g, ' ⏎ ')

function ProposalCard({ p, onApply, onDiscard }: { p: Proposal; onApply(): void; onDiscard(): void }) {
  const diff = useMemo(() => (p.base !== undefined && p.after !== undefined ? paragraphDiff(p.base, p.after) : { removed: [], added: [] }), [p.base, p.after])
  if (p.base === undefined) return <p className="text-muted-foreground mt-2 text-xs">{p.state === 'applied' ? '改动已采纳' : p.state === 'discarded' ? '改动已放弃' : '改动已过期（重启后无法再采纳）'}</p>
  const [open, setOpen] = useState(false)
  return (
    <div className="bg-muted/40 mt-2 rounded-lg border p-2.5 text-xs">
      <div className="flex items-center justify-between gap-2">
        <button className="text-muted-foreground hover:text-foreground text-left" onClick={() => setOpen((o) => !o)}>
          {diff.removed.length || diff.added.length ? `删除 ${diff.removed.length} 段 · 新增或改动 ${diff.added.length} 段` : '只调整了段落顺序或空白'}
          <span className="ml-1 opacity-60">{open ? '收起' : '查看'}</span>
        </button>
        {p.state === 'pending' ? (
          <div className="flex gap-1.5">
            <Button size="sm" className="h-6 px-2 text-xs" onClick={onApply}>采纳</Button>
            <Button size="sm" variant="ghost" className="h-6 px-2 text-xs" onClick={onDiscard}>放弃</Button>
          </div>
        ) : (
          <span className="text-muted-foreground flex items-center gap-1">{p.state === 'applied' ? <><Check className="size-3" />已采纳</> : '已放弃'}</span>
        )}
      </div>
      {open && (
        <div className="mt-2 grid max-h-64 gap-1.5 overflow-auto">
          {diff.removed.map((t, i) => <p key={'r' + i} className="rounded bg-red-500/10 px-2 py-1 break-words whitespace-pre-wrap text-red-700 line-through decoration-red-700/40 dark:text-red-300">{t}</p>)}
          {diff.added.map((t, i) => <p key={'a' + i} className="rounded bg-green-500/10 px-2 py-1 break-words whitespace-pre-wrap text-green-800 dark:text-green-300">{t}</p>)}
        </div>
      )}
    </div>
  )
}

/** 复核时 Agent 拿不准、保持原样的地方：点一条就把它带进输入框，由用户拿主意。 */
function Questions({ list, onPick, onDismiss }: { list: ReviewQuestion[]; onPick(q: ReviewQuestion): void; onDismiss(index?: number): void }) {
  return (
    <div className="bg-muted/40 mb-3 rounded-lg border p-2.5 text-xs">
      <div className="mb-1.5 flex items-center justify-between">
        <span className="font-medium">复核时有 {list.length} 处拿不准，已保持原样</span>
        <button className="text-muted-foreground hover:text-foreground" onClick={() => onDismiss()}>全部忽略</button>
      </div>
      <ul className="grid gap-1">
        {list.map((q, i) => (
          <li key={q.where} className="hover:bg-accent group flex items-start gap-1.5 rounded px-1.5 py-1">
            <button className="min-w-0 flex-1 text-left" onClick={() => onPick(q)}>
              <span className="text-muted-foreground block truncate">「{q.where}」</span>
              <span className="break-words">{q.question}</span>
            </button>
            <button aria-label="忽略这一条" className="text-muted-foreground hover:text-foreground shrink-0 opacity-0 group-hover:opacity-100" onClick={() => onDismiss(i)}><X className="size-3" /></button>
          </li>
        ))}
      </ul>
    </div>
  )
}

export function ChatPanel({ docId, text, questionCount, onApply, onQuestions, onClose }: { docId: string; text: string | null; questionCount?: number; onApply(base: string, after: string): boolean; onQuestions(n: number): void; onClose(): void }) {
  const state = useSyncExternalStore(subscribe, () => read(docId))
  const [input, setInput] = useState('')
  const [picked, setPicked] = useState('')
  const panel = useRef<HTMLDivElement>(null)
  const scroller = useRef<HTMLDivElement>(null)
  const input$ = useRef<HTMLTextAreaElement>(null)
  useEffect(() => ensureLoaded(docId), [docId])
  // 用户相对复核结果手改了几处（稿子停下 1.2 秒后再查，免得每个键都发一次）
  const [edits, setEdits] = useState(0)
  const [learning, setLearning] = useState(false)
  useEffect(() => {
    if (text === null) return
    let live = true
    const t = window.setTimeout(() => void window.yi.chat.changes(docId, text).then((n) => live && setEdits(n)).catch(() => {}), 1200)
    return () => { live = false; window.clearTimeout(t) }
  }, [docId, text])
  const learn = async () => {
    if (text === null) return
    setLearning(true)
    try {
      const r = await window.yi.chat.learn(docId, text)
      update(docId, (s) => ({
        ...s,
        msgs: [...s.msgs, { role: 'agent', text: r.learned.length ? `看了你手改的 ${r.changes} 处，从中学到 ${r.learned.length} 条偏好，以后复核会照做：` : `看了你手改的 ${r.changes} 处，都像是针对这篇的具体修正，没有记下偏好。`, remembered: r.learned.map((preference) => ({ preference })) }]
      }))
      setEdits(0)
    } catch (e) {
      const error = (e instanceof Error ? e.message : String(e)).replace(/^Error invoking remote method '[^']+': (Error: )?/, '')
      update(docId, (s) => ({ ...s, msgs: [...s.msgs, { role: 'agent', text: '', error }] }))
    } finally {
      setLearning(false)
    }
  }
  const [questions, setQuestions] = useState<ReviewQuestion[]>([])
  // 复核结束（数量变了）或换文档时重新读
  useEffect(() => {
    let live = true
    void window.yi.chat.questions(docId).then((q) => live && setQuestions(q)).catch(() => {})
    return () => { live = false }
  }, [docId, questionCount])
  const dismiss = (index?: number) => void window.yi.chat.dismissQuestion(docId, index).then((q) => { setQuestions(q); onQuestions(q.length) })

  // 记住最近一次在面板之外选中的内容；点进输入框后选区会消失，所以得先存下来
  useEffect(() => {
    const check = () => {
      const el = document.activeElement
      let t = ''
      if (el instanceof HTMLTextAreaElement && !panel.current?.contains(el)) t = el.value.slice(el.selectionStart, el.selectionEnd)
      else {
        const sel = window.getSelection()
        if (sel && !sel.isCollapsed && sel.anchorNode && !panel.current?.contains(sel.anchorNode)) t = sel.toString()
      }
      if (t.trim()) setPicked(t.trim())
    }
    for (const ev of ['selectionchange', 'mouseup', 'keyup']) document.addEventListener(ev, check)
    return () => { for (const ev of ['selectionchange', 'mouseup', 'keyup']) document.removeEventListener(ev, check) }
  }, [])
  useEffect(() => setPicked(''), [docId])
  useEffect(() => { scroller.current?.scrollTo({ top: scroller.current.scrollHeight }) }, [state.msgs, state.doing])

  const submit = () => {
    const message = input.trim()
    if (!message || state.busy || text === null) return
    setInput('')
    void send(docId, text, message, picked || undefined)
    setPicked('')
  }

  return (
    <aside ref={panel} className="bg-background flex h-full w-[22rem] shrink-0 flex-col border-l" aria-label="Agent 对话">
      <div className="flex h-10 shrink-0 items-center justify-between border-b px-3 select-none">
        <span className="text-sm font-medium">Agent</span>
        <div className="flex items-center gap-0.5">
          <Button variant="ghost" size="icon" className="size-7" title="新对话" aria-label="新对话" disabled={state.busy || !state.msgs.length} onClick={() => { chats.set(docId, { ...EMPTY, loaded: true }); listeners.forEach((l) => l()); void window.yi.chat.reset(docId) }}><RotateCcw className="size-3.5" /></Button>
          <Button variant="ghost" size="icon" className="size-7" title="收起" aria-label="收起" onClick={onClose}><X className="size-4" /></Button>
        </div>
      </div>
      <div ref={scroller} className="min-h-0 flex-1 overflow-auto px-3 py-3">
        {edits > 0 && (
          <div className="bg-muted/40 mb-3 flex items-center justify-between gap-2 rounded-lg border p-2.5 text-xs">
            <span>你相对复核结果手改了 {edits} 处，要让 Agent 从中学习偏好吗？</span>
            <Button size="sm" variant="outline" className="h-6 shrink-0 px-2 text-xs" disabled={learning || state.busy} onClick={() => void learn()}>
              {learning ? <><Loader2 className="size-3 animate-spin" />学习中</> : '学习'}
            </Button>
          </div>
        )}
        {questions.length > 0 && (
          <Questions list={questions} onDismiss={dismiss} onPick={(q) => { setInput(`关于「${q.where}」（${q.question}）：`); input$.current?.focus() }} />
        )}
        {!state.msgs.length && !questions.length && !edits && (
          <div className="text-muted-foreground grid gap-2 pt-6 text-xs leading-relaxed">
            <p>告诉我想怎么改这篇稿子，比如「把第三节的公式说明拆出来」。</p>
            <p>选中一段文字再提问，我会针对它。</p>
            <p>说「以后都……」之类的长期要求时，我会自动记住，下次复核也会遵守。记下的内容可以在设置的「偏好」里查看和删除。</p>
          </div>
        )}
        <div className="grid gap-3">
          {state.msgs.map((m, i) => (
            <div key={i} className={cn('flex flex-col', m.role === 'user' ? 'items-end' : 'items-start')}>
              {m.quote && <p className="text-muted-foreground mb-1 max-w-full rounded border-l-2 pl-2 text-xs break-words">{clip(m.quote, 80)}</p>}
              {(m.text || m.live) && (
                <div className={cn('max-w-full rounded-2xl px-3 py-2 text-sm leading-relaxed break-words whitespace-pre-wrap', m.role === 'user' ? 'bg-primary text-primary-foreground' : 'bg-muted')}>
                  {m.text || <span className="text-muted-foreground flex items-center gap-1.5 text-xs"><Loader2 className="size-3 animate-spin" />{state.doing}</span>}
                </div>
              )}
              {m.live && m.text && <span className="text-muted-foreground mt-1 flex items-center gap-1 text-xs"><Loader2 className="size-3 animate-spin" />{state.doing}</span>}
              {m.remembered?.map(({ preference, removed }) => (
                <div key={preference.id} className="text-muted-foreground mt-1.5 flex max-w-full items-start gap-1.5 rounded-lg border border-dashed px-2 py-1 text-xs">
                  <span className={cn('min-w-0 break-words', removed && 'line-through')}>{removed ? '已删除偏好：' : '已记住：'}{preference.text}</span>
                  {!removed && (
                    <button className="hover:text-foreground shrink-0 underline" onClick={() => void window.yi.memory.remove(preference.id).then(() => setMsg(docId, i, (x) => ({ ...x, remembered: x.remembered?.map((r) => (r.preference.id === preference.id ? { ...r, removed: true } : r)) })))}>撤销</button>
                  )}
                </div>
              ))}
              {m.images?.map(({ edit, restored }, k) => (
                <div key={k} className="bg-muted/40 mt-1.5 flex max-w-full items-center gap-2.5 rounded-lg border p-2 text-xs">
                  <img src={assetUrl(docId, edit.file)} alt="" className="bg-background h-14 w-14 shrink-0 rounded object-contain" draggable={false} />
                  <div className="min-w-0 flex-1">
                    <p className="truncate font-medium">{edit.file}</p>
                    <p className="text-muted-foreground break-words">{restored ? '已还原' : edit.action}：{edit.beforeWidth}×{edit.beforeHeight} → {edit.width}×{edit.height}</p>
                  </div>
                  {!restored && (
                    <Button size="sm" variant="outline" className="h-6 shrink-0 px-2 text-xs" onClick={() => void window.yi.images.restore(docId, edit.backup).then(() => { bumpAssets(docId); setMsg(docId, i, (x) => ({ ...x, images: x.images?.map((y, n) => (n === k ? { ...y, restored: true } : y)) })) }, (e) => toast.error(e instanceof Error ? e.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') : String(e)))}>还原</Button>
                  )}
                </div>
              ))}
              {m.proposal && (
                <ProposalCard
                  p={m.proposal}
                  onApply={() => {
                    const { base, after } = m.proposal!
                    if (!onApply(base!, after!)) return void toast.error('稿子在这之后被改动过，直接采纳会覆盖你的修改。请让 Agent 重新改一次。')
                    void window.yi.chat.adopt(docId, base!, after!)
                    setMsg(docId, i, (x) => ({ ...x, proposal: { ...x.proposal!, state: 'applied' } }))
                  }}
                  onDiscard={() => setMsg(docId, i, (x) => ({ ...x, proposal: { ...x.proposal!, state: 'discarded' } }))}
                />
              )}
              {m.error && <p className="text-destructive mt-1 text-xs break-words">{m.error}</p>}
            </div>
          ))}
        </div>
      </div>
      <div className="shrink-0 border-t p-3">
        {picked && (
          <div className="text-muted-foreground mb-2 flex items-center gap-1.5 rounded border-l-2 pl-2 text-xs">
            <span className="min-w-0 flex-1 truncate">引用选中内容：{clip(picked, 40)}</span>
            <button aria-label="取消引用" className="hover:text-foreground shrink-0" onClick={() => setPicked('')}><X className="size-3" /></button>
          </div>
        )}
        <div className="flex items-end gap-2">
          <Textarea
            ref={input$}
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => {
              // 输入法选词时的回车不算发送
              if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); submit() }
            }}
            placeholder="让 Agent 改点什么…（回车发送，Shift+回车换行）"
            className="max-h-40 min-h-9 resize-none py-1.5 text-sm"
            rows={1}
          />
          {state.busy ? (
            <Button size="icon" variant="outline" className="size-9 shrink-0" aria-label="停止" onClick={() => void window.yi.chat.cancel(docId)}><Square className="size-3.5" /></Button>
          ) : (
            <Button size="icon" className="size-9 shrink-0" aria-label="发送" disabled={!input.trim() || text === null} onClick={submit}><Send className="size-4" /></Button>
          )}
        </div>
      </div>
    </aside>
  )
}
