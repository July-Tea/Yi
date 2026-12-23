import { useEffect, useId, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { Check, ChevronRight, Copy, FilePenLine, Loader2, ListTodo, NotebookPen, Send, Square, Target, X } from 'lucide-react'
import { toast } from 'sonner'
import type { Capture, ChatActivity, ChatEvent, ChatMode, ChatReplyPart, ChatResult, ImageEdit, Preference, ReviewQuestion, StoredChatMessage } from '@shared/types'
import { RunActivity } from '@/components/run-activity'
import { SlashMenu, useSlashMenu } from '@/components/slash-menu'
import { WorkBar } from '@/components/work-bar'
import { commandTag, commandsFor, parseCommand, type PauseReason, type SlashCommand, type WorkDone, type WorkView } from '@shared/work'
import { splitParagraphs } from '@shared/paragraphs'
import { fakeTables } from '@shared/charts'
import { Markdown } from '@/components/markdown'
import { assetUrl, bumpAssets } from '@/lib/asset-version'
import { layoutDiff, pairChanges, paragraphDiff } from '@shared/diff'
import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'
import { cn } from '@/lib/utils'
import { errorText } from '@/lib/marks'
import type { NoteView } from '@shared/notes'
import { confirmCover } from '@/components/cover-confirm'
import { coveredByEdit } from '@shared/covered'
import { useMarks } from '@/lib/marks'
import { putInNotes } from '@/lib/notes'
import { openNotes } from '@/lib/note-page'

/* ── 对话状态放在模块里：关掉面板、切换文档都不会丢，请求也不会因此中断 ── */

/** base / after 只在本次运行里有；重启后恢复的提议只剩状态 */
interface Proposal { /** 并进了继续之后的改动 */ merged?: boolean; base?: string; after?: string; state: 'pending' | 'applied' | 'discarded' | 'expired' }
interface Msg {
  role: 'user' | 'agent'
  text: string
  quote?: string
  remembered?: { preference: Preference; removed?: boolean }[]
  images?: { edit: ImageEdit; restored?: boolean }[]
  captures?: Capture[]
  wrote?: { what: 'note' | 'mark'; text: string; ref?: string }[]
  proposal?: Proposal
  /** 这次改动带来的截图；放弃改动时一并删掉 */
  shots?: string[]
  error?: string
  live?: boolean
  activity?: ChatActivity[]
  parts?: ChatReplyPart[]
  stopped?: boolean
  paused?: PauseReason
  finished?: WorkDone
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
interface ChatState { msgs: Msg[]; busy: boolean; doing: string; loaded: boolean; work?: WorkView }

const EMPTY: ChatState = { msgs: [], busy: false, doing: '', loaded: false }
/** 解答和修改各有一份对话，键是「文档 id|模式」 */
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
  saveSoon(id)
}

/* 对话记录落盘：没处理完的消息不存；还没处理的提议重启后已无意义，存成「已过期」 */
const saveTimers = new Map<string, number>()
const toStored = (msgs: Msg[]): StoredChatMessage[] =>
  msgs
    .filter((m) => !m.live)
    .map((m) => ({
      role: m.role, text: m.text, quote: m.quote, remembered: m.remembered, images: m.images, captures: m.captures, wrote: m.wrote, error: m.error, activity: m.activity, parts: m.parts, stopped: m.stopped, paused: m.paused, finished: m.finished,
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

/** 界面忙的时候，请求的结果可能比最后几条过程先到：等到结束标记再收尾，否则后到的会丢 */
const ends = new Map<string, () => void>()
function ending(id: string): Promise<void> {
  return new Promise((done) => { ends.set(id, () => { ends.delete(id); done() }) })
}
const settled = (end: Promise<void>) => Promise.race([end, new Promise<void>((r) => setTimeout(r, 1500))])

let wired = false
function wire() {
  if (wired) return
  wired = true
  window.yi.chat.onEvent((e: ChatEvent) => {
    if (e.type === 'end') return void ends.get(chatKey(e.id, e.mode))?.()
    update(chatKey(e.id, e.mode), (s) => {
      if (e.type === 'work') return { ...s, work: e.work ?? undefined }
      if (e.type === 'step') return { ...s, doing: e.doing }
      if (e.type === 'activity') return lastAgent(s, (m) => ({ ...m, parts: recordActivity(m.parts ?? [], e.activity) }))
      if (e.type === 'text') return lastAgent(s, (m) => ({ ...m, parts: appendReply(m.parts ?? [], e.delta) }))
      if (e.type === 'image') {
        bumpAssets(e.id) // 文档里这张图要重新加载
        return lastAgent(s, (m) => ({ ...m, images: [...(m.images ?? []), { edit: e.edit }] }))
      }
      if (e.type === 'capture') return lastAgent(s, (m) => ({ ...m, captures: [...(m.captures ?? []), e.capture] }))
      if (e.type === 'wrote') return lastAgent(s, (m) => ({ ...m, wrote: [...(m.wrote ?? []), { what: e.what, text: e.text, ref: e.ref }] }))
      return lastAgent(s, (m) => ({ ...m, remembered: [...(m.remembered ?? []), { preference: e.preference }] }))
    })
  })
}

export const useChatState = (id: string, mode: ChatMode) => useSyncExternalStore(subscribe, () => read(chatKey(id, mode)))
/** 从别处（笔记、批注页、表格的右键菜单）替用户说一句；正忙时返回 false。 */
export async function askFrom(id: string, file: string, text: string, message: string, mode: ChatMode = 'ask', selection?: string, note?: NoteView): Promise<boolean> {
  const key = chatKey(id, mode)
  if (read(key).busy) return false
  await ensureLoaded(key)
  await send(key, file, text, message, selection, note)
  return !read(key).msgs.at(-1)?.error
}

/** 停下时该不该当成出错：等你补充、没有新进展，状态条上已经说了 */
const errorOf = (r: ChatResult) => r.stopped && r.stopped !== '已停止' && (!r.paused || r.paused === 'error') ? r.stopped : undefined

/** resume：接着做停下的目标或任务 */
async function send(id: string, file: string, text: string, message: string, selection?: string, note?: NoteView, resume = false) {
  wire()
  // 停下时给过的改动：放弃了就不再要；还没处理的并进接下来的改动里
  const last = read(id).msgs.filter((m) => m.paused).at(-1)
  const keep = last?.proposal?.state !== 'discarded'
  if (resume && last?.proposal?.state === 'pending') update(id, (s) => ({ ...s, msgs: s.msgs.map((m) => (m === last ? { ...m, proposal: { state: 'expired', merged: true } } : m)) }))
  update(id, (s) => ({ ...s, msgs: [...s.msgs, { role: 'user', text: message, quote: selection }, { role: 'agent', text: '', live: true }], busy: true, doing: '思考中' }))
  const end = ending(id)
  try {
    const request = { file, text, selection, note, message }
    const r = await (resume ? window.yi.chat.resume(split(id)[0], request, keep) : window.yi.chat.send(split(id)[0], request, split(id)[1]))
    await settled(end)
    update(id, (s) => ({
      ...lastAgent(s, (m) => {
        let parts = m.parts ?? []
        const textParts = parts.flatMap((part) => part.type === 'text' ? [part.text.trim()] : [])
        const fallback = textParts.length ? '' : r.reply || (r.proposal ? '改好了，请看下面的改动。' : r.paused === 'you' ? '已暂停' : r.stopped && !errorOf(r) ? r.stopped : '')
        if (fallback) parts = appendReply(parts, fallback)
        return {
          ...m,
          parts,
          live: false,
          stopped: r.stopped === '已停止',
          text: fallback || textParts.join('\n\n'),
          proposal: r.proposal ? { base: text, after: r.proposal, state: 'pending' } : undefined,
          paused: r.paused,
          finished: r.finished,
          error: errorOf(r)
        }
      }),
      busy: false,
      doing: ''
    }))
    const [doc, mode] = split(id)
    if (read(id).loaded) await window.yi.chat.save(doc, toStored(read(id).msgs), mode).then(() => { if (mode === 'edit') return window.yi.chat.acknowledge(doc) }).catch(() => {})
  } catch (e) {
    const error = errorText(e)
    update(id, (s) => ({ ...lastAgent(s, (m) => ({ ...m, live: false, error })), busy: false, doing: '' }))
  }
}

const setMsg = (id: string, index: number, fn: (m: Msg) => Msg) =>
  update(id, (s) => ({ ...s, msgs: s.msgs.map((m, i) => (i === index ? fn(m) : m)) }))

/** 把误认成表格的图换回原页截图。不经过模型，结果同样先给改动，采纳了才写进稿子。 */
async function refigure(doc: string, text: string) {
  const id = chatKey(doc, 'edit')
  update(id, (s) => ({ ...s, busy: true, doing: '正在原页上找图', msgs: [...s.msgs, { role: 'user', text: '把误认成表格的图换回原图' }, { role: 'agent', text: '', live: true }] }))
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
async function restoreWorkflow(doc: string, file: string) {
  const id = chatKey(doc, 'edit')
  if (restoring.has(id)) return
  restoring.add(id)
  let recovering = false
  try {
    const [active, work] = await Promise.all([window.yi.chat.active(doc), window.yi.chat.work(doc)])
    if (!read(id).busy) update(id, (s) => ({ ...s, work: work ?? undefined }))
    if (read(id).busy) return
    if (active) {
      recovering = true
      update(id, (s) => ({ ...s, busy: true, doing: '接着做上次的目标' }))
    }
    const saved = await window.yi.chat.recovered(doc)
    if (!saved || saved.request.file !== file) return
    const { request, result } = saved
    update(id, (s) => ({ ...s, busy: false, doing: '', msgs: [...s.msgs,
      { role: 'user', text: request.message, quote: request.selection },
      { role: 'agent', text: result.reply || (result.paused === 'you' ? '已暂停' : ''), stopped: result.stopped === '已停止', error: errorOf(result), paused: result.paused, finished: result.finished,
        proposal: result.proposal === undefined ? undefined : { base: request.text, after: result.proposal, state: 'pending' } }
    ] }))
    if (read(id).loaded) await window.yi.chat.save(doc, toStored(read(id).msgs)).then(() => window.yi.chat.acknowledge(doc))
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
  if (p.base === undefined) return <p className="text-muted-foreground mt-2 text-xs">{p.state === 'applied' ? '改动已采纳' : p.state === 'discarded' ? '改动已放弃' : p.merged ? '改动并入后面的结果' : '改动已过期（重启后无法再采纳）'}</p>
  const layout = useMemo(() => p.base !== undefined && p.after !== undefined ? layoutDiff(p.base, p.after) : { groups: [], gone: 0 }, [p.base, p.after])
  const arranged = layout.groups.length + layout.gone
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
            {arranged > 0 && <span>排版 {arranged} 处</span>}
            {!changes.length && !arranged && '段落顺序或空白有调整'}
          </span>
        </span>
        <ChevronRight aria-hidden className={cn('text-muted-foreground size-4 shrink-0 motion-safe:transition-transform', open && 'rotate-90')} />
      </button>
      {open && (changes.length || layout.groups.length ? (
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
          {layout.groups.map((text, index) => (
            <li key={'g' + index} data-layout-change="" className="grid min-w-0 gap-1 overflow-hidden rounded-md border px-3 py-2.5">
              <span className="text-muted-foreground text-xs font-medium">并排成</span>
              <Markdown docId={docId} sidebar fragment>{text}</Markdown>
            </li>
          ))}
        </ol>
      ) : <p className="text-muted-foreground border-t px-3 py-3 text-xs">{layout.gone ? '取消了并排，文字保持原样。' : '段落文字保持原样。'}</p>)}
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

/** AI 动了哪些批注和笔记：各说一句，能点过去看。 */
function Wrote({ list, onMark }: { list: Msg['wrote']; onMark(id: string): void }) {
  if (!list?.length) return null
  const marks = list.filter((w) => w.what === 'mark')
  return (
    <div className="mt-1.5 grid max-w-full gap-1 px-1 text-xs">
      {list.some((w) => w.what === 'note') && <button type="button" className="text-signal flex w-fit items-center gap-1.5 hover:underline" onClick={openNotes}><NotebookPen className="size-3.5" />写进了笔记</button>}
      {marks.length > 0 && <p className="text-muted-foreground">在原文上标了 {marks.length} 处</p>}
      {marks.map((w, i) => <button key={i} type="button" className="hover:text-signal truncate border-l-2 pl-2 text-left" onClick={() => w.ref && onMark(w.ref)}>{w.text}</button>)}
    </div>
  )
}

/** 回答留得住：复制，或记进笔记。 */
function Keep({ docId, text }: { docId: string; text: string }) {
  const [done, setDone] = useState<'copy' | 'note' | null>(null)
  useEffect(() => { if (done !== 'copy') return; const t = window.setTimeout(() => setDone(null), 1600); return () => window.clearTimeout(t) }, [done])
  return (
    <div className="text-muted-foreground mt-1 flex gap-0.5">
      <Button size="icon-xs" variant="ghost" aria-label="复制回答" onClick={() => void navigator.clipboard.writeText(text).then(() => setDone('copy'), () => toast.error('复制失败'))}>{done === 'copy' ? <Check /> : <Copy />}</Button>
      <Button size="xs" variant="ghost" disabled={done === 'note'} onClick={() => void putInNotes(docId, text).then((ok) => ok && setDone('note'))}>{done === 'note' ? <><Check /> 已记进笔记</> : <><NotebookPen /> 记进笔记</>}</Button>
    </div>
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
  const Icon = tag.goal ? Target : ListTodo
  return (
    <>
      <span className={cn('inline-flex items-center gap-1 align-[-1px] opacity-75', tag.rest && 'mr-2')}><Icon aria-hidden className="size-3.5" />{tag.label}</span>
      {tag.rest}
    </>
  )
}

/** 目标或任务做完了：回复里留一句 */
function Finished({ goal, tasks }: WorkDone) {
  return (
    <p className="text-muted-foreground mt-1.5 flex items-center gap-1.5 px-1 text-xs"><Check aria-hidden className="size-3.5" />{goal ? '目标已达成' : '任务已做完'}{tasks > 0 && `，${tasks} 个步骤都核对过`}</p>
  )
}

const STARTERS = ['这篇论文解决了什么问题，结论是什么？', '用大白话讲一遍它的方法', '这篇论文有哪些局限？']

export function ChatPanel({ mode, docId, file, text, questionCount, onLocate, onPage, onLink, onApply, onQuestions, inputPlaceholder, quote, onQuoted }: {
  mode: ChatMode
  /** 右键「引用到 Agent 对话」、划字「问 AI」送来的文字；收下后调 onQuoted */
  quote?: string | null
  onQuoted?(): void
  /** 在稿子里找到这一处 */
  onLocate?(q: ReviewQuestion): void
  /** 打开原 PDF 的那一页 */
  onPage?(q: ReviewQuestion): void
  /** 点了回答里的出处 */
  onLink(link: HTMLAnchorElement): void
  docId: string
  file: string
  text: string | null
  questionCount?: number
  inputPlaceholder?: string
  onApply(base: string, after: string): boolean
  onQuestions(n: number): void
}) {
  const fakes = useMemo(() => (mode === 'edit' && onPage && text ? fakeTables(splitParagraphs(text)).length : 0), [mode, !onPage, text])
  const key = chatKey(docId, mode)
  const editing = mode === 'edit'
  const state = useSyncExternalStore(subscribe, () => read(key))
  const [input, setDraft] = useState(() => drafts.get(key) ?? '')
  const setInput = (v: string) => { setDraft(v); drafts.set(key, v) }
  const [picked, setPicked] = useState('')
  const [shown, setShown] = useState(PAGE)
  const panel = useRef<HTMLDivElement>(null)
  const scroller = useRef<HTMLDivElement>(null)
  const input$ = useRef<HTMLTextAreaElement>(null)
  useEffect(() => {
    void ensureLoaded(key)
    wire()
    if (editing && !read(key).busy) void restoreWorkflow(docId, file)
  }, [key, docId, file, editing])
  // 用户相对复核结果手改了几处（稿子停下 1.2 秒后再查，免得每个键都发一次）
  const [edits, setEdits] = useState(0)
  const [learning, setLearning] = useState(false)
  useEffect(() => {
    if (text === null || !editing) return
    let live = true
    const t = window.setTimeout(() => void window.yi.chat.changes(docId, text).then((n) => live && setEdits(n)).catch(() => {}), 1200)
    return () => { live = false; window.clearTimeout(t) }
  }, [docId, text, editing])
  const learn = async () => {
    if (text === null) return
    setLearning(true)
    try {
      const r = await window.yi.chat.learn(docId, text)
      update(key, (s) => ({
        ...s,
        msgs: [...s.msgs, { role: 'agent', text: r.learned.length ? `看了你手改的 ${r.changes} 处，从中学到 ${r.learned.length} 条偏好，以后复核会照做：` : `看了你手改的 ${r.changes} 处，都像是针对这篇的具体修正，没有记下偏好。`, remembered: r.learned.map((preference) => ({ preference })) }]
      }))
      setEdits(0)
    } catch (e) {
      const error = errorText(e)
      update(key, (s) => ({ ...s, msgs: [...s.msgs, { role: 'agent', text: '', error }] }))
    } finally {
      setLearning(false)
    }
  }
  const [questions, setQuestions] = useState<ReviewQuestion[]>([])
  // 复核结束（数量变了）或换文档时重新读
  useEffect(() => {
    if (!editing) return
    let live = true
    void window.yi.chat.questions(docId).then((q) => live && setQuestions(q)).catch(() => {})
    return () => { live = false }
  }, [docId, questionCount, editing])
  const dismiss = (index?: number) => void window.yi.chat.dismissQuestion(docId, index).then((q) => { setQuestions(q); onQuestions(q.length) })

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
  useEffect(() => { scroller.current?.scrollTo({ top: scroller.current.scrollHeight }) }, [state.msgs, state.doing, state.work])

  const ask = (message: string) => {
    if (!message || state.busy || text === null) return
    void send(key, file, text, message, picked || undefined)
    setPicked('')
  }
  // 目标和任务只在「修改」里有；在另一份稿子上做的，这里不显示
  const work = editing && state.work && (!state.work.file || state.work.file === file) ? state.work : undefined
  const waiting = work?.state === 'paused' && work.pausedBy === 'input' // 它在等你说话：接下来这句就当是补充
  const commands = useMemo(() => (editing ? commandsFor(work) : []), [editing, work?.state, work?.goal])
  const word = work?.goal ? '/goal' : '/tasks'
  const pause = () => void window.yi.chat.cancel(docId, 'edit')
  const end = () => void window.yi.chat.endWork(docId).catch((e) => toast.error(errorText(e)))
  const resume = (message = word + ' resume') => { if (!state.busy && text !== null) void send(key, file, text, message, undefined, undefined, true) }
  /** 是命令就照做；返回 false 表示还不能发 */
  const run = (message: string): boolean => {
    const command = editing ? parseCommand(message) : null
    if (command && command.do !== 'start') {
      if (!work || (command.do === 'pause' && work.state !== 'running') || (command.do === 'resume' && (work.state !== 'paused' || text === null))) { toast('没有可以' + { pause: '暂停', resume: '继续', stop: '结束' }[command.do] + '的目标或任务'); return true }
      if (command.do === 'pause') pause()
      else if (command.do === 'stop') end()
      else resume()
      return true
    }
    if (state.busy || text === null || (command && !command.text)) return false
    if (waiting && !command) resume(picked ? `关于「${picked}」：${message}` : message)
    else return ask(command ? message.replace(/^[／、]/, '/') : message), true
    setPicked('')
    return true
  }
  const submit = () => {
    const message = input.trim()
    if (message && run(message)) setInput('')
  }
  const menuId = useId()
  const pick = (command: SlashCommand) => {
    if (command.argument) setInput(`/${command.name} `)
    else if (run('/' + command.name)) setInput('')
    input$.current?.focus({ preventScroll: true })
  }
  const menu = useSlashMenu(commands, input, pick)
  const typed = editing ? parseCommand(input) : null
  const sendable = !!input.trim() && text !== null && !(typed?.do === 'start' && !typed.text)

  return (
    <div ref={panel} className="flex min-h-0 flex-1 flex-col" onClick={(e) => {
      const link = (e.target as Element).closest<HTMLAnchorElement>('.reading a[href^="#"]')
      if (link) { e.preventDefault(); onLink(link) }
    }}>
      {fakes > 0 && !state.busy && state.msgs.at(-1)?.proposal?.state !== 'pending' && (
        <div className="bg-muted/40 mx-3 mt-3 flex shrink-0 items-center justify-between gap-2 rounded-lg border p-2.5 text-xs">
          <span>有 {fakes} 处图被误认成了表格</span>
          <Button size="sm" variant="outline" className="h-6 shrink-0 px-2 text-xs" onClick={() => void refigure(docId, text!)}>换回原图</Button>
        </div>
      )}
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
        {!state.msgs.length && !questions.length && !edits && !fakes && (
          editing ? (
            <div className="grid gap-3 pt-6">
              <p className="text-muted-foreground px-2 text-sm">告诉我怎么改这篇稿子</p>
              <ul className="grid">
                {commandsFor(undefined).map((command) => (
                  <li key={command.name}><button type="button" className="hover:bg-accent flex w-full items-baseline gap-2 rounded-md px-2 py-1.5 text-left text-sm" onClick={() => pick(command)}>
                    <span className="shrink-0 font-medium">/{command.name}</span><span className="text-muted-foreground min-w-0 truncate">{command.description}</span>
                  </button></li>
                ))}
              </ul>
            </div>
          ) : state.loaded && (
            <div className="grid gap-3 pt-6">
              <p className="text-muted-foreground px-2 text-sm">关于这篇论文，想问什么？</p>
              <ul className="grid">
                {STARTERS.map((q) => <li key={q}><button type="button" className="hover:bg-accent w-full rounded-md px-2 py-1.5 text-left text-sm" onClick={() => ask(q)}>{q}</button></li>)}
              </ul>
            </div>
          )
        )}
        <div className="grid gap-3">
          {state.msgs.length > shown && (
            <Button size="xs" variant="ghost" className="text-muted-foreground justify-self-center" onClick={() => setShown((n) => n + PAGE * 2)}>更早的对话</Button>
          )}
          {state.msgs.map((m, i) => i < state.msgs.length - shown ? null : (
            <div key={i} className={cn('flex flex-col', !m.live && '[content-visibility:auto] [contain-intrinsic-size:auto_9rem]', m.role === 'user' ? 'items-end' : 'items-start')}>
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
                  {editing ? <Said text={m.text} /> : m.text}
                </div>
              )}
              {m.finished && <Finished {...m.finished} />}
              {m.remembered?.map(({ preference, removed }) => (
                <div key={preference.id} className="text-muted-foreground mt-1.5 flex max-w-full items-start gap-1.5 rounded-lg border border-dashed px-2 py-1 text-xs">
                  <span className={cn('min-w-0 break-words', removed && 'line-through')}>{removed ? '已删除偏好：' : '已记住：'}{preference.text}</span>
                  {!removed && (
                    <button className="hover:text-foreground shrink-0 underline" onClick={() => void window.yi.memory.remove(preference.id).then(() => setMsg(key, i, (x) => ({ ...x, remembered: x.remembered?.map((r) => (r.preference.id === preference.id ? { ...r, removed: true } : r)) })))}>撤销</button>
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
                    <Button size="sm" variant="outline" className="h-6 shrink-0 px-2 text-xs" onClick={() => void window.yi.images.restore(docId, edit.backup).then(() => { bumpAssets(docId); setMsg(key, i, (x) => ({ ...x, images: x.images?.map((y, n) => (n === k ? { ...y, restored: true } : y)) })) }, (e) => toast.error(errorText(e)))}>还原</Button>
                  )}
                </div>
              ))}
              {!!m.captures?.length && (
                <div className="mt-1.5 flex max-w-full flex-wrap gap-2" aria-label="从 PDF 截的图">
                  {m.captures.map((c) => (
                    <figure key={c.file} className="w-28">
                      <img onError={(e) => { e.currentTarget.parentElement!.hidden = true }} src={assetUrl(docId, c.file)} alt="" className="h-20 w-full rounded border bg-white object-contain" draggable={false} />
                      <figcaption className="text-muted-foreground mt-0.5 text-xs">截自第 {c.page} 页</figcaption>
                    </figure>
                  ))}
                </div>
              )}
              <Wrote list={m.wrote} onMark={(id) => { const a = document.createElement('a'); a.href = '#mark-' + id; onLink(a) }} />
              {!editing && m.role === 'agent' && !m.live && m.text && <Keep docId={docId} text={m.text} />}
              {m.proposal && (
                <ProposalCard
                  docId={docId}
                  p={m.proposal}
                  onApply={async () => {
                    const { base, after } = m.proposal!
                    if (!(await confirmCover({ title: '采纳这次改动？', what: '有些划过的原话会被改掉。', action: '采纳', covered: coveredByEdit(base!, after!, marks) }))) return
                    if (!onApply(base!, after!)) return void toast.error('稿子在这之后被改动过，直接采纳会覆盖你的修改。请让 Agent 重新改一次。')
                    void window.yi.chat.adopt(docId, base!, after!)
                    setMsg(key, i, (x) => ({ ...x, proposal: { ...x.proposal!, state: 'applied' } }))
                  }}
                  onDiscard={() => { const files = [...(m.captures ?? []).map((c) => c.file), ...(m.shots ?? [])]; if (files.length) void window.yi.chat.dropCaptures(docId, files); setMsg(key, i, (x) => ({ ...x, proposal: { ...x.proposal!, state: 'discarded' }, captures: undefined })) }}
                />
              )}
              {m.error && <ErrorNote text={m.error} />}
            </div>
          ))}
        </div>
      </div>
      <div className="shrink-0 border-t p-3">
        {work && <WorkBar view={work} onPause={pause} onResume={() => resume()} onEnd={end} />}
        {picked && (
          <div className="text-muted-foreground mb-2 flex items-center gap-1.5 rounded border-l-2 pl-2 text-xs">
            <span className="min-w-0 flex-1 truncate">引用选中内容：{clip(picked, 40)}</span>
            <button aria-label="取消引用" className="hover:text-foreground shrink-0" onClick={() => setPicked('')}><X className="size-3" /></button>
          </div>
        )}
        <div className="relative flex items-end gap-2">
          <SlashMenu id={menuId} items={menu.items} active={menu.active} onHover={menu.setAt} onPick={pick} />
          <Textarea
            ref={input$}
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => {
              if (menu.onKeyDown(e)) return
              // 输入法选词时的回车不算发送
              if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); submit() }
            }}
            onBlur={menu.close}
            aria-haspopup={editing ? 'listbox' : undefined}
            aria-controls={menu.items.length ? menuId : undefined}
            aria-activedescendant={menu.items.length ? `${menuId}-${menu.active}` : undefined}
            placeholder={waiting ? '补充说明，发送后接着做' : inputPlaceholder}
            aria-label={editing ? '告诉 Agent 怎么改' : '问关于这篇论文的问题'}
            className="max-h-40 min-h-9 resize-none py-1.5 text-sm"
            rows={1}
          />
          {state.busy ? (
            <Button size="icon" variant="outline" className="size-9 shrink-0" aria-label="停止" onClick={() => void window.yi.chat.cancel(docId, mode)}><Square className="size-3.5" /></Button>
          ) : (
            <Button size="icon" className="size-9 shrink-0" aria-label="发送" disabled={!sendable} onClick={submit}><Send className="size-4" /></Button>
          )}
        </div>
      </div>
    </div>
  )
}
