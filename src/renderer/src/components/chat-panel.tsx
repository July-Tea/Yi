import { Fragment, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { SAID } from '@shared/scribe'
import { setPending } from '@/lib/doc-status'
import { ArrowDown, Bookmark, Check, Copy, CornerUpLeft, Image as ImageIcon, Loader2, Target, X, Pause, Play } from 'lucide-react'
import { toast } from 'sonner'
import type { SandboxAsk, Capture, ChatActivity, ChatEvent, ChatMode, ChatRequest, ChatReplyPart, ChatResult, Handed, ImageEdit, Preference, StoredChatMessage, Wrote } from '@shared/types'
import { PenMark } from '@/components/pen-mark'
import { doingOf, RunActivity, type RunPart } from '@/components/run-activity'
import { PromptSaid } from '@/components/prompt-said'
import { Origin, useAsking } from '@/components/use-asking'
import { WorkBar } from '@/components/work-bar'
import { SandboxAskCard } from '@/components/sandbox-ask'
import { commandTag, commandsFor, parseCommand, type PauseReason, type SlashCommand, type WorkDone, type WorkView } from '@shared/work'
import { appendReply, grow } from '@shared/live'
import { splitParagraphs } from '@shared/paragraphs'
import { fakeTables } from '@shared/charts'
import { AskBox, Notice, Quoted } from '@/components/ask-box'
import { Answer } from '@/components/answer'
import { CiteCard } from '@/components/cite'
import { Line } from '@/components/change-sheet'
import { NoteChanges, useWriting } from '@/components/note-receipt'
import { chosen, oldProposal, ProposalCard, type Proposal } from '@/components/proposal-card'
import { assetUrl, bumpAssets } from '@/lib/asset-version'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'
import { errorText } from '@/lib/marks'
import type { NoteView } from '@shared/notes'
import { confirmCover } from '@/components/cover-confirm'
import { coveredByEdit } from '@shared/covered'
import { useMarks } from '@/lib/marks'
import { copyText } from '@/lib/copy'
import { showingChat, showTab } from '@/lib/panel'

/* ── 对话状态放在模块里：关掉面板、切换文档都不会丢，请求也不会因此中断 ── */

interface Msg {
  role: 'user' | 'agent'
  text: string
  /** 用提示词说的：它的名字 */
  prompt?: string
  quote?: string
  remembered?: { preference: Preference; removed?: boolean }[]
  images?: { edit: ImageEdit; restored?: boolean }[]
  captures?: Capture[]
  wrote?: Wrote[]
  ask?: SandboxAsk
  handed?: Handed[]
  /** 「提问」交来的哪一件 */
  from?: string
  proposal?: Proposal
  /** 这次改动带来的截图；放弃改动时一并删掉 */
  shots?: string[]
  error?: string
  live?: boolean
  activity?: ChatActivity[]
  parts?: ChatReplyPart[]
  /** 插了话、模型还没看到的 */
  waiting?: ChatActivity[]
  stopped?: boolean
  paused?: PauseReason
  finished?: WorkDone
  /** 退出时没答完，还能接着答 */
  cut?: boolean
  /** 就地问过、转来的，Agent 还没见过 */
  carried?: boolean
}
/** 出了什么错：一行标题，下面是服务商返回的原话，可以选中复制。 */
function ErrorNote({ text, onRetry }: { text: string; onRetry?(): void }) {
  const [, title, reason] = /^(模型接口出错)：([\s\S]+)$/.exec(text) ?? [null, '没有完成', text]
  return (
    <div role="alert" className="w-full text-sm">
      <p className="text-destructive text-xs font-medium">{title}</p>
      <p className="break-words select-text">{reason}</p>
      {onRetry && <Button size="xs" variant="ghost" className="-ml-2 mt-0.5" onClick={onRetry}>重试</Button>}
    </div>
  )
}
interface ChatState { msgs: Msg[]; busy: boolean; doing: string; loaded: boolean; work?: WorkView; /** 按了暂停，还没停好 */ stopping?: boolean; /** 没赶上插话的，答完当下一句发 */ next?: string }

const EMPTY: ChatState = { msgs: [], busy: false, doing: '', loaded: false }
/** 提问和修改各有一份对话，键是「文档 id|模式」 */
export const chatKey = (id: string, mode: ChatMode) => id + '|' + mode
const split = (key: string): [string, ChatMode] => { const i = key.lastIndexOf('|'); return [key.slice(0, i), key.slice(i + 1) as ChatMode] }
const chats = new Map<string, ChatState>()
/** 没发出去的话，换页签、换文档都留着 */
const drafts = new Map<string, string>()
const listeners = new Set<() => void>()
const read = (id: string) => chats.get(id) ?? EMPTY
const update = (id: string, fn: (s: ChatState) => ChatState) => {
  chats.set(id, fn(read(id)))
  listeners.forEach((l) => l())
  const [doc, mode] = split(id)
  if (mode === 'edit') setPending(doc, read(id).msgs.at(-1)?.proposal?.state === 'pending')
  saveSoon(id)
}

/* 对话记录落盘：没处理完的消息不存；还没处理的提议重启后已无意义，存成「已过期」 */
const saveTimers = new Map<string, number>()
const toStored = (msgs: Msg[]): StoredChatMessage[] =>
  msgs
    .filter((m) => !m.live)
    .map((m) => ({
      role: m.role, text: m.text, prompt: m.prompt, quote: m.quote, handed: m.handed, from: m.from, remembered: m.remembered, images: m.images, captures: m.captures, wrote: m.wrote, error: m.error, activity: m.activity, parts: m.parts, stopped: m.stopped, paused: m.paused, finished: m.finished, cut: m.cut, carried: m.carried,
      proposal: m.proposal ? { state: m.proposal.state === 'pending' ? 'expired' : m.proposal.state } : undefined
    }))
function saveSoon(id: string) {
  const s = read(id)
  if (!s.loaded || s.busy) return
  window.clearTimeout(saveTimers.get(id))
  saveTimers.set(id, window.setTimeout(() => void window.yi.chat.save(split(id)[0], toStored(read(id).msgs), split(id)[1]).catch(() => {}), 400))
}

const loading = new Map<string, Promise<void>>()
/** 第一次打开某篇文档的对话时，读回上次的记录。 */
function ensureLoaded(id: string): Promise<void> {
  if (read(id).loaded) return Promise.resolve()
  const job = loading.get(id)
  if (job) return job
  const next = window.yi.chat.history(...split(id)).catch(() => [] as StoredChatMessage[]).then((stored) => {
    loading.delete(id)
    chats.set(id, { ...read(id), msgs: [...stored.map((m): Msg => ({ ...m, proposal: m.proposal && { state: m.proposal.state } })), ...read(id).msgs], loaded: true })
    listeners.forEach((l) => l())
  })
  loading.set(id, next)
  return next
}
const subscribe = (l: () => void) => (listeners.add(l), () => void listeners.delete(l))
const lastAgent = (s: ChatState, fn: (m: Msg) => Msg): ChatState => {
  const i = s.msgs.length - 1
  return i >= 0 && s.msgs[i].live ? { ...s, msgs: [...s.msgs.slice(0, i), fn(s.msgs[i])] } : s
}

/** 界面忙的时候，请求的结果可能比最后几条过程先到：等到结束标记再收尾，否则后到的会丢 */
const ends = new Map<string, () => void>()
function ending(id: string): Promise<void> {
  return new Promise((done) => { ends.set(id, () => { ends.delete(id); done() }) })
}
const settled = (end: Promise<void>) => Promise.race([end, new Promise<void>((r) => setTimeout(r, 1500))])

/** 这次打开以后交来的、用户点过「开始」的，才自己开始；上次没来得及开始的等用户点 */
const fresh = new Set<string>()

let wired = false
function wire() {
  if (wired) return
  wired = true
  window.yi.chat.onEvent((e: ChatEvent) => {
    if (e.type === 'end') return void ends.get(chatKey(e.id, e.mode))?.()
    update(chatKey(e.id, e.mode), (s) => {
      if (e.type === 'work') return { ...s, work: e.work ?? undefined }
      if (e.type === 'step') return { ...s, doing: e.doing }
      if (e.type === 'live') {
        const { message, prompt, quote, from, doing, reply } = e.run
        const before = s.msgs.at(-1)?.live ? s.msgs.slice(0, -2) : s.msgs
        return { ...s, busy: true, doing, msgs: [...before, { role: 'user', text: message, prompt, quote, from }, { role: 'agent', text: '', live: true, ...reply }] }
      }
      if (e.type === 'handed' && !e.handed.images) fresh.add(e.handed.id)
      if (e.type === 'image') bumpAssets(e.id) // 文档里这张图要重新加载
      return lastAgent(s, (m) => grow(m, e))
    })
  })
}

export const useChatState = (id: string, mode: ChatMode) => useSyncExternalStore(subscribe, () => read(chatKey(id, mode)))
/** 从别处（笔记、批注页、表格的右键菜单）替用户说一句；正忙时返回 false。 */
export async function askFrom(id: string, file: string, text: string, message: string, mode: ChatMode = 'ask', selection?: string, note?: NoteView, translated?: string, prompt?: string): Promise<boolean> {
  const key = chatKey(id, mode)
  if (read(key).busy) return false
  await ensureLoaded(key)
  await send(key, file, text, message, selection, note, undefined, translated, prompt)
  return !read(key).msgs.at(-1)?.error
}

/** 就地问过的几句转到「提问」里接着聊；正答着别的，就插在那一条前面 */
export async function carryOver(id: string, quote: string, turns: { q: string; a: string; prompt?: string }[]) {
  const key = chatKey(id, 'ask')
  await ensureLoaded(key)
  const add = turns.flatMap((t, i): Msg[] => [{ role: 'user', text: t.q, prompt: t.prompt, quote: i ? undefined : quote, carried: true }, { role: 'agent', text: t.a, carried: true }])
  update(key, (s) => { const at = s.msgs.at(-1)?.live ? s.msgs.length - 2 : s.msgs.length; return { ...s, msgs: [...s.msgs.slice(0, at), ...add, ...s.msgs.slice(at)] } })
  await window.yi.chat.save(id, toStored(read(key).msgs), 'ask').catch(() => {})
}

/** 停下时该不该当成出错：等你补充、没有新进展，状态条上已经说了 */
const errorOf = (r: ChatResult) => r.stopped && r.stopped !== '已停止' && (!r.paused || r.paused === 'error') ? r.stopped : undefined

/** 停下时还没被看到的插话，留在最后 */
const settleSaid = (m: Msg): Msg => (m.waiting?.length ? { ...m, waiting: undefined, parts: [...(m.parts ?? []), { type: 'activity', steps: m.waiting }] } : m)

/** 处理完了：把结果并进正在显示的那条回复 */
function finished(m: Msg, r: ChatResult, base: string): Msg {
  let parts = m.parts ?? []
  const textParts = parts.flatMap((part) => part.type === 'text' ? [part.text.trim()] : [])
  const fallback = textParts.length ? '' : r.reply || (r.proposal ? '改好了，请看下面的改动。' : r.paused === 'you' ? '已暂停' : r.stopped && r.stopped !== '已停止' && !errorOf(r) ? r.stopped : '')
  if (fallback) parts = appendReply(parts, fallback)
  return {
    ...settleSaid({ ...m, parts }),
    live: false,
    stopped: r.stopped === '已停止',
    text: fallback || textParts.join('\n\n'),
    proposal: r.proposal ? { base, after: r.proposal, state: 'pending' } : undefined,
    paused: r.paused,
    finished: r.finished,
    handed: m.handed ?? r.handed,
    cut: r.cut,
    error: errorOf(r)
  }
}

/** how：resume 是接着做停下的目标或任务，again 是接着答退出时没答完的 */
async function send(id: string, file: string, text: string, message: string, selection?: string, note?: NoteView, how?: 'resume' | 'again', translated?: string, prompt?: string, handed?: ChatRequest['handed']) {
  wire()
  // 停下时给过的改动：放弃了就不再要；还没处理的并进接下来的改动里
  const last = read(id).msgs.filter((m) => m.paused).at(-1)
  const given = last?.proposal
  const keep = given?.state === 'pending' && given.base !== undefined && given.off?.length ? chosen(given) : given?.state !== 'discarded'
  if (how === 'resume' && last?.proposal?.state === 'pending') update(id, (s) => ({ ...s, msgs: s.msgs.map((m) => (m === last ? { ...m, proposal: { state: 'expired', merged: true } } : m)) }))
  const carried = how ? [] : toStored(read(id).msgs.filter((m) => m.carried))
  if (carried.length) update(id, (s) => ({ ...s, msgs: s.msgs.map((m) => (m.carried ? { ...m, carried: undefined } : m)) }))
  update(id, (s) => ({ ...s, msgs: [...s.msgs, { role: 'user', text: message, prompt, quote: selection, from: handed?.id }, { role: 'agent', text: '', live: true }], busy: true, doing: '思考中' }))
  const end = ending(id)
  try {
    const news = how || split(id)[1] !== 'ask' ? '' : tellNews(split(id)[0])
    const request = { file, text, translated, selection, note, message, prompt, handed, ...(news && { news }), ...(carried.length && { carried }) }
    const r = await (how === 'resume' ? window.yi.chat.resume(split(id)[0], request, keep) : how === 'again' ? window.yi.chat.again(split(id)[0], request, split(id)[1]) : window.yi.chat.send(split(id)[0], request, split(id)[1]))
    await settled(end)
    update(id, (s) => ({
      ...lastAgent(s, (m) => finished(m, r, text)),
      busy: false,
      stopping: false,
      doing: ''
    }))
    const [doc, mode] = split(id)
    if (read(id).loaded) await window.yi.chat.save(doc, toStored(read(id).msgs), mode).then(() => window.yi.chat.acknowledge(doc, mode)).catch(() => {})
  } catch (e) {
    const error = errorText(e)
    update(id, (s) => ({ ...lastAgent(s, (m) => ({ ...settleSaid(m), live: false, error })), busy: false, stopping: false, doing: '' }))
  }
}

const setMsg = (id: string, index: number, fn: (m: Msg) => Msg) =>
  update(id, (s) => ({ ...s, msgs: s.msgs.map((m, i) => (i === index ? fn(m) : m)) }))

/** 做事途中随口交代的一句，不是回答 */
const passing = (said: string) => said.length <= 160 && !/\n\s*\n|^\s*(?:#|\||[-*+] |\d+[.)] |```|\$\$)/m.test(said)
interface Span { run: RunPart[]; says: string[]; /** 这一段之后插的话 */ heard?: ChatActivity }
/** 一轮分成两半：过程（做的事和途中随口说的）收成一行，回答留在外面。途中就说完了的长回答不收，后面再说一句「好了」也不会把它藏掉。 */
function inTurn(m: Msg): Span[] {
  const all: ChatReplyPart[] = (m.parts?.length ? m.parts : [{ type: 'activity', steps: m.activity ?? [] } as const, { type: 'text', text: m.text } as const]).filter((p) => p.type === 'activity' || (p.text.trim() && !(m.stopped && p.text.trim() === '已停止')))
  // 插的话把一轮分成几段，每段照样分两半
  const pieces: { parts: ChatReplyPart[]; heard?: ChatActivity }[] = [{ parts: [] }]
  for (const p of all) {
    if (p.type === 'text') { pieces.at(-1)!.parts.push(p); continue }
    let steps: ChatActivity[] = []
    const flush = () => { if (steps.length) pieces.at(-1)!.parts.push({ type: 'activity', steps }); steps = [] }
    for (const s of p.steps) if (s.tool === SAID) { flush(); pieces.at(-1)!.heard = s; pieces.push({ parts: [] }) } else steps.push(s)
    flush()
  }
  return pieces.map(({ parts, heard }, n) => {
    // 还在做的时候，说完又接着做事，那句就算途中说的；做完了，最后一句总是回答
    const doing = m.live && n === pieces.length - 1
    const last = (doing || heard) && parts.at(-1)?.type !== 'text' ? -1 : parts.map((p) => p.type).lastIndexOf('text')
    const span: Span = { run: [], says: [], heard }
    parts.forEach((p, i) => {
      if (p.type === 'activity') span.run.push({ steps: p.steps })
      else if (i === last || !passing(p.text)) span.says.push(p.text)
      else span.run.push({ said: p.text.trim() })
    })
    return span
  })
}
/** 做着的时候插的话；note 是它还没被看到时的说明 */
const Interjected = ({ text, note }: { text: string; note?: string }) => (
  <div data-said="" title="插话" className="bg-muted max-w-[85%] justify-self-end rounded-lg px-3 py-1.5 text-sm break-words whitespace-pre-wrap">
    {text}
    {note && <span className="text-muted-foreground block text-xs">{note}</span>}
  </div>
)

const patchHanded = (doc: string, id: string, patch: Partial<Handed>) =>
  update(chatKey(doc, 'ask'), (s) => ({ ...s, msgs: s.msgs.map((m) => (m.handed?.some((h) => h.id === id) ? { ...m, handed: m.handed.map((h) => (h.id === id ? { ...h, ...patch } : h)) } : m)) }))
/** 交出去的事在「修改」里的回答是第几条；重做过的看最近一次，没有是 -1 */
const answerTo = (edit: ChatState, id: string) => { const at = edit.msgs.map((m) => m.from).lastIndexOf(id); return at < 0 ? -1 : at + 1 }

/** 交给「修改」的事有了新结果，下次提问时带上一句 */
function tellNews(doc: string): string {
  const edit = read(chatKey(doc, 'edit'))
  return read(chatKey(doc, 'ask')).msgs.flatMap((m) => m.handed ?? []).flatMap((h) => {
    const m = edit.msgs[answerTo(edit, h.id)]
    const now = !m ? (h.sent ? '' : '还没开始') : m.live ? '正在做' : m.error ? `没做成：${m.error}` : m.stopped ? '被用户停下了'
      : (m.proposal ? { pending: '改好了，用户还没决定要不要采纳', applied: '改好了，用户已采纳', discarded: '用户放弃了这次改动', expired: '改动没有采纳，已过期' }[m.proposal.state] : '做完了，没有改动正文') + (m.text.trim() ? `。「修改」说：${m.text.trim().slice(0, 300)}` : '')
    if (!now || now === h.told) return []
    patchHanded(doc, h.id, { told: now })
    return [`- ${h.request.slice(0, 200)}：${now}`]
  }).join('\n')
}

/** 「提问」交来的事，一件一件发给「修改」：它正忙就等着。稿子以发的那一刻为准 */
export function useHandover({ docId, file, text, translated }: { docId: string; file: string; text: string | null; translated?: string }) {
  const [ask, edit] = [useChatState(docId, 'ask'), useChatState(docId, 'edit')]
  useEffect(() => { wire(); void ensureLoaded(chatKey(docId, 'edit')) }, [docId])
  useEffect(() => {
    if (text === null || !edit.loaded || edit.busy) return
    const next = ask.msgs.flatMap((m) => m.handed ?? []).find((h) => !h.sent && fresh.has(h.id))
    if (!next) return
    fresh.delete(next.id)
    patchHanded(docId, next.id, { sent: true })
    void send(chatKey(docId, 'edit'), file, text, next.request, next.quote, undefined, undefined, translated, undefined, { id: next.id, said: next.said, images: next.images })
  }, [ask.msgs, edit.loaded, edit.busy, docId, file, text, translated])
}
const handedOf = (doc: string, id: string) => read(chatKey(doc, 'ask')).msgs.flatMap((m) => m.handed ?? []).find((h) => h.id === id)
/** 开始，或者照现在的稿子重做一次 */
function startHanded(doc: string, id: string) {
  fresh.add(id)
  patchHanded(doc, id, { sent: false })
}

/** 最近一次改动还等着采纳。只看界面里的：重启后没采纳的提议已经过期 */
export const useEditWaiting = (id: string, file: string) => {
  // 「修改」没打开过，也要收得到它的进度、接上窗口关着时做完的
  useEffect(() => {
    wire()
    void ensureLoaded(chatKey(id, 'edit')).then(() => { if (!read(chatKey(id, 'edit')).busy) return restore(id, file, 'edit') })
  }, [id, file])
  return useSyncExternalStore(subscribe, () => read(chatKey(id, 'edit')).msgs.at(-1)?.proposal?.state === 'pending')
}

const REFIGURE = '把误认成表格的图换回原图'
/** 把误认成表格的图换回原页截图。不经过模型，结果同样先给改动，采纳了才写进稿子。 */
async function refigure(doc: string, text: string) {
  const id = chatKey(doc, 'edit')
  update(id, (s) => ({ ...s, busy: true, doing: '正在原页上找图', msgs: [...s.msgs, { role: 'user', text: REFIGURE }, { role: 'agent', text: '', live: true }] }))
  const finish = (m: Partial<Msg>) => update(id, (s) => ({ ...lastAgent(s, (x) => ({ ...x, live: false, ...m })), busy: false, doing: '' }))
  try {
    const r = await window.yi.figures.restore(doc, text)
    const rest = r.missed ? `还有 ${r.missed} 处没找准，可以在那张表上右键选「对照 PDF 重做」。` : ''
    finish(r.restored
      ? { text: `从原页截回 ${r.restored} 张图，采纳后替换掉对应的表格。${rest}`, shots: r.files, proposal: { base: text, after: r.after, state: 'pending' } }
      : { text: `没能在原页上找准这些图。${rest}` })
  } catch (e) {
    finish({ error: '打不开原 PDF：' + (e instanceof Error ? e.message.replace(/^Error invoking.*?Error: /, '') : String(e)) })
  }
}

const restoring = new Set<string>()
/** 窗口重新打开后接上：还在做的把过程补回来，关着期间做完的把结果补进对话 */
async function restore(doc: string, file: string, mode: ChatMode) {
  const id = chatKey(doc, mode)
  if (restoring.has(id)) return
  restoring.add(id)
  let attached = false
  try {
    if (mode === 'edit') {
      const work = await window.yi.chat.work(doc)
      if (read(id).busy) return
      update(id, (s) => ({ ...s, work: work ?? undefined }))
    }
    attached = await window.yi.chat.attach(doc, mode)
    if (!attached && read(id).busy) return // 刚好又发了一条，由 send 收尾
    const end = attached ? ending(id) : undefined
    const saved = await window.yi.chat.recovered(doc, mode)
    if (end) await settled(end)
    if (!saved || (!attached && (read(id).busy || saved.request.file !== file))) return
    const { request, result } = saved
    update(id, (s) => {
      const msgs: Msg[] = s.msgs.at(-1)?.live ? s.msgs : [...s.msgs, { role: 'user', text: request.message, prompt: request.prompt, quote: request.selection, from: request.handed?.id }, { role: 'agent', text: '', live: true }]
      return { ...lastAgent({ ...s, msgs }, (m) => finished(m, result, request.text)), busy: false, stopping: false, doing: '' }
    })
    if (read(id).loaded) await window.yi.chat.save(doc, toStored(read(id).msgs), mode).then(() => window.yi.chat.acknowledge(doc, mode))
  } catch {
    // 任务状态保留在文档目录，下次打开仍可读取。
  } finally {
    if (attached && read(id).busy) update(id, (s) => ({ ...lastAgent(s, (m) => ({ ...settleSaid(m), live: false })), busy: false, stopping: false, doing: '' }))
    restoring.delete(id)
  }
}

/* ── 界面 ── */

/** 复制整段回答：最新一条一直在，旧的指上去才有 */
function CopyAnswer({ docId, text, latest }: { docId: string; text: string; latest: boolean }) {
  const [done, setDone] = useState(false)
  useEffect(() => { if (!done) return; const t = window.setTimeout(() => setDone(false), 1600); return () => window.clearTimeout(t) }, [done])
  return (
    <Button size="icon-xs" variant="ghost" className={cn('text-muted-foreground -ml-1.5', !latest && !done && 'opacity-0 group-hover/turn:opacity-100 focus-visible:opacity-100')} aria-label="复制回答"
      onClick={() => void copyText(docId, text).then(() => setDone(true), () => toast.error('复制失败'))}>{done ? <Check /> : <Copy />}</Button>
  )
}

/** 重新开始；上一轮的内容不再带给模型。 */
export function resetChat(id: string, mode: ChatMode) {
  chats.set(chatKey(id, mode), { ...EMPTY, loaded: true })
  listeners.forEach((l) => l())
  void window.yi.chat.reset(id, mode)
}

/** 先只画最近这些条，长对话打开也快 */
const PAGE = 16
/** 用户说的话；命令显示成标签，不显示斜杠 */
function Said({ text }: { text: string }) {
  const tag = commandTag(text)
  if (!tag) return text
  if (!tag.goal) return tag.text
  return <><span className={cn('inline-flex items-center gap-1 align-[-1px] opacity-75', tag.text && 'mr-2')}><Target aria-hidden className="size-3.5" />目标</span>{tag.text}</>
}

/** 目标或任务做完了：回复里留一句 */
function Finished({ goal, tasks }: WorkDone) {
  return (
    <p className="text-muted-foreground flex items-center gap-1.5 text-xs"><Check aria-hidden className="size-3.5" />{goal ? '目标已达成' : '任务已做完'}{tasks > 0 && `，${tasks} 个步骤都核对过`}</p>
  )
}

/** 用户说的一句：气泡；往下读回答时钉在上面，知道这段答的是哪一问。太长的先收着，点一下展开 */
function Asked({ text, prompt, quote, editing, onReuse, onSave }: { text: string; prompt?: string; quote?: string; editing: boolean; onReuse(): void; onSave?(): void }) {
  const [open, setOpen] = useState(false)
  const [long, setLong] = useState(false)
  const said = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const el = said.current
    if (!el || open) return
    const check = () => setLong(el.scrollHeight > el.clientHeight + 2)
    check()
    const size = new ResizeObserver(check)
    size.observe(el)
    return () => size.disconnect()
  }, [text, open])
  return (
    <div data-asked="" className={cn('bg-background z-[2] -mx-0.5 flex items-start justify-end gap-1 px-0.5 pt-3 pb-1.5', !open && 'sticky -top-px')}>
      {onSave && <Button size="icon-xs" variant="ghost" className="text-muted-foreground mt-1 opacity-0 group-hover/turn:opacity-100 focus-visible:opacity-100" aria-label="存成提示词" title="存成提示词" onClick={onSave}><Bookmark /></Button>}
      <Button size="icon-xs" variant="ghost" className="text-muted-foreground mt-1 opacity-0 group-hover/turn:opacity-100 focus-visible:opacity-100" aria-label="放回输入框" title="放回输入框" onClick={onReuse}><CornerUpLeft /></Button>
      <div data-bubble-said="" className="grid max-w-[18.75rem] min-w-0 gap-0.5 rounded-[14px] bg-[#ededed] px-3 py-[7px] dark:bg-[#2b2b2b]">
        {quote && <Quoted text={quote} />}
        {prompt ? <PromptSaid end name={prompt} text={text} /> : <div ref={said} className={cn('text-sm leading-[1.375rem] break-words whitespace-pre-wrap select-text', !open && 'line-clamp-3')}>{editing ? <Said text={text} /> : text}</div>}
        {(long || open) && <button type="button" className="text-muted-foreground hover:text-foreground w-fit text-xs leading-5" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? '收起' : '展开'}</button>}
      </div>
    </div>
  )
}

