import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { Check, ChevronRight, FilePenLine, Loader2, RotateCcw, Send, Square, X } from 'lucide-react'
import { toast } from 'sonner'
import type { ChatActivity, ChatEvent, ChatReplyPart, ImageEdit, Preference, ReviewQuestion, StoredChatMessage } from '@shared/types'
import { RunActivity } from '@/components/run-activity'
import { Markdown } from '@/components/markdown'
import { assetUrl, bumpAssets } from '@/lib/asset-version'
import { pairChanges, paragraphDiff } from '@shared/diff'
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
  activity?: ChatActivity[]
  parts?: ChatReplyPart[]
  stopped?: boolean
}
/** 出了什么错：一行标题，下面是服务商返回的原话，可以选中复制。 */
function ErrorNote({ text }: { text: string }) {
  const [, title, reason] = /^(模型接口出错)：([\s\S]+)$/.exec(text) ?? [null, '没有完成', text]
  return (
    <div role="alert" className="border-destructive/60 mt-1.5 ml-1 w-full max-w-full border-l-2 pl-2.5 text-xs leading-relaxed">
      <p className="text-destructive font-medium">{title}</p>
      <p className="text-foreground break-words select-text">{reason}</p>
    </div>
  )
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
      role: m.role, text: m.text, quote: m.quote, remembered: m.remembered, images: m.images, error: m.error, activity: m.activity, parts: m.parts, stopped: m.stopped,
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

function appendReply(parts: ChatReplyPart[], delta: string): ChatReplyPart[] {
  const last = parts.at(-1)
  if (last?.type === 'text') return [...parts.slice(0, -1), { type: 'text', text: last.text + delta }]
  return delta.trim() ? [...parts, { type: 'text', text: delta }] : parts
}

function recordActivity(parts: ChatReplyPart[], activity: ChatActivity): ChatReplyPart[] {
  if (activity.status !== 'running') {
    return parts.map((part) => part.type === 'activity' && part.steps.some((step) => step.key === activity.key)
      ? { ...part, steps: part.steps.map((step) => step.key === activity.key ? activity : step) }
      : part)
  }
  const last = parts.at(-1)
  if (last?.type === 'activity') return [...parts.slice(0, -1), { type: 'activity', steps: [...last.steps, activity] }]
  return [...parts, { type: 'activity', steps: [activity] }]
}

let wired = false
function wire() {
  if (wired) return
  wired = true
  window.yi.chat.onEvent((e: ChatEvent) =>
    update(e.id, (s) => {
      if (e.type === 'step') return { ...s, doing: e.doing }
      if (e.type === 'activity') return lastAgent(s, (m) => ({ ...m, parts: recordActivity(m.parts ?? [], e.activity) }))
      if (e.type === 'text') return lastAgent(s, (m) => ({ ...m, parts: appendReply(m.parts ?? [], e.delta) }))
      if (e.type === 'image') {
        bumpAssets(e.id) // 文档里这张图要重新加载
        return lastAgent(s, (m) => ({ ...m, images: [...(m.images ?? []), { edit: e.edit }] }))
      }
      return lastAgent(s, (m) => ({ ...m, remembered: [...(m.remembered ?? []), { preference: e.preference }] }))
    })
  )
}

async function send(id: string, file: string, text: string, message: string, selection?: string) {
  wire()
  update(id, (s) => ({ ...s, msgs: [...s.msgs, { role: 'user', text: message, quote: selection }, { role: 'agent', text: '', live: true }], busy: true, doing: '思考中' }))
  try {
    const r = await window.yi.chat.send(id, { file, text, selection, message })
    update(id, (s) => ({
      ...lastAgent(s, (m) => {
        let parts = m.parts ?? []
        const textParts = parts.flatMap((part) => part.type === 'text' ? [part.text.trim()] : [])
        const fallback = textParts.length ? '' : r.reply || (r.proposal ? '改好了，请看下面的改动。' : r.stopped === '已停止' ? r.stopped : '')
        if (fallback) parts = appendReply(parts, fallback)
        return {
          ...m,
          parts,
          live: false,
          stopped: r.stopped === '已停止',
          text: fallback || textParts.join('\n\n'),
          proposal: r.proposal ? { base: text, after: r.proposal, state: 'pending' } : undefined,
          error: r.stopped && r.stopped !== '已停止' ? r.stopped : undefined
        }
      }),
      busy: false,
      doing: ''
    }))
    if (read(id).loaded) await window.yi.chat.save(id, toStored(read(id).msgs)).then(() => window.yi.chat.acknowledge(id)).catch(() => {})
  } catch (e) {
    const error = (e instanceof Error ? e.message : String(e)).replace(/^Error invoking remote method '[^']+': (Error: )?/, '')
    update(id, (s) => ({ ...lastAgent(s, (m) => ({ ...m, live: false, error })), busy: false, doing: '' }))
  }
}

const setMsg = (id: string, index: number, fn: (m: Msg) => Msg) =>
  update(id, (s) => ({ ...s, msgs: s.msgs.map((m, i) => (i === index ? fn(m) : m)) }))

const restoring = new Set<string>()
async function restoreWorkflow(id: string, file: string) {
  if (restoring.has(id)) return
  restoring.add(id)
  let recovering = false
  try {
    const active = await window.yi.chat.active(id)
    if (read(id).busy) return
    if (active) {
      recovering = true
      update(id, (s) => ({ ...s, busy: true, doing: '正在恢复 Pi 任务' }))
    }
    const saved = await window.yi.chat.recovered(id)
    if (!saved || saved.request.file !== file) return
    const { request, result } = saved
    update(id, (s) => ({ ...s, busy: false, doing: '', msgs: [...s.msgs,
      { role: 'user', text: request.message, quote: request.selection },
      { role: 'agent', text: result.reply, stopped: result.stopped === '已停止', error: result.stopped === '已停止' ? undefined : result.stopped,
        proposal: result.proposal === undefined ? undefined : { base: request.text, after: result.proposal, state: 'pending' } }
    ] }))
    if (read(id).loaded) await window.yi.chat.save(id, toStored(read(id).msgs)).then(() => window.yi.chat.acknowledge(id))
  } catch {
    // 任务状态保留在文档目录，下次打开仍可读取。
  } finally {
    if (recovering && read(id).busy) update(id, (s) => ({ ...s, busy: false, doing: '' }))
    restoring.delete(id)
  }
}

/* ── 界面 ── */

const clip = (s: string, n = 200) => (s.length > n ? s.slice(0, n) + '…' : s).replace(/\n+/g, ' ⏎ ')

function DiffParagraph({ docId, text, kind, paired }: { docId: string; text: string; kind: 'before' | 'after'; paired: boolean }) {
  const removed = kind === 'before'
  const label = removed ? (paired ? '改动前' : '删除') : (paired ? '改动后' : '新增')
  return (
    <div className={cn('min-w-0 border-l-2 px-3 py-2.5', removed ? 'border-red-500/60 bg-red-500/8' : 'border-emerald-500/60 bg-emerald-500/8')}>
      <div className={cn('mb-1 flex items-center gap-1.5 text-xs font-medium', removed ? 'text-red-700 dark:text-red-300' : 'text-emerald-800 dark:text-emerald-300')}>
        <span aria-hidden>{removed ? '−' : '+'}</span>{label}
      </div>
      <Markdown docId={docId} sidebar fragment>{text}</Markdown>
    </div>
  )
}

function ProposalCard({ docId, p, onApply, onDiscard }: { docId: string; p: Proposal; onApply(): void; onDiscard(): void }) {
  const [open, setOpen] = useState(false)
  const changes = useMemo(() => p.base !== undefined && p.after !== undefined ? pairChanges(paragraphDiff(p.base, p.after)) : [], [p.base, p.after])
  if (p.base === undefined) return <p className="text-muted-foreground mt-2 text-xs">{p.state === 'applied' ? '改动已采纳' : p.state === 'discarded' ? '改动已放弃' : '改动已过期（重启后无法再采纳）'}</p>
  const added = changes.filter((change) => change.before === undefined).length
  const removed = changes.filter((change) => change.after === undefined).length
  const modified = changes.length - added - removed
  return (
    <section className="bg-card mt-2 w-full min-w-0 overflow-hidden rounded-lg border" aria-label="建议改动">
      <button type="button" className="hover:bg-muted/60 focus-visible:ring-ring flex w-full items-center gap-2.5 px-3 py-3 text-left outline-none focus-visible:ring-2 focus-visible:ring-inset" aria-expanded={open} onClick={() => setOpen((value) => !value)}>
        <FilePenLine aria-hidden className="text-muted-foreground size-4 shrink-0" />
        <span className="grid min-w-0 flex-1 gap-1">
          <span className="text-sm font-medium">{open ? '收起改动' : '查看改动'}</span>
          <span className="text-muted-foreground flex flex-wrap gap-x-2.5 gap-y-0.5 text-xs tabular-nums">
            {modified > 0 && <span>修改 {modified} 段</span>}
            {added > 0 && <span className="text-emerald-800 dark:text-emerald-300">新增 {added} 段</span>}
            {removed > 0 && <span className="text-red-700 dark:text-red-300">删除 {removed} 段</span>}
            {!changes.length && '段落顺序或空白有调整'}
          </span>
        </span>
        <ChevronRight aria-hidden className={cn('text-muted-foreground size-4 shrink-0 motion-safe:transition-transform', open && 'rotate-90')} />
      </button>
      {open && (changes.length ? (
        <ol className="grid max-h-80 gap-3 overflow-auto overscroll-contain border-t p-3" aria-label="段落改动">
          {changes.map(({ before, after }, index) => {
            const paired = before !== undefined && after !== undefined
            return (
              <li key={index} className="grid min-w-0 overflow-hidden rounded-md border">
                {before !== undefined && <DiffParagraph docId={docId} text={before} kind="before" paired={paired} />}
                {after !== undefined && <DiffParagraph docId={docId} text={after} kind="after" paired={paired} />}
              </li>
            )
          })}
        </ol>
      ) : <p className="text-muted-foreground border-t px-3 py-3 text-xs">段落文字保持原样。</p>)}
      <div className="flex items-center justify-end gap-1.5 border-t px-3 py-2">
        {p.state === 'pending' ? (
          <>
            <Button size="xs" variant="ghost" onClick={onDiscard}>放弃</Button>
            <Button size="xs" onClick={onApply}>采纳</Button>
          </>
        ) : (
          <span className="text-muted-foreground flex items-center gap-1 text-xs">{p.state === 'applied' ? <><Check className="size-3" />已采纳</> : '已放弃'}</span>
        )}
      </div>
    </section>
  )
}

/** 整理和复核都拿不准、保持原样的地方：点一条就跳到稿子里那一处，并带进输入框；点页码看原 PDF。 */
function Questions({ list, onPick, onPage, onDismiss }: { list: ReviewQuestion[]; onPick(q: ReviewQuestion): void; onPage?(q: ReviewQuestion): void; onDismiss(index?: number): void }) {
  const [picked, setPicked] = useState<string>()
  return (
    <div className="bg-muted/40 mb-3 rounded-lg border p-2.5 text-xs">
      <div className="mb-1.5 flex items-center justify-between">
        <span className="font-medium">有 {list.length} 处需要你确认</span>
        <button className="text-muted-foreground hover:text-foreground" onClick={() => onDismiss()}>全部忽略</button>
      </div>
      <ul className="-mx-1 flex max-h-72 flex-col gap-0.5 overflow-x-hidden overflow-y-auto overscroll-contain" aria-label="需要确认的地方">
        {list.map((q, i) => (
          <li key={q.where} className={cn('hover:bg-accent group flex items-start gap-1.5 rounded px-1.5 py-1.5', picked === q.where && 'bg-accent')}>
            <button className="min-w-0 flex-1 text-left" onClick={() => { setPicked(q.where); onPick(q) }}>
              <span className="block break-words">{q.question}</span>
              <span className="text-muted-foreground mt-0.5 block truncate">「{q.where}」</span>
            </button>
            {q.page && onPage && (
              <button className="text-muted-foreground hover:text-foreground bg-background shrink-0 rounded border px-1.5 leading-5 tabular-nums" onClick={() => { setPicked(q.where); onPage(q) }}>第 {q.page} 页</button>
            )}
            <button aria-label="忽略这一条" className="text-muted-foreground hover:text-foreground mt-1 shrink-0 opacity-0 group-hover:opacity-100" onClick={() => onDismiss(i)}><X className="size-3" /></button>
          </li>
        ))}
      </ul>
    </div>
  )
}

export function ChatPanel({ docId, file, text, questionCount, onLocate, onPage, onApply, onQuestions, inputPlaceholder, quote, onQuoted }: { /** 右键「引用到 Agent 对话」送来的文字；收下后调 onQuoted */ quote?: string | null; onQuoted?(): void; /** 在稿子里找到这一处 */ onLocate?(q: ReviewQuestion): void; /** 打开原 PDF 的那一页 */ onPage?(q: ReviewQuestion): void; docId: string; file: string; text: string | null; questionCount?: number; inputPlaceholder?: string; onApply(base: string, after: string): boolean; onQuestions(n: number): void }) {
  const state = useSyncExternalStore(subscribe, () => read(docId))
  const [input, setInput] = useState('')
  const [picked, setPicked] = useState('')
  const panel = useRef<HTMLDivElement>(null)
  const scroller = useRef<HTMLDivElement>(null)
  const input$ = useRef<HTMLTextAreaElement>(null)
  useEffect(() => {
    ensureLoaded(docId)
    wire()
    if (read(docId).busy) return
    void restoreWorkflow(docId, file)
  }, [docId, file])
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
  useEffect(() => {
    if (!quote) return
    setPicked(quote)
    input$.current?.focus({ preventScroll: true })
    onQuoted?.()
  }, [quote])
  useEffect(() => { scroller.current?.scrollTo({ top: scroller.current.scrollHeight }) }, [state.msgs, state.doing])

  const submit = () => {
    const message = input.trim()
    if (!message || state.busy || text === null) return
    setInput('')
    void send(docId, file, text, message, picked || undefined)
    setPicked('')
  }

  return (
    <aside ref={panel} className="bg-background flex h-full w-full min-w-0 flex-col" aria-label="Agent 对话">
      <div className="flex h-10 shrink-0 items-center justify-between border-b px-3 select-none">
        <span className="text-sm font-medium">Agent</span>
        <div className="flex items-center gap-0.5">
          <Button variant="ghost" size="icon" className="size-7" aria-label="新对话" disabled={state.busy || !state.msgs.length} onClick={() => { chats.set(docId, { ...EMPTY, loaded: true }); listeners.forEach((l) => l()); void window.yi.chat.reset(docId) }}><RotateCcw className="size-3.5" /></Button>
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
          <Questions list={questions} onDismiss={dismiss} onPage={onPage} onPick={(q) => { setInput(`关于「${q.where}」（${q.question}）：`); input$.current?.focus({ preventScroll: true }); onLocate?.(q) }} />
        )}
        {!state.msgs.length && !questions.length && !edits && (
          <p className="text-muted-foreground pt-6 text-center text-sm">告诉我怎么改这篇稿子</p>
        )}
        <div className="grid gap-3">
          {state.msgs.map((m, i) => (
            <div key={i} className={cn('flex flex-col', m.role === 'user' ? 'items-end' : 'items-start')}>
              {m.quote && <p className="text-muted-foreground mb-1 max-w-full rounded border-l-2 pl-2 text-xs break-words">{clip(m.quote, 80)}</p>}
              {m.role === 'agent' && (
                <div className="grid w-full min-w-0 gap-2">
                  {m.parts?.length ? m.parts.map((part, index, parts) => {
                    const current = index === parts.length - 1
                    return part.type === 'activity' ? (
                      <RunActivity key={index} steps={part.steps} live={current && m.live} doing={state.doing} failed={current && !!m.error} stopped={current && m.stopped} />
                    ) : (
                      <Markdown key={index} docId={docId} sidebar className="px-1">{part.text}</Markdown>
                    )
                  }) : (
                    <>
                      <RunActivity steps={m.activity ?? []} live={m.live} doing={state.doing} failed={!!m.error} stopped={m.stopped} />
                      {m.text && <Markdown docId={docId} sidebar className="px-1">{m.text}</Markdown>}
                    </>
                  )}
                </div>
              )}
              {m.role === 'user' && m.text && (
                <div className="bg-primary text-primary-foreground max-w-full rounded-2xl px-3 py-2 text-sm leading-relaxed break-words whitespace-pre-wrap">
                  {m.text}
                </div>
              )}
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
                  docId={docId}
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
              {m.error && <ErrorNote text={m.error} />}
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
            placeholder={inputPlaceholder}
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