/** 按 ↑ 能找回的：自己说过的话，连着重复的只算一句 */
export const pastOf = (msgs: Pick<Msg, 'role' | 'text'>[]) => msgs.filter((m) => m.role === 'user' && m.text !== REFIGURE && commandTag(m.text)?.goal !== false).map((m) => m.text).filter((t, i, all) => t !== all[i - 1])

const STARTERS = ['它要解决什么问题，得出了什么结论？', '方法是怎么一步步做的？', '证据撑得住结论吗，有哪些局限？']

export function ChatPanel({ mode, docId, file, text, translated, hasPdf, onLink, onApply, quote, onQuoted }: {
  mode: ChatMode
  /** 右键「引用到 Agent 对话」、划字「问 AI」送来的文字；收下后调 onQuoted */
  quote?: string | null
  onQuoted?(): void
  hasPdf?: boolean
  /** 点了回答里的出处 */
  onLink(link: HTMLAnchorElement): void
  docId: string
  file: string
  text: string | null
  /** 眼前是译文时才有：译文的全文 */
  translated?: string
  onApply(base: string, after: string): boolean
}) {
  const fakes = useMemo(() => (mode === 'edit' && hasPdf && text ? fakeTables(splitParagraphs(text)).length : 0), [mode, hasPdf, text])
  const key = chatKey(docId, mode)
  const editing = mode === 'edit'
  const state = useSyncExternalStore(subscribe, () => read(key))
  const other = useChatState(docId, mode === 'ask' ? 'edit' : 'ask')
  const [input, setDraft] = useState(() => drafts.get(key) ?? '')
  const setInput = (v: string) => { setDraft(v); drafts.set(key, v) }
  const [picked, setPicked] = useState('')
  const [shown, setShown] = useState(PAGE)
  const panel = useRef<HTMLDivElement>(null)
  const scroller = useRef<HTMLDivElement>(null)
  const input$ = useRef<HTMLTextAreaElement>(null)
  useEffect(() => {
    wire()
    void ensureLoaded(key).then(() => { if (!read(key).busy) return restore(docId, file, mode) })
  }, [key, docId, file, mode])
  // 用户相对复核结果手改了几处（稿子停下 1.2 秒后再查，免得每个键都发一次）
  const [edits, setEdits] = useState(0)
  const [learning, setLearning] = useState(false)
  useEffect(() => {
    if (text === null || !editing) return
    let live = true
    const t = window.setTimeout(() => void window.yi.chat.changes(docId, text).then((n) => live && setEdits(n)).catch(() => {}), 1200)
    return () => { live = false; window.clearTimeout(t) }
  }, [docId, text, editing])
  const ignoreEdits = async () => {
    if (text === null) return
    try {
      await window.yi.chat.ignoreChanges(docId, text)
      setEdits(0)
    } catch (e) {
      toast.error(errorText(e))
    }
  }
  const learn = async () => {
    if (text === null) return
    setLearning(true)
    try {
      const r = await window.yi.chat.learn(docId, text)
      update(key, (s) => ({
        ...s,
        msgs: [...s.msgs, { role: 'agent', text: r.learned.length ? `看了你手改的 ${r.changes} 处，从中学到 ${r.learned.length} 条偏好，以后会照做：` : `看了你手改的 ${r.changes} 处，都像是针对这篇的具体修正，没有记下偏好。`, remembered: r.learned.map((preference) => ({ preference })) }]
      }))
      setEdits(0)
    } catch (e) {
      const error = errorText(e)
      update(key, (s) => ({ ...s, msgs: [...s.msgs, { role: 'agent', text: '', error }] }))
    } finally {
      setLearning(false)
    }
  }
  const marks = useMarks(docId)
  // 记住最近一次在面板之外选中的内容；点进输入框后选区会消失，所以得先存下来
  useEffect(() => {
    const check = () => {
      const el = document.activeElement
      let t = ''
      if (el instanceof HTMLTextAreaElement && !panel.current?.contains(el) && !el.closest('[data-note-page]')) t = el.value.slice(el.selectionStart, el.selectionEnd)
      else {
        const sel = window.getSelection()
        if (sel && !sel.isCollapsed && sel.anchorNode && !panel.current?.contains(sel.anchorNode) && !sel.anchorNode.parentElement?.closest('[data-note-page]')) t = sel.toString()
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
  useEffect(() => showingChat(key), [key])
  // 停在底部时才跟着往下走；往上翻了就不动，给一个回来的按钮
  const content = useRef<HTMLDivElement>(null)
  const stuck = useRef(true)
  const settling = useRef(0)
  const [away, setAway] = useState(false)
  const toEnd = (smooth = false) => { const el = scroller.current; if (el) el.scrollTo({ top: el.scrollHeight, behavior: smooth && !matchMedia('(prefers-reduced-motion: reduce)').matches ? 'smooth' : 'instant' }) }
  useLayoutEffect(() => { settling.current = Date.now() + 800; if (stuck.current) toEnd() }, [state.msgs, state.doing, state.work])
  const busy = useRef(state.busy)
  busy.current = state.busy
  useEffect(() => {
    // 屏外的回答排出来才知道多高、图是后到的：正在答、刚打开时接着跟；平时用户自己展开一行，不把它拽走
    const size = new ResizeObserver(() => { if (stuck.current && (busy.current || Date.now() < settling.current)) toEnd(); else onScroll() })
    size.observe(content.current!)
    size.observe(scroller.current!)
    return () => size.disconnect()
  }, [])
  const onScroll = () => {
    const el = scroller.current
    if (!el) return
    const left = el.scrollHeight - el.scrollTop - el.clientHeight
    stuck.current = left < 24
    setAway(left > 80)
  }
  const writing = useWriting(docId)

  const ask = (message: string, prompt?: string) => {
    if (!message || state.busy || text === null) return
    stuck.current = true
    void send(key, file, text, message, picked || undefined, undefined, undefined, translated, prompt)
    setPicked('')
  }
  // 目标和任务只在「修改」里有；在另一份稿子上做的，这里不显示
  const work = editing && state.work && (!state.work.file || state.work.file === file) ? state.work : undefined
  const netAsk = !editing && state.busy ? state.msgs.at(-1)?.ask : undefined
  const waiting = work?.state === 'paused' && work.pausedBy === 'input' // 它在等你说话：接下来这句就当是补充
  const commands = useMemo(() => (editing ? commandsFor(work) : []), [editing, work?.state, work?.goal])
  const pause = () => {
    if (!state.busy || state.stopping) return
    // 按了暂停就别再自动发：等着发的那句放回框里
    if (state.next) setInput([state.next, input].filter(Boolean).join('\n'))
    update(key, (s) => ({ ...s, stopping: true, next: undefined }))
    // 没停成（它自己刚好还没开始）的话，过一会儿让键恢复
    void window.yi.chat.pause(docId, mode).catch(() => {}).finally(() => setTimeout(() => { if (read(key).stopping) update(key, (s) => ({ ...s, stopping: false })) }, 2000))
  }
  const end = () => void window.yi.chat.endWork(docId).catch((e) => toast.error(errorText(e)))
  const resume = (message = '/resume') => { if (!state.busy && text !== null) void send(key, file, text, message, undefined, undefined, 'resume', translated) }
  /** 最后这条是暂停的（或退出时断开的），能接着答 */
  const cut = !!state.msgs.at(-1)?.cut
  const carryOn = (message = '继续') => { if (state.busy || text === null) return; stuck.current = true; void send(key, file, text, message, undefined, undefined, 'again', translated) }
  /** 是命令就照做；返回 false 表示还不能发 */
  const run = (message: string, prompt?: string): boolean => {
    const command = editing ? parseCommand(message) : null
    if (command && command.do !== 'start') {
      if (!work || (command.do === 'pause' && work.state !== 'running') || (command.do === 'resume' && (work.state !== 'paused' || text === null))) { toast('没有可以' + { pause: '暂停', resume: '继续', stop: '结束' }[command.do] + '的目标或任务'); return true }
      if (command.do === 'pause') pause()
      else if (command.do === 'stop') end()
      else resume()
      return true
    }
    if (state.busy && !command && text !== null) {
      // 做着的时候发的是插话；它刚好答完、插不进去的，当成下一句
      const words = picked ? `关于「${picked}」：${message}` : message
      setPicked('')
      stuck.current = true
      void window.yi.chat.tell(docId, words, mode).catch(() => false).then((ok) => { if (!ok) update(key, (s) => ({ ...s, next: [s.next, words].filter(Boolean).join('\n') })) })
      return true
    }
    if (state.busy || text === null || (command && !command.text)) return false
    if (cut && !command) return carryOn(picked ? `关于「${picked}」：${message}` : message), setPicked(''), true
    if (waiting && !command) resume(picked ? `关于「${picked}」：${message}` : message)
    else return ask(command ? message.replace(/^[／、]/, '/') : message, prompt), true
    setPicked('')
    return true
  }
  const latestRun = useRef(run)
  latestRun.current = run
  useEffect(() => {
    const next = read(key).next
    if (state.busy || !next || text === null) return
    update(key, (s) => ({ ...s, next: undefined }))
    latestRun.current(next)
  }, [key, state.busy, state.next, text])
  /** 停下的、出错的再来一次：换掉没答成的那一条；已经动过笔记、图片的留着 */
  const again = (i: number) => {
    const [q, a] = [state.msgs[i - 1], state.msgs[i]]
    if (state.busy || text === null || q?.role !== 'user') return
    stuck.current = true
    if (!a.handed?.length && !a.wrote?.length && !a.images?.length && !a.captures?.length && !a.remembered?.length) update(key, (s) => ({ ...s, msgs: s.msgs.filter((m) => m !== q && m !== a) }))
    if (q.text === REFIGURE) void refigure(docId, text)
    else void send(key, file, text, q.text, q.quote, undefined, undefined, translated, q.prompt, q.from ? { id: q.from, said: handedOf(docId, q.from)?.said ?? q.text, images: handedOf(docId, q.from)?.images } : undefined)
  }
  const reuse = (m: Msg) => {
    setInput(m.text)
    setPicked(m.quote ?? '')
    requestAnimationFrame(() => { const el = input$.current; el?.focus({ preventScroll: true }); el?.setSelectionRange(el.value.length, el.value.length) })
  }
  const go = (href: string, quote: string) => { const a = document.createElement('a'); a.setAttribute('href', href); a.title = quote; onLink(a) }
  const pick = (command: SlashCommand) => {
    if (command.argument) setInput(`/${command.name} `)
    else if (run('/' + command.name)) setInput('')
    input$.current?.focus({ preventScroll: true })
  }
  const past = useMemo(() => pastOf(state.msgs), [state.msgs])
  const asking = useAsking({ keep: key, mode, value: input, onValue: setInput, input: input$, past, commands, onCommand: pick, onSay: run })
  const typed = editing ? parseCommand(input) : null
  const sendable = !!input.trim() && text !== null && !(typed?.do === 'start' && !typed.text)

  // 一问和它的回答算一段：问的那句才能在读这一段时钉在上面
  let from = Math.max(0, state.msgs.length - shown)
  while (from > 0 && state.msgs[from].role !== 'user') from--
  const turns: { m: Msg; i: number }[][] = []
  for (let i = from; i < state.msgs.length; i++) { const m = state.msgs[i]; if (m.role === 'user' || !turns.length) turns.push([]); turns.at(-1)!.push({ m, i }) }
  const lastAt = state.msgs.length - 1
  const refiguring = state.msgs.at(-2)?.text === REFIGURE // 不经过模型，停不了

  /** 一张改动单。k 是哪份对话里的：「提问」交出去的事，在这边也能直接采纳 */
  const proposed = (k: string, m: Msg, i: number, latest: boolean) => m.proposal?.base !== undefined && (
    <ProposalCard
      docId={docId}
      p={m.proposal}
      latest={latest}
      onOff={(off) => setMsg(k, i, (x) => ({ ...x, proposal: { ...x.proposal!, off } }))}
      onGo={(quote) => go('#quote', quote)}
      onApply={() => void change(k, i, m.proposal!, true)}
      onRevert={() => void change(k, i, m.proposal!, false)}
      onDiscard={() => { const files = [...(m.captures ?? []).map((c) => c.file), ...(m.shots ?? [])]; if (files.length) void window.yi.chat.dropCaptures(docId, files); setMsg(k, i, (x) => ({ ...x, proposal: { ...x.proposal!, state: 'discarded' }, captures: undefined })) }}
    />
  )
  const handedCard = (h: Handed, latest: boolean) => {
    const at = answerTo(other, h.id)
    const m = at < 0 || (!h.sent && fresh.has(h.id)) ? undefined : other.msgs[at]
    const see = <Button size="xs" variant="ghost" className="text-muted-foreground" onClick={() => showTab('edit')}>查看</Button>
    const start = (label: string, main?: boolean) => <Button size="xs" variant={main ? 'default' : 'ghost'} onClick={() => startHanded(docId, h.id)}>{label}</Button>
    const pictures = new Set(m?.images?.filter((x) => !x.restored).map((x) => x.edit.file)).size
    const [say, right] = !m ? (h.sent ? ['「修改」里的这段对话已经清掉了', null] : fresh.has(h.id) ? ['等「修改」忙完手上的', null] : [h.images ? '图片改了就生效' : '还没开始', start('开始', true)])
      : m.live ? [other.doing && other.doing !== '思考中' ? `修改中：${other.doing}` : '修改中', see]
      : m.error || m.stopped ? [m.error ? '没有改成' : '已停止', <>{see}{start('重做')}</>]
      : m.proposal ? ['', null] : [pictures ? `改了 ${pictures} 张图` : '做完了，正文没有改动', see]
    const old = m?.proposal && m.proposal.base === undefined ? m.proposal : undefined
    // 有了改动单，就让位给它；在那之前说清楚在改什么
    return (
      <div key={h.id} data-handed="" className="bg-card w-full min-w-0 divide-y overflow-hidden rounded-lg border text-sm">
        {say && (
          <div className="flex min-w-0 items-start gap-2.5 py-2 pr-2 pl-3">
            <PenMark state={m?.live ? 'busy' : 'idle'} className="text-muted-foreground mx-px mt-[3px]" />
            <div className="min-w-0 flex-1">
              <p className="line-clamp-2 leading-5 break-words" title={h.request}>{h.request}</p>
              <p role="status" className={cn('mt-0.5 text-xs leading-5', m?.error ? 'text-destructive' : 'text-muted-foreground')}>{say}</p>
            </div>
            {right && <div className="flex shrink-0 items-center self-center">{right}</div>}
          </div>
        )}
        {m && !m.live && proposed(chatKey(docId, 'edit'), m, at, latest || m.proposal?.state === 'pending' /* 后台改好的，没看过就不收起来 */)}
        {old && <Line icon={old.state === 'applied' ? Check : X} quiet>{oldProposal(old)}</Line>}
      </div>
    )
  }
  const answer = (m: Msg, i: number) => {
    const latest = i === lastAt
    const retry = latest && !m.paused && !state.busy && text !== null && state.msgs[i - 1]?.role === 'user' ? () => again(i) : undefined
    const spans = inTurn(m)
    const says = spans.flatMap((s) => s.says)
    const run = spans.at(-1)!.run
    const now = editing ? '' : writing
    // 在写笔记时，正在做什么由单子上那一行说，不说两遍
    const noting = !!m.live && !editing && (!!now || !!m.wrote?.some((w) => w.what === 'note'))
    const talking = !!m.live && m.parts?.at(-1)?.type === 'text'
    return (
      <div key={i} className="grid w-full min-w-0 justify-items-start gap-2">
        {spans.map((span, n) => {
          const end = n === spans.length - 1
          return (
            <Fragment key={n}>
              {!(end && noting && !talking) && <RunActivity parts={span.run} live={end && m.live && !talking} doing={state.doing} stopping={state.stopping} />}
              {span.says.map((said, k) => <div key={k} className="w-full min-w-0"><Answer docId={docId} live={end && talking && k === span.says.length - 1}>{said}</Answer></div>)}
              {span.heard && <Interjected text={span.heard.label} />}
            </Fragment>
          )
        })}
        {m.waiting?.map((s) => <Interjected key={s.key} text={s.label} note="等它看到" />)}
        {m.live && state.next && <Interjected text={state.next} note="答完就发" />}
        {m.finished && <Finished {...m.finished} />}
        <div data-changes="" className="bg-card w-full min-w-0 divide-y overflow-hidden rounded-lg border text-sm empty:hidden">
          <NoteChanges docId={docId} wrote={m.wrote} latest={latest} live={m.live} writing={now} doing={talking ? '正在写笔记' : doingOf(run.flatMap((p) => ('steps' in p ? p.steps : [])), state.doing)} onChange={(wrote) => setMsg(key, i, (x) => ({ ...x, wrote }))} />
          {!!m.captures?.length && (
            <div aria-label="从论文截的图">
              <Line icon={ImageIcon}>从论文截了 {m.captures.length} 张图</Line>
              <div className="flex flex-wrap gap-2 pr-3 pb-2.5 pl-[2.375rem]">
                {m.captures.map((c) => <img key={c.file} onError={(e) => { e.currentTarget.hidden = true }} src={assetUrl(docId, c.file)} alt={`截自第 ${c.page} 页`} title={`第 ${c.page} 页`} className="h-14 w-20 rounded border bg-white object-contain" draggable={false} />)}
              </div>
            </div>
          )}
          {m.images?.map(({ edit, restored }, k) => (
            <div key={'image' + k} className="flex items-center gap-2.5 py-2 pr-2 pl-3">
              <img src={assetUrl(docId, edit.file)} alt="" className="bg-background size-10 shrink-0 rounded object-contain" draggable={false} />
              <div className="min-w-0 flex-1">
                <p className="truncate">{edit.file}</p>
                <p className="text-muted-foreground text-xs break-words">{restored ? '已还原' : edit.action}：{edit.beforeWidth}×{edit.beforeHeight} → {edit.width}×{edit.height}</p>
              </div>
              {!restored && (
                <Button size="xs" variant="ghost" className="text-muted-foreground" onClick={() => void window.yi.images.restore(docId, edit.backup).then(() => { bumpAssets(docId); setMsg(key, i, (x) => ({ ...x, images: x.images?.map((y, n) => (n === k ? { ...y, restored: true } : y)) })) }, (e) => toast.error(errorText(e)))}>还原</Button>
              )}
            </div>
          ))}
          {m.remembered?.map(({ preference, removed }) => (
            <Line key={preference.id} icon={Bookmark} quiet={removed} right={!removed && <Button size="xs" variant="ghost" className="text-muted-foreground" onClick={() => void window.yi.memory.remove(preference.id).then(() => setMsg(key, i, (x) => ({ ...x, remembered: x.remembered?.map((r) => (r.preference.id === preference.id ? { ...r, removed: true } : r)) })))}>撤销</Button>}>
              <span className={cn(removed && 'line-through')}>{removed ? '已删除偏好：' : '以后都会：'}{preference.text}</span>
            </Line>
          ))}
          {proposed(key, m, i, latest)}
        </div>
        {m.handed?.map((h) => handedCard(h, latest))}
        {m.proposal && m.proposal.base === undefined && <p className="text-muted-foreground text-xs">{oldProposal(m.proposal)}</p>}
        {m.stopped && !m.paused && !m.error && (
          <p className="text-muted-foreground flex items-center gap-1 text-xs">{m.cut ? '已暂停' : '已停止'}
            {retry && (!editing && m.wrote?.some((w) => w.what === 'note' && !w.undone) ? <Button size="xs" variant="ghost" className="text-foreground" onClick={() => ask('接着写')}>接着写</Button> : <Button size="xs" variant="ghost" className="text-foreground" onClick={retry}>重新回答</Button>)}
          </p>
        )}
        {m.error && <ErrorNote text={m.error} onRetry={retry} />}
        {!editing && !m.live && says.length > 0 && (
          <CopyAnswer docId={docId} text={says.join('\n\n')} latest={latest} />
        )}
      </div>
    )
  }
  /** 采纳一次改动，或者把采纳了的撤回来；稿子在这之后又改过就不动 */
  const change = async (k: string, i: number, p: Proposal, apply: boolean) => {
    const [was, next] = apply ? [p.base!, chosen(p)] : [p.took ?? p.after!, p.base!]
    if (!(await confirmCover({ title: apply ? '采纳这次改动？' : '撤回这次改动？', what: '有些划过的原话会被改掉。', action: apply ? '采纳' : '撤回', covered: coveredByEdit(was, next, marks) }))) return
    const from = apply && k !== key ? read(k).msgs[i - 1]?.from : undefined
    if (!onApply(was, next)) return void toast.error(apply ? '稿子在这之后被改动过，直接采纳会覆盖你的修改。请让 Agent 重新改一次。' : '稿子在这之后又改过，撤回会盖掉那些改动。可以在编辑页按 ⌘Z 一步步退回。', from ? { action: { label: '重做', onClick: () => startHanded(docId, from) } } : undefined)
    void window.yi.chat.adopt(docId, was, next)
    setMsg(k, i, (x) => ({ ...x, proposal: { ...x.proposal!, took: apply ? next : undefined, state: apply ? 'applied' : 'pending' } }))
  }

  return (
    <div ref={panel} className="flex min-h-0 flex-1 flex-col" onClick={(e) => {
      const link = (e.target as Element).closest<HTMLAnchorElement>('.reading a[href^="#"]')
      if (link) { e.preventDefault(); onLink(link) }
    }}>
      <div className="relative min-h-0 flex-1">
        <div ref={scroller} data-chat-scroll="" className="h-full overflow-auto overscroll-contain px-4 pb-3" onScroll={onScroll}>
          <div ref={content}>
            {!state.msgs.length && (
              editing ? <p className="text-muted-foreground pt-6 text-center text-sm">告诉我怎么改这篇稿子</p> : state.loaded && (
                <div className="grid gap-1.5 pt-5">
                  <p className="text-sm font-medium">想从这篇论文里弄清什么？</p>
                  <ul className="grid">
                    {STARTERS.map((q) => <li key={q}><button type="button" className="hover:bg-accent -mx-2 rounded-md px-2 py-1.5 text-left text-sm" onClick={() => ask(q)}>{q}</button></li>)}
                  </ul>
                </div>
              )
            )}
            {from > 0 && <div className="grid pt-3"><Button size="xs" variant="ghost" className="text-muted-foreground justify-self-center" onClick={() => { stuck.current = false; setShown((n) => n + PAGE * 2) }}>更早的对话</Button></div>}
            {turns.map((turn) => (
              <section key={turn[0].i} data-turn="" className={cn('group/turn -mx-1 grid min-w-0 gap-2 px-1 pb-3', !turn.some(({ m }) => m.live) && '[content-visibility:auto] [contain-intrinsic-size:auto_12rem]')}>
                {turn[0].m.from && <button type="button" onClick={() => showTab('ask')} className="text-muted-foreground hover:text-foreground focus-visible:ring-ring mt-3 -mb-2 justify-self-end rounded text-xs leading-5 outline-none focus-visible:ring-2">来自提问</button>}
                {turn.map(({ m, i }) => (m.role === 'agent' ? answer(m, i) : <Asked key={i} text={m.text} quote={m.quote} editing={editing} prompt={m.prompt} onReuse={() => reuse(m)} onSave={editing || m.prompt || m.text === REFIGURE ? undefined : () => asking.save(m.text)} />))}
              </section>
            ))}
          </div>
        </div>
        {away && <Button size="icon-sm" variant="outline" className="bg-card animate-in fade-in absolute bottom-2 left-1/2 z-10 -translate-x-1/2 rounded-full shadow-md duration-150 motion-reduce:animate-none" aria-label="回到最新" title="回到最新" onClick={() => { stuck.current = true; toEnd(true) }}><ArrowDown /></Button>}
        <CiteCard docId={docId} scroller={scroller} onGo={go} />
      </div>
      <AskBox
        input={input$} value={input} onValue={setInput} onSend={asking.send} fill={!!asking.origin} sendable={sendable}
        action={state.busy && state.stopping ? { label: '正在停下', icon: <Loader2 className="size-3.5 animate-spin" />, disabled: true, onClick: () => {} }
          : state.busy && !input.trim() && !refiguring ? { label: '暂停', icon: <Pause className="size-3.5 fill-current" />, onClick: pause }
          : !state.busy && !input.trim() && text !== null && (cut || (work?.state === 'paused' && !waiting)) ? { label: '继续', icon: <Play className="size-3.5 fill-current" />, onClick: () => (cut ? carryOn() : resume()) }
          : undefined}
        quote={picked} onUnquote={() => setPicked('')}
        menu={asking.above} onKey={asking.onKey} {...asking.field}
        placeholder={waiting ? '补充说明，发送后接着做' : undefined}
        aria-label={editing ? '告诉 Agent 怎么改' : '问关于这篇论文的问题'}
      >
        {fakes > 0 && !state.busy && state.msgs.at(-1)?.proposal?.state !== 'pending' && (
          <Notice><span className="min-w-0 flex-1">有 {fakes} 处图被误认成了表格</span><Button type="button" size="xs" variant="ghost" onClick={() => { stuck.current = true; void refigure(docId, text!) }}>换回原图</Button></Notice>
        )}
        {edits > 0 && (
          <Notice>
            <span className="min-w-0 flex-1">你手改了 {edits} 处，要记住这些改法吗？</span>
            {!learning && <Button type="button" size="xs" variant="ghost" className="text-muted-foreground" onClick={() => void ignoreEdits()}>忽略</Button>}
            <Button type="button" size="xs" variant="ghost" disabled={learning || state.busy} onClick={() => void learn()}>{learning ? <><Loader2 className="animate-spin" />正在看</> : '记住'}</Button>
          </Notice>
        )}
        {netAsk && <SandboxAskCard className="m-2" ask={netAsk} onAnswer={(allow) => void window.yi.chat.answer(docId, allow)} />}
        {work && <WorkBar view={work} onResume={() => resume()} onEnd={end} />}
        {asking.origin && <Origin name={asking.origin} onDrop={asking.drop} />}
      </AskBox>
    </div>
  )
}
