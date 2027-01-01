/**
 * 对话 Agent 的会话管理（依赖 Electron：文档库路径、设置、PDF 页面）。
 * 日志只记轮数、工具次数、耗时与状态，不记对话和稿子的内容。
 */
import { SAID } from '@shared/scribe'
import { notify, waitingForUser } from '../notify'
import { noticeOf } from './notice'
import { headingAt, patchOf, sectionAt, type NoteDraft, type NoteEdit } from '@shared/notes'
import { reasonOf } from '../reason'
import { randomUUID } from 'node:crypto'
import { constants, copyFile, mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { extname, join } from 'node:path'
import { pairChanges, paragraphDiff, rebase } from '@shared/diff'
import type { Mark } from '@shared/marks'
import type { ChatActivity, Capture, ChatEvent, ChatMode, ChatRequest, ChatResult, LearnResult, MarkEvent, SandboxAsk, Preference, QuickRequest, StoredChatMessage, Wrote } from '@shared/types'
import { configured } from '../llm'
import { callWeb } from '../web'
import { webTools } from './web-tools'
import { logger } from '../log'
import { atomicWrite, docPath, libraryDir } from '../library'
import { readBaseline, writeBaseline } from '../baseline'
import { listPreferences, rememberPreference } from '../memory'
import { preferenceSection } from '../memory-store'
import { agentOf } from '../models'
import { getSettings } from '../settings'
import { PdfPages } from '../pdfpages'
import { handoverTool, otherChatTool, rememberTool } from './chat-tools'
import { citeFinder } from '../cite-pages'
import { settleCites } from '@shared/cite'
import { addNoteImage, applyNote, changeNote, changeMarks, listMarks, readNotes } from '../marks'
import { captureFrom, dropUnused } from '../capture'
import { isCodex } from '../llm'
import { codexBin } from '../codex/server'
import { openBox } from '../scribe/box'
import { sandboxTools } from './sandbox-tools'
import { PageFinder } from '../figures'
import { captureTools, describeMarks, studyTools } from './study-tools'
import { noteTools } from './note-tools'
import { htmlTools, type HtmlDraft } from './html-tools'
import { addHtml, readHtml } from '../embeds'
import { checkHtml } from '../embed-check'
import { dropStore } from './durable'
import { ASK_SYSTEM, CHAT_SYSTEM, LEARN_SYSTEM, OTHER, QUICK_SYSTEM, REPLY_SYSTEM, chatStore, createChatAgent, learnPrompt, resumeNote, runTurn, type ChatAgent } from './chat-core'
import { runAgent } from './run'
import { pageTools, type PageSource } from './page-tools'
import { imageTools } from './image-tools'
import { MIME, VIEWABLE, applyImage, assetFile, listImages, undoImage } from '../images'
import { imageEngine } from '../image-engine'
import { digest, routeWorkflow, runWorkflow, STOP, type WorkflowMode } from './workflow'
import { quickPrompt } from '@shared/quick'
import { grow, type LiveRun } from '@shared/live'
import { parseCommand, plainWords, type PauseReason, type WorkView } from '@shared/work'

const log = logger('chat')

interface Session {
  chat: ChatAgent
  conf: ReturnType<typeof agentOf>
  prefs: string
  /** 以前的对话没存进 Agent 自己的库：第一条消息前附上界面上的记录 */
  resume?: string
  busy: boolean
}

const IMAGE_EDITS = new Set(['crop_image', 'trim_image', 'rotate_image', 'flip_image', 'resize_image', 'undo_image'])

/** 提问和修改各有各的对话，互不影响，也能同时进行。 */
const keyOf = (id: string, mode: ChatMode) => id + '|' + mode
const sessions = new Map<string, Session>()

export interface ChatDeps {
  /** 这篇文档正在转换、复核或翻译时不能改稿 */
  busy(id: string): boolean
  emit(event: ChatEvent): void
  emitMark(event: MarkEvent): void
}

/** 正在处理的每一轮到目前为止的过程；窗口关掉时没人记，重新打开就靠它补上 */
const lives = new Map<string, { req: ChatRequest; run: LiveRun }>()
function tell(deps: Pick<ChatDeps, 'emit'>, event: ChatEvent) {
  const run = lives.get(keyOf(event.id, event.mode))?.run
  if (run && event.type === 'step') run.doing = event.doing
  else if (run) run.reply = grow(run.reply, event)
  deps.emit(event)
}
/** 和后面的进度走同一条通道，先后不会乱 */
export function attach(id: string, deps: Pick<ChatDeps, 'emit'>, mode: ChatMode = 'edit'): boolean {
  const run = lives.get(keyOf(id, mode))?.run
  if (run) deps.emit({ id, mode, type: 'live', run })
  return !!run
}

const exists = (file: string) => stat(file).then(() => true, () => false)
const chatDir = async (id: string, mode: ChatMode = 'edit') => join(await docPath(id), mode === 'edit' ? '.chat' : '.chat-ask')

const onWeb = (id: string, said: () => string) => webTools(callWeb, async () => [said(), ...(await history(id, 'ask')).map((m) => m.text), await readNotes(id)].join('\n'))

/** 一直没放进笔记的网页草稿，过一周就不留了 */
async function sweep(drafts: string) {
  for (const name of await readdir(drafts).catch(() => [])) {
    const file = join(drafts, name)
    if (Date.now() - (await stat(file)).mtimeMs > 7 * 86_400_000) await rm(file, { force: true })
  }
}

async function open(id: string, deps: ChatDeps, mode: ChatMode): Promise<Session> {
  const settings = await getSettings()
  const conf = agentOf(settings)
  const existing = sessions.get(keyOf(id, mode))
  if (existing) {
    // 设置里换了模型：正在答的说完，从下一句起用新的
    if (!existing.busy && configured(conf)) { existing.chat.conf = conf; existing.conf = conf }
    return existing
  }
  if (!configured(conf)) throw new Error('请先在设置中配置 Agent 模型')
  const dir = await chatDir(id, mode)
  const prefs = mode === 'edit' ? preferenceSection(await listPreferences()) : '' // 偏好管的是怎么整理稿子，提问用不上
  const remember = rememberTool((text) => rememberPreference(text, 'chat'), (preference) => tell(deps, { id, mode, type: 'remembered', preference }))
  const resume = await exists(chatStore(dir)) ? '' : resumeNote(await history(id, mode))
  const folder = await docPath(id)
  const images = imageTools({
    list: async () => listImages(folder, await readFile(join(dir, 'doc.md'), 'utf8').catch(() => '')),
    view: async (file) => {
      const { abs, base } = await assetFile(folder, file, VIEWABLE)
      const ext = extname(base).toLowerCase()
      // 太大的图缩小了再给模型看（接口对图片尺寸有要求），所以把原图尺寸和缩放关系告诉它
      const r = await imageEngine.run(await readFile(abs), ext, { op: 'view', maxEdge: 2048 })
      const scaled = r.width !== r.srcWidth
      return { data: r.data.toString('base64'), mimeType: MIME[ext], note: `assets/${base}：原图 ${r.srcWidth}×${r.srcHeight} 像素${scaled ? `（为便于查看缩小到 ${r.width}×${r.height} 显示；坐标请按原图像素给，或改用 ratio 比例）` : ''}` }
    },
    edit: (file, op) => applyImage(folder, file, op, imageEngine),
    undo: (file) => undoImage(folder, file, imageEngine),
    onEdited: (edit) => tell(deps, { id, mode, type: 'image', edit })
  })
  /** 写进笔记的引文补成整句、收成带页码的出处 */
  const cited = async (edit: NoteEdit): Promise<NoteEdit> => {
    if (edit.type === 'layout' || !edit.text.includes('](#quote)')) return edit
    const docs = await Promise.all(['doc.md', OTHER[mode]].map((f) => readFile(join(dir, f), 'utf8').catch(() => '')))
    return { ...edit, text: await settleCites(edit.text, citeFinder(id, docs)).catch(() => edit.text) }
  }
  const wroteNote = (edit: NoteEdit, r: { before: string; after: string }) => {
    const patch = patchOf(r.before, r.after)
    const place = { under: headingAt(r.after, patch), within: sectionAt(r.after, patch) }
    const wrote: Wrote = edit.type === 'layout' ? { what: 'note', text: '', layout: true, ...place, patch } : { what: 'note', text: edit.text, ...place, patch }
    deps.emitMark({ id, type: 'notes', edit, ...r, mode, wrote })
    tell(deps, { id, mode, type: 'wrote', ...wrote })
  }
  const study = studyTools({
    id: randomUUID,
    doc: () => readFile(join(dir, 'doc.md'), 'utf8'),
    marks: () => listMarks(id),
    side: () => (mode === 'ask' && lives.get(keyOf(id, mode))?.req.translated ? 'translated' : 'source'),
    addMark: async (mark) => {
      await changeMarks(id, { type: 'add', mark })
      deps.emitMark({ id, type: 'marks', op: { type: 'add', mark } })
      tell(deps, { id, mode, type: 'wrote', what: 'mark', text: mark.quote.slice(0, 200), ref: mark.id })
    },
    notes: () => readNotes(id),
    editNotes: async (raw) => {
      const edit = await cited(raw)
      wroteNote(edit, await applyNote(id, edit))
    }
  })
  const changeNotes = async (change: (text: string) => string) => {
    const r = await changeNote(id, change)
    if (r.before === r.after) return
    wroteNote({ type: 'layout', from: r.before, text: r.after }, r)
  }
  const drafts = join(dir, 'html')
  const pages = [...noteTools({ notes: () => readNotes(id), changeNotes }), ...htmlTools({
    notes: () => readNotes(id),
    editNotes: async (edit) => wroteNote(edit, await applyNote(id, edit)),
    changeNotes,
    addHtml: (title, html) => addHtml(id, title, html),
    readHtml: (path) => readHtml(id, path),
    draft: (name) => readFile(join(drafts, name + '.json'), 'utf8').then((t) => JSON.parse(t) as HtmlDraft).catch(() => null),
    saveDraft: async (name, draft) => {
      if (!draft) return rm(join(drafts, name + '.json'), { force: true })
      await mkdir(drafts, { recursive: true })
      await atomicWrite(join(drafts, name + '.json'), JSON.stringify(draft))
    },
    check: (html, act) => checkHtml(id, html, act)
  })]
  if (mode === 'ask') await sweep(drafts)
  const other = otherChatTool(mode, () => history(id, mode === 'edit' ? 'ask' : 'edit'))
  const hand = handoverTool({
    blocked: () => (deps.busy(id) ? '这篇文档正在转换、复核或翻译，现在改不了稿子。告诉用户等它做完再说一次。' : ''),
    hand: (h) => { const req = lives.get(keyOf(id, 'ask'))?.req; tell(deps, { id, mode: 'ask', type: 'handed', handed: { ...h, id: randomUUID(), quote: h.quote ?? req?.selection, said: req?.message ?? '' } }) }
  })
  const base = mode === 'edit' ? [remember, other, ...images, ...study] : [hand, other, ...images.filter((t) => t.name === 'list_images' || t.name === 'view_image'), ...study, ...pages, ...onWeb(id, () => { const req = lives.get(keyOf(id, mode))?.req; return `${req?.message}\n${req?.selection}\n${req?.text}` })]
  const session: Session = { conf, chat: createChatAgent(conf, dir, prefs, base, mode === 'edit' ? CHAT_SYSTEM : ASK_SYSTEM), prefs, resume: resume || undefined, busy: false }
  sessions.set(keyOf(id, mode), session)
  return session
}

type Checkpoint = { req: ChatRequest; mode: Exclude<WorkflowMode, 'plain'>; version: string; state: 'running' | 'stopped' | 'done'; result?: ChatResult; view?: WorkView; ask?: string; /** 还没开始就暂停了：那之前插的话 */ said?: string }
/** 用户按了继续：draft 是上次做到一半的稿子还要不要，text 是用户去掉几处以后的那一份，said 是补充的话 */
interface Again { draft: boolean; text?: string; said: string; /** 上次还没交给模型就停了：当新的一句重新问 */ fresh?: boolean }
const checkpointFile = async (id: string) => join(await chatDir(id), 'workflow.json')
const readCheckpoint = async (id: string): Promise<Checkpoint | undefined> => readFile(await checkpointFile(id), 'utf8').then(JSON.parse).catch(() => undefined)
const STEPS = 'workflow-steps.json' // 步骤的最新进度；突然退出时靠它知道做到哪
const STORE = 'workflow.sqlite' // 目标和任务自己的库，和随口聊的分开：停着的时候说话不会惊动它
const DRAFT = 'workflow.md' // 停下时的半成品；之后随便聊几句会改掉 doc.md，所以另存一份

/** 正在答的这一句。答到一半退出了，下次打开能接着答；窗口关着时答完的，打开时补上 */
type Turn = { req: ChatRequest; version: string; state: 'running' | 'cut' | 'done'; result?: ChatResult; /** 问题交给模型了没有；没有的话接着答时要重新问 */ begun?: boolean; /** 还没交给模型的补充 */ said?: string }
const turnFile = async (id: string, mode: ChatMode) => join(await chatDir(id, mode), 'turn.json')
const readTurn = async (id: string, mode: ChatMode): Promise<Turn | undefined> => readFile(await turnFile(id, mode), 'utf8').then(JSON.parse).catch(() => undefined)
const saveTurn = async (id: string, mode: ChatMode, turn: Turn | null) => turn ? atomicWrite(await turnFile(id, mode), JSON.stringify(turn)) : rm(await turnFile(id, mode), { force: true })

/** 正在做的目标和任务，键是文档 id */
const works = new Map<string, WorkView>()
const showWork = (id: string, deps: Pick<ChatDeps, 'emit'>, view: WorkView | null) => {
  if (view) works.set(id, view)
  else works.delete(id)
  deps.emit({ id, mode: 'edit', type: 'work', work: view })
}
const held = (view: WorkView, pausedBy: PauseReason): WorkView => ({ ...view, state: 'paused', pausedBy, spent: view.spent + Math.max(0, Date.now() - view.startedAt) })
const pauseOf = (stopped: string): PauseReason =>
  stopped === '已停止' ? 'you' : stopped === STOP.blocked || stopped === STOP.input ? 'input' : stopped === STOP.stuck ? 'stuck' : 'error'

export async function work(id: string): Promise<WorkView | null> {
  const live = works.get(id)
  if (live) return live
  const saved = await readCheckpoint(id)
  // 记着「正在做」却没在跑：上次退出后没能接上，当作暂停
  return saved?.view && saved.state !== 'done' ? { ...saved.view, state: 'paused' } : null
}

/** 侧边栏要知道这一篇眼下在干什么 */
export const activity = (id: string) => ({ ask: running.has(keyOf(id, 'ask')), edit: running.has(keyOf(id, 'edit')), allow: answers.has(id), work: works.get(id) })

const running = new Map<string, Promise<ChatResult>>()
/** 正在按暂停的：停下时留着进度 */
const pausing = new Set<string>()
/** 正在跑的那一轮，往里插话用 */
const steers = new Map<string, (text: string) => Promise<void>>()
/** 还没开始就插的话，开始了马上交给它 */
const early = new Map<string, string[]>()
const controllers = new Map<string, AbortController>()
export const isActive = (id: string, mode: ChatMode = 'edit') => running.has(keyOf(id, mode))

/** 看 PDF 要开一个隐藏窗口（几百毫秒）：等 Agent 真要看时才开，这条消息处理完就关。 */
function lazyPages(id: string) {
  let opening: Promise<PdfPages> | undefined
  let opened: PdfPages | undefined
  let finder: PageFinder | undefined
  const ready = () => (opening ??= PdfPages.open(id).then((p) => (opened = p), (e) => { opening = undefined; throw e }))
  const source: PageSource = {
    get pages() { return opened?.pages ?? 0 },
    ready,
    text: async (n) => (await ready()).text(n),
    image: async (n, width) => (await ready()).image(n, width)
  }
  return {
    source, ready,
    finder: async () => { const p = await ready(); return (finder ??= new PageFinder({ pages: p.pages, layout: (n) => p.layout(n) })) },
    close: async () => { const p = await opening?.catch(() => undefined); await p?.close().catch(() => {}) }
  }
}

/** 等用户点头的联网请求，和这次运行里放行过的网站（只对那一篇有效） */
const answers = new Map<string, (allow: boolean) => void>()
const allowed = new Map<string, Set<string>>()
export const answer = (id: string, allow: boolean) => answers.get(id)?.(allow)

/** 提问这一轮用的沙箱：工作文件夹在提问对话的目录里，用到才开，这一轮完了就关 */
function researchBox(id: string, conf: ReturnType<typeof agentOf>, deps: ChatDeps, signal: AbortSignal) {
  const codex = isCodex(conf)
  const hosts = allowed.get(id) ?? allowed.set(id, new Set()).get(id)!
  const refused = new Set<string>()
  const waiting = new Map<string, Promise<boolean>>()
  let turn: Promise<unknown> = Promise.resolve()
  /** 一次只问一个 */
  const ask = (what: SandboxAsk) => {
    const asked = turn.then(() => new Promise<boolean>((resolve) => {
      if (signal.aborted) return resolve(false)
      const answered = waitingForUser(id, what.host ? `等你决定能不能联网访问 ${what.host}` : '有一条命令在等你同意')
      const finish = (allow: boolean) => { answered(); signal.removeEventListener('abort', no); answers.delete(id); tell(deps, { id, mode: 'ask', type: 'ask', ask: null }); resolve(allow) }
      const no = () => finish(false)
      signal.addEventListener('abort', no, { once: true })
      answers.set(id, finish)
      tell(deps, { id, mode: 'ask', type: 'ask', ask: what })
    }))
    turn = asked
    return asked
  }
  const shrink = async (image: Buffer, ext: string) => (await imageEngine.run(image, ext, { op: 'view', maxEdge: 1200 })).data
  return sandboxTools({
    box: async () => {
      const bin = (codex && (await codexBin())) || undefined
      if (codex && !bin) throw new Error('这台电脑上没有找到 Codex')
      const dir = await chatDir(id, 'ask')
      const box = await openBox(join(dir, 'work'), join(dir, 'stage'), shrink, bin)
      // 沙箱里它是只读的，从外面放进去；已经有的不覆盖
      await copyFile(await docPath(id, '00_original.pdf'), join(box.root, 'paper.pdf'), constants.COPYFILE_EXCL).catch(() => {})
      return box
    },
    openPdf: (data) => PdfPages.openData(data),
    addImage: (data) => addNoteImage(id, data),
    shrink,
    ask,
    allow: (host, command) => {
      if (hosts.has(host)) return Promise.resolve(true)
      if (refused.has(host)) return Promise.resolve(false)
      let asked = waiting.get(host)
      if (!asked) waiting.set(host, asked = ask({ host, command }).then((ok) => { (ok ? hosts : refused).add(host); waiting.delete(host); return ok }))
      return asked
    },
    asking: async () => (await Promise.all([...waiting].map(async ([host, reply]) => `${host}：${await reply ? '已同意' : '不同意'}`))).join('；')
  }, codex)
}

export const dropCaptures = async (id: string, files: string[], keep = '') => dropUnused(await docPath(id), files, keep)

async function versionOf(id: string, file?: string) {
  if (!file || file.includes('/') || file.includes(String.fromCharCode(92)) || !file.toLowerCase().endsWith('.md')) return ''
  const text = await readFile(await docPath(id, file), 'utf8').catch(() => null)
  const pdf = await stat(await docPath(id, '00_original.pdf')).catch(() => null)
  const folder = await docPath(id)
  const source = (await readdir(folder).catch(() => [])).find((name) => name.endsWith('_source.md'))
  const raw = source ? await readFile(join(folder, source), 'utf8').catch(() => null) : null
  return text === null ? '' : digest(JSON.stringify([text, raw, pdf?.size, pdf?.mtimeMs]))
}

export function send(id: string, req: ChatRequest, deps: ChatDeps, chatMode: ChatMode = 'edit', resume?: Checkpoint, again?: Again): Promise<ChatResult> {
  const key = keyOf(id, chatMode)
  if (running.has(key)) return Promise.reject(new Error('上一条还在处理'))
  const controller = new AbortController()
  controllers.set(key, controller)
  const message = resume?.ask ?? (again ? again.said || '继续' : req.message)
  lives.set(key, { req: { ...req, message }, run: { message, prompt: resume || again ? undefined : req.prompt, quote: req.selection, from: req.handed?.id, doing: '思考中', reply: {} } })
  let how: 'done' | 'stopped' | 'failed' = 'failed'
  const startedAt = Date.now()
  const run = execute(id, req, deps, controller, chatMode, resume, again).then((r) => {
    how = !r.stopped ? 'done' : r.stopped === '已停止' || r.paused ? 'stopped' : 'failed' // 停着的任务自己有状态
    const notice = noticeOf(r, chatMode, Date.now() - startedAt)
    if (notice) notify(notice.kind, id, notice.body)
    return r
  }, (e) => {
    notify('notifyTrouble', id, `${chatMode === 'ask' ? '回答' : '修改'}没有完成：${reasonOf(e).slice(0, 120)}`)
    throw e
  }).finally(() => {
    running.delete(key)
    controllers.delete(key)
    lives.delete(key)
    steers.delete(key)
    early.delete(key)
    deps.emit({ id, mode: chatMode, type: 'end', how })
  })
  running.set(key, run)
  tell(deps, { id, mode: chatMode, type: 'step', doing: '思考中' })
  return run
}

async function execute(id: string, req: ChatRequest, deps: ChatDeps, controller: AbortController, chatMode: ChatMode, resume?: Checkpoint, again?: Again): Promise<ChatResult> {
  const editing = chatMode === 'edit'
  if (again?.fresh) again = undefined
  if (editing && deps.busy(id)) throw new Error('这篇文档正在转换、复核或翻译，稍后再和 Agent 对话')
  if (!req.message.trim()) throw new Error('请输入内容')
  const session = await open(id, deps, chatMode)
  if (controller.signal.aborted) return { reply: '', stopped: '已停止' }
  if (session.busy) throw new Error('上一条还在处理')
  session.busy = true
  const t = performance.now()
  const pages = lazyPages(id)
  const captured: Capture[] = []
  const sandbox = editing ? undefined : researchBox(id, session.chat.conf, deps, controller.signal)
  // 写笔记的草稿：每 60ms 最多推一次；写完、出错或停止都要撤掉
  let drafting = false
  let draftAt = 0
  const onNoteDraft = (draft: NoteDraft | null) => {
    const now = performance.now()
    if (draft ? now - draftAt < 60 : !drafting) return
    draftAt = draft ? now : 0
    drafting = !!draft
    deps.emitMark({ id, type: 'note-draft', draft })
  }
  let checkpoint = resume
  let turn: Turn | undefined
  let saving = Promise.resolve() // 步骤按先后存
  /** 目标或任务没做完就停下：存好进度和半成品，等用户继续 */
  const pause = async (out: ChatResult, by: PauseReason): Promise<ChatResult> => {
    const result = { ...out, paused: by }
    const view = held(works.get(id) ?? checkpoint!.view!, by)
    await copyFile(join(session.chat.dir, 'doc.md'), join(session.chat.dir, DRAFT)).catch(() => {})
    await atomicWrite(await checkpointFile(id), JSON.stringify({ ...checkpoint, state: 'stopped', result, view, said: [checkpoint!.said, ...(early.get(keyOf(id, 'edit')) ?? [])].filter(Boolean).join('\n') || undefined }))
    works.delete(id) // 之后以落盘的为准
    tell(deps, { id, mode: 'edit', type: 'work', work: view })
    return result
  }
  /** 普通的一句按了暂停：记下来，等用户继续 */
  const cutShort = async (was: Turn, out: ChatResult): Promise<ChatResult> => {
    const said = [was.said, ...(early.get(keyOf(id, chatMode)) ?? [])].filter(Boolean).join('\n')
    await saveTurn(id, chatMode, { ...was, state: 'cut', said: said || undefined })
    return { ...out, cut: true }
  }
  try {
    if (resume && await versionOf(id, req.file) !== resume.version) {
      const result = { reply: '', stopped: '文档版本已变化，未恢复任务' }
      await atomicWrite(await checkpointFile(id), JSON.stringify({ ...resume, state: 'done', result }))
      await dropWork(session.chat.dir)
      showWork(id, deps, null)
      return result
    }
    const dir = session.chat.dir
    const version = resume?.version ?? (editing ? await versionOf(id, req.file) : '')
    if (!resume) {
      await mkdir(dir, { recursive: true })
      if (!again?.draft) await atomicWrite(join(dir, 'doc.md'), req.text)
      turn = { req, version, state: 'running', begun: !!again, said: again?.said || undefined }
      await saveTurn(id, chatMode, turn)
    }
    const prefs = editing ? preferenceSection(await listPreferences()) : ''
    // 用户在设置里改过偏好：告诉 Agent 最新的
    const note = (session.resume ?? (editing ? await asideWork(id) : resumeNote(req.carried ?? []))) + (prefs !== session.prefs ? `（用户当前启用的偏好已更新：${prefs.trim() || '没有偏好'}）\n\n` : '')
    /** 话已经交给模型了 */
    const begin = (steer: (text: string) => Promise<void>) => {
      const key = keyOf(id, chatMode)
      session.resume = undefined
      session.prefs = prefs
      if (turn) {
        turn = { ...turn, begun: true, said: undefined }
        const now = turn
        saving = saving.then(() => saveTurn(id, chatMode, now)).catch(() => {})
      }
      if (checkpoint) checkpoint = { ...checkpoint, said: undefined }
      steers.set(key, steer)
      const words = early.get(key)
      early.delete(key)
      if (words) void steer(words.map(interjected).join('')).catch(() => log.warn('开始前插的话没有交到'))
    }
    const folder = await docPath(id)
    const source = (await readdir(folder)).find((n) => n.endsWith('_source.md'))
    // 有停着的目标时，随口说的话只当普通消息，不另起一个把它顶掉；明写 /goal 才换
    const paused = editing && !resume && (await readCheckpoint(id))?.state === 'stopped'
    const mode = resume?.mode ?? (!editing || again || (paused && !/^\/goal\s/i.test(req.message.trim())) ? 'plain' as const : await routeWorkflow(session.conf, req.message.trim(), resumeNote(await history(id)), !!req.selection, controller.signal).catch(() => 'plain' as const))
    controller.signal.throwIfAborted()
    if (mode !== 'plain' && turn) { turn = undefined; await saveTurn(id, chatMode, null) }
    const store = join(dir, STORE)
    const objective = plainWords(req.message)
    if (resume) {
      const view: WorkView = { ...(resume.view ?? { file: req.file, title: objective, goal: mode !== 'tasks', steps: [], spent: 0 }), state: 'running', pausedBy: undefined, startedAt: Date.now() }
      checkpoint = { ...resume, req, state: 'running', result: undefined, view }
      if (again) {
        await mkdir(dir, { recursive: true })
        const kept = again.draft && again.text === undefined && await copyFile(join(dir, DRAFT), join(dir, 'doc.md')).then(() => true, () => false)
        if (!kept) await atomicWrite(join(dir, 'doc.md'), (again.draft ? again.text : undefined) ?? req.text)
      }
      await atomicWrite(await checkpointFile(id), JSON.stringify(checkpoint))
      showWork(id, deps, view)
    } else if (editing && !(paused && mode === 'plain')) {
      await mkdir(dir, { recursive: true })
      await dropStore(store)
      await rm(join(dir, 'workflow.jsonl'), { force: true }) // 0.4 之前的进度
      await rm(await checkpointFile(id), { force: true })
      await rm(join(dir, DRAFT), { force: true })
      await rm(join(dir, STEPS), { force: true })
      if (mode === 'plain') works.delete(id)
      else {
        await atomicWrite(join(dir, 'doc.md'), req.text)
        const view: WorkView = { file: req.file, title: objective, goal: mode !== 'tasks', steps: [], state: 'running', startedAt: Date.now(), spent: 0 }
        checkpoint = { req, mode, version, state: 'running', view }
        await atomicWrite(await checkpointFile(id), JSON.stringify(checkpoint))
        showWork(id, deps, view)
      }
    }
    const hasPdf = await stat(join(folder, '00_original.pdf')).then(() => true, () => false)
    const tools = [...(sandbox?.tools ?? []), ...(!hasPdf ? [] : [...pageTools(pages.source, new Map()), ...(editing ? captureTools({
      ready: pages.ready,
      ...captureFrom(folder, { finder: pages.finder, crop: async (page, rect) => (await pages.ready()).crop(page, rect) }),
      onCaptured: (capture) => { captured.push(capture) }
    }) : [])])]
    const handover = again && (again.draft ? '' : '\n稿子在暂停期间改过，一切以现在的 doc.md 为准，之前核对过的地方也要按它重看。') + (again.draft && again.text !== undefined ? '\n用户看过做到一半的稿子，去掉了其中几处改动；现在的 doc.md 是去掉以后的，不要再改回去。' : '') + (resume ? await sincePause(id) : '') + (again.said ? '\n用户现在补充说：\n' + again.said : '')
    // 「提问」转来、用户没点过头的，不给动图片文件的工具：图片一改就生效
    const base = req.handed && !req.handed.images ? session.chat.base.filter((tool) => !IMAGE_EDITS.has(tool.name)) : session.chat.base
    let result = await runTurn({ ...session.chat, base }, {
      req: checkpoint ? { ...req, message: objective } : req,
      note: mode === 'plain' ? note : resumeNote(await history(id)),
      rawFile: source ? join(folder, source) : undefined,
      tools,
      preserveDraft: !!checkpoint || (editing && !!again?.draft),
      again: checkpoint ? undefined : handover,
      run: mode === 'plain' ? undefined : (prompt, onEvent) => runWorkflow({
        conf: session.conf, cwd: dir, store, system: CHAT_SYSTEM + prefs,
        prompt, objective, mode, resume: handover, readable: ['doc.md', ...(source ? ['raw.md'] : []), ...(req.translated ? [OTHER.edit] : [])], editable: 'doc.md',
        tools: [...base.filter((tool) => !['read', 'edit'].includes(tool.name)), ...tools],
        signal: controller.signal, onEvent, onLive: begin, onSteps: (steps) => {
          const view = works.get(id)
          if (!view) return
          showWork(id, deps, { ...view, steps })
          saving = saving.then(() => atomicWrite(join(dir, STEPS), JSON.stringify(steps))).catch(() => {})
        }
      }),
      signal: controller.signal,
      keep: () => pausing.has(keyOf(id, chatMode)),
      restate: !!again?.said,
      onLive: begin,
      onTurn: (has) => {
        for (const said of lives.get(keyOf(id, chatMode))?.run.reply.waiting ?? [])
          if (has(interjected(said.label))) tell(deps, { id, mode: chatMode, type: 'activity', activity: { ...said, status: 'succeeded', finishedAt: Date.now() } })
      },
      onText: (delta) => tell(deps, { id, mode: chatMode, type: 'text', delta }),
      onRetract: () => tell(deps, { id, mode: chatMode, type: 'retract' }),
      onStep: (doing) => tell(deps, { id, mode: chatMode, type: 'step', doing }),
      onActivity: (activity) => tell(deps, { id, mode: chatMode, type: 'activity', activity }),
      onNoteDraft
    })
    if (checkpoint && version && result.proposal !== undefined && await versionOf(id, req.file) !== version) {
      result = { ...result, proposal: undefined, stopped: '文档版本已变化，改动已过期' }
    }
    // 试截的、没插进稿子的图不留着
    const used = captured.filter((c) => result.proposal?.includes(c.file))
    for (const capture of used) tell(deps, { id, mode: chatMode, type: 'capture', capture })
    log.info(`${editing ? '修改' : '提问'}对话 ${Math.round(performance.now() - t)}ms：${result.turns} 轮，工具 ${JSON.stringify(result.toolCalls)}，${result.proposal ? '有改动' : '无改动'}${result.stopped ? '，' + result.stopped.split('：')[0] : ''}`) // 接口返回的原因可能带着对话内容，不进日志
    const { turns: _t, toolCalls: _c, ...said } = result
    const handed = lives.get(keyOf(id, chatMode))?.run.reply.handed // 窗口关着时答完的，靠它补上
    const rest: ChatResult = handed ? { ...said, handed } : said
    if (!checkpoint) {
      await saving
      if (rest.stopped === '已停止' && pausing.has(keyOf(id, chatMode))) return await cutShort(turn!, rest)
      await saveTurn(id, chatMode, rest.stopped === '已停止' ? null : { ...turn!, state: 'done', result: rest })
      return rest
    }
    if (rest.stopped && !rest.stopped.startsWith('文档版本')) return await pause(rest, pauseOf(rest.stopped))
    const view = works.get(id)
    const out: ChatResult = rest.stopped || !view ? rest : { ...rest, finished: { goal: view.goal, tasks: view.steps.length } }
    await atomicWrite(await checkpointFile(id), JSON.stringify({ ...checkpoint, state: 'done', result: out }))
    await saving
    await dropWork(dir)
    showWork(id, deps, null)
    return out
  } catch (e) {
    await saving
    if (turn && controller.signal.aborted && pausing.has(keyOf(id, chatMode))) return await cutShort(turn, { reply: '', stopped: '已停止' })
    if (turn) await saveTurn(id, chatMode, controller.signal.aborted ? null : { ...turn, state: 'done', result: { reply: '', stopped: reasonOf(e) } }).catch(() => {})
    if (controller.signal.aborted) return checkpoint?.view ? await pause({ reply: '', stopped: '已停止' }, 'you') : { reply: '', stopped: '已停止' }
    log.warn('对话出错')
    if (checkpoint?.view) return await pause({ reply: '', stopped: reasonOf(e) }, 'error')
    throw new Error(reasonOf(e))
  } finally {
    onNoteDraft(null)
    await saving
    if (captured.length) await dropCaptures(id, captured.map((c) => c.file), await readFile(join(session.chat.dir, 'doc.md'), 'utf8').catch(() => '')).catch(() => {})
    await pages.close()
    await sandbox?.close()
    session.busy = false
  }
}

/** 目标和任务另有自己的库，随口聊的这边不知道做过什么：上一条是它们的，就把那几句附上 */
async function asideWork(id: string) {
  const all = await history(id)
  const work = (m: StoredChatMessage) => !!(m.paused || m.finished)
  if (!all.length || !work(all.at(-1)!)) return ''
  return resumeNote(all.slice(all.findLastIndex((m) => m.role === 'agent' && !work(m)) + 1))
}

/** 停下之后又聊过的几句 */
async function sincePause(id: string) {
  const all = await history(id)
  const at = all.findLastIndex((m) => m.paused)
  const note = at < 0 ? '' : resumeNote(all.slice(at + 1))
  return note && '\n' + note
}

/** 接着做停下的目标或任务。稿子在暂停期间改过，就从现在的稿子接着做。 */
export async function resumeWork(id: string, req: ChatRequest, keep: boolean | string, deps: ChatDeps): Promise<ChatResult> {
  if (isActive(id)) throw new Error('上一条还在处理')
  const saved = await readCheckpoint(id)
  if (!saved?.view || saved.state === 'done') throw new Error('没有可以继续的目标或任务')
  if (saved.req.file !== req.file) throw new Error('这是在另一份稿子上做的，请打开那一份再继续')
  const same = saved.req.text === req.text
  const next: Checkpoint = { ...saved, version: await versionOf(id, req.file), req: { ...saved.req, text: req.text, translated: req.translated }, ask: req.message }
  const said = [saved.said, parseCommand(req.message) ? '' : req.message.trim()].filter(Boolean).join('\n')
  return send(id, next.req, deps, 'edit', next, { draft: !!keep && same, text: typeof keep === 'string' ? keep : undefined, said })
}

/** 上次没答完就退出了：从断的地方接着答。稿子在这之间改过，就以现在的为准。 */
export async function resumeTurn(id: string, req: ChatRequest, deps: ChatDeps, mode: ChatMode = 'edit'): Promise<ChatResult> {
  if (isActive(id, mode)) throw new Error('上一条还在处理')
  const saved = await readTurn(id, mode)
  if (!saved || saved.state === 'done') throw new Error('没有可以继续的回答')
  if (saved.req.file !== req.file) throw new Error('这是在另一份稿子上问的，请打开那一份再继续')
  // 带着话接着答的，一起告诉它
  const said = [saved.said, req.message.trim() === '继续' ? '' : req.message.trim()].filter(Boolean).join('\n')
  if (saved.begun === false) return send(id, { ...saved.req, text: req.text, translated: req.translated, message: saved.req.message + (said && `\n\n${said}`) }, deps, mode, undefined, { draft: false, said, fresh: true })
  return send(id, { ...saved.req, text: req.text, translated: req.translated }, deps, mode, undefined, { draft: saved.req.text === req.text, said })
}

/** 目标或任务结束了：它自己的库、步骤和半成品不会再用到。清不掉不影响结果，`npm run clean` 能补清 */
async function dropWork(dir: string) {
  await Promise.all([...['workflow.jsonl', DRAFT, STEPS].map((file) => rm(join(dir, file), { force: true })), dropStore(join(dir, STORE))])
    .catch(() => log.warn('任务的过程文件没清掉'))
}

/** 不做了：停下，进度和半成品一并丢掉。 */
export async function endWork(id: string, deps: ChatDeps) {
  await cancel(id)
  const dir = await chatDir(id)
  await rm(join(dir, 'workflow.json'), { force: true })
  await dropWork(dir)
  showWork(id, deps, null)
}

/** 上次退出时还没做完的：停在那里，等用户按继续，不自己接着跑 */
export async function recover(deps: ChatDeps) {
  const dirs = await readdir(await libraryDir(), { withFileTypes: true }).catch(() => [])
  for (const { name: id } of dirs.filter((dir) => dir.isDirectory() && !dir.name.startsWith('.'))) {
    if (isActive(id) || deps.busy(id)) continue
    const saved = await readCheckpoint(id)
    if (saved?.state !== 'running') continue
    const dir = await chatDir(id)
    const last = Math.max(...await Promise.all(['', '-wal'].map((tail) => stat(join(dir, STORE + tail)).then((s) => s.mtimeMs, () => 0)))) // 没在跑的时间不算进用时
    const old: WorkView = saved.view ?? { file: saved.req.file, title: plainWords(saved.req.message), goal: saved.mode !== 'tasks', steps: [], state: 'running', spent: 0, startedAt: last }
    const steps = await readFile(join(dir, STEPS), 'utf8').then(JSON.parse).catch(() => old.steps)
    const view: WorkView = { ...old, steps, state: 'paused', pausedBy: 'you', spent: old.spent + Math.max(0, last - old.startedAt) }
    const result: ChatResult = { reply: '退出 Yi 时停在这里，点「继续」接着做。', stopped: '已停止', paused: 'you' }
    await copyFile(join(dir, 'doc.md'), join(dir, DRAFT)).catch(() => {})
    await atomicWrite(await checkpointFile(id), JSON.stringify({ ...saved, state: 'stopped', result, view })).catch(() => {})
    log.info('上次没做完的任务已暂停，等用户继续')
  }
}

export async function recovered(id: string, mode: ChatMode = 'edit'): Promise<{ request: ChatRequest; result: ChatResult } | null> {
  const key = keyOf(id, mode)
  const active = running.get(key)
  const live = lives.get(key)
  if (active && live) return { request: live.req, result: await active.catch((e): ChatResult => ({ reply: '', stopped: reasonOf(e) })) }
  const done = mode === 'edit' ? await readCheckpoint(id) : undefined
  if (!done?.result) {
    const turn = await readTurn(id, mode)
    if (!turn || turn.state === 'cut') return null
    if (turn.state === 'running') return { request: turn.req, result: { reply: '退出 Yi 时停在这里，点「继续」接着答。', stopped: '已停止', cut: true } }
    const old = turn.result!.proposal && await versionOf(id, turn.req.file) !== turn.version
    return { request: turn.req, result: old ? { reply: turn.result!.reply, stopped: '文档版本已变化，改动已过期' } : turn.result! }
  }
  const result = done.result.proposal && await versionOf(id, done.req.file) !== done.version
    ? { reply: done.result.reply, stopped: '文档版本已变化，改动已过期' } : done.result
  return { request: { ...done.req, message: done.ask ?? done.req.message }, result }
}

export async function acknowledge(id: string, mode: ChatMode = 'edit') {
  const turn = isActive(id, mode) ? undefined : await readTurn(id, mode)
  if (turn?.state === 'done') await saveTurn(id, mode, null)
  else if (turn?.state === 'running') await saveTurn(id, mode, { ...turn, state: 'cut' }) // 还能继续，只是不再补一遍
  if (mode !== 'edit') return
  const saved = await readCheckpoint(id)
  if (saved?.state === 'done') await rm(await checkpointFile(id), { force: true })
  // 停着的还要留着进度，只是那条回复已经在对话里了，不再补一遍
  else if (saved?.state === 'stopped' && saved.result) await atomicWrite(await checkpointFile(id), JSON.stringify({ ...saved, result: undefined }))
}

export async function pause(id: string, mode: ChatMode = 'edit') {
  pausing.add(keyOf(id, mode))
  try { await cancel(id, mode) } finally { pausing.delete(keyOf(id, mode)) }
}

const interjected = (text: string) => `\n\n用户插话：${text}`

/** 做着的时候插一句。插不进去（刚好答完了）返回 false，由界面当成下一句发 */
export async function interject(id: string, text: string, deps: Pick<ChatDeps, 'emit'>, mode: ChatMode = 'edit'): Promise<boolean> {
  const key = keyOf(id, mode)
  const steer = steers.get(key)
  if (!running.has(key) || controllers.get(key)?.signal.aborted || !text.trim()) return false
  const said: ChatActivity = { key: 'said-' + randomUUID(), tool: SAID, label: text.trim(), status: 'running', startedAt: Date.now() }
  tell(deps, { id, mode, type: 'activity', activity: said }) // 模型看到时 onTurn 再说一声
  if (!steer) early.set(key, [...(early.get(key) ?? []), said.label])
  else try { await steer(interjected(said.label)) } catch {
    tell(deps, { id, mode, type: 'activity', activity: { ...said, status: 'failed' } })
    return false
  }
  return true
}

export async function cancel(id: string, mode: ChatMode = 'edit') {
  controllers.get(keyOf(id, mode))?.abort()
  if (mode === 'edit') learners.get(id)?.abort()
  await running.get(keyOf(id, mode))?.catch(() => {})
  if (mode !== 'edit') return
  const saved = await readCheckpoint(id)
  if (saved?.state === 'running') await atomicWrite(await checkpointFile(id), JSON.stringify({ ...saved, state: 'stopped', result: { reply: '', stopped: '已停止' } }))
}

/** 开始新对话：丢掉这篇的会话历史、对话记录和工作副本。 */
export async function reset(id: string, mode: ChatMode = 'edit') {
  await cancel(id, mode)
  sessions.delete(keyOf(id, mode))
  if (mode === 'edit') works.delete(id)
  await rm(await chatDir(id, mode), { recursive: true, force: true }).catch(() => {})
  await saveHistory(id, [], mode)
}

const historyFile = (id: string, mode: ChatMode) => docPath(id, mode === 'edit' ? 'chat.json' : 'chat-ask.json')

export async function history(id: string, mode: ChatMode = 'edit'): Promise<StoredChatMessage[]> {
  try {
    const list = JSON.parse(await readFile(await historyFile(id, mode), 'utf8'))
    return Array.isArray(list) ? list.filter((m) => (m?.role === 'user' || m?.role === 'agent') && typeof m.text === 'string') : []
  } catch {
    return []
  }
}

/** 界面把对话记录交过来落盘；空数组表示清空。 */
export async function saveHistory(id: string, messages: StoredChatMessage[], mode: ChatMode = 'edit') {
  if (messages.length) await atomicWrite(await historyFile(id, mode), JSON.stringify(messages))
  else await rm(await historyFile(id, mode), { force: true })
}

// ── 评论里请 AI 回复 ──
const replies = new Map<string, AbortController>()
export const stopReply = (id: string, mark: string) => { replies.get(id + '/' + mark)?.abort() }

const thread = (mark: Mark, all: Mark[]) => {
  const near = all.filter((m) => m.id !== mark.id && Math.abs(m.pos - mark.pos) < 0.05).slice(0, 8)
  return `用户划中的原话：\n\"\"\"\n${mark.quote}\n\"\"\"\n（前文：…${mark.prefix} ；后文：${mark.suffix}…）\n\n评论：\n${mark.comments.map((c) => `${c.by === 'me' ? '用户' : '你'}：${c.text}`).join('\n')}${near.length ? `\n\n附近的其他批注，供参考：\n${describeMarks(near)}` : ''}\n\n请回复最后一条评论。`
}

/** 只看稿子和原页的一问一答：每次都是新的，不占用右边的对话。停下了返回空的。 */
async function aside(id: string, name: string, what: string, deps: ChatDeps, draft: { text: string; translated?: string }, prepare: () => Promise<{ system: string; message: string }>): Promise<string> {
  const key = id + '/' + name
  if (replies.has(key)) throw new Error('正在回复，请稍等')
  const controller = new AbortController()
  replies.set(key, controller)
  const pages = lazyPages(id)
  const t = performance.now()
  let dir = ''
  try {
    const conf = agentOf(await getSettings())
    if (!configured(conf)) throw new Error('请先在设置中配置 Agent 模型')
    const { system, message } = await prepare()
    dir = await mkdtemp(join(tmpdir(), 'yi-reply-'))
    const hasPdf = await stat(await docPath(id, '00_original.pdf')).then(() => true, () => false)
    const chat = createChatAgent(conf, dir, '', [...(hasPdf ? pageTools(pages.source, new Map()) : []), ...onWeb(id, () => `${message}\n${draft.text}`)], system)
    const say = (delta: string) => deps.emitMark({ id, type: 'reply', mark: name, delta })
    let wrote = false
    const restart = () => { if (wrote) say(''); wrote = false } // 空的一段：前面说的作废，界面清掉重来
    const r = await runTurn(chat, {
      req: { ...draft, message }, signal: controller.signal,
      onStep: restart, onRetract: restart,
      onText: (delta) => { wrote = true; say(delta) }
    })
    if (r.stopped && r.stopped !== '已停止') throw new Error(r.stopped)
    log.info(`${what} ${Math.round(performance.now() - t)}ms：${r.turns} 轮${r.stopped ? '，已停止' : ''}`)
    return r.stopped ? '' : r.reply
  } catch (e) {
    if (controller.signal.aborted) return ''
    log.warn(`${what}出错`)
    throw new Error(reasonOf(e))
  } finally {
    replies.delete(key)
    // 收尾不让界面等
    void Promise.resolve(pages.close()).catch(() => {})
    if (dir) void rm(dir, { recursive: true, force: true }).catch(() => {})
  }
}

/** 答完把回复接在评论后面。 */
export async function reply(id: string, markId: string, text: string, deps: ChatDeps, translated?: string): Promise<void> {
  const said = await aside(id, markId, '评论回复', deps, { text, translated }, async () => {
    const all = await listMarks(id)
    const mark = all.find((m) => m.id === markId)
    if (!mark) throw new Error('这条批注已经不在了')
    return { system: REPLY_SYSTEM, message: thread(mark, all) }
  })
  if (!said) return
  const op = { type: 'comment' as const, id: markId, comment: { id: randomUUID(), by: 'ai' as const, text: said, at: new Date().toISOString() } }
  await changeMarks(id, op)
  deps.emitMark({ id, type: 'marks', op })
}

/** 划一处就地问：不落盘，留不留由用户定。 */
export const quick = (id: string, req: QuickRequest, deps: ChatDeps): Promise<string> =>
  aside(id, req.key, '就地问答', deps, { text: req.text, translated: req.translated }, async () => ({
    system: QUICK_SYSTEM, message: quickPrompt(req)
  }))

/** 用户采纳了 Agent 的改动：这不算用户的手改，基线跟着变。 */
export async function adopt(id: string, before: string, after: string) {
  const folder = await docPath(id)
  const baseline = await readBaseline(folder)
  if (baseline !== null) await writeBaseline(folder, rebase(baseline, before, after))
}

/** 相对复核结果，用户手改了几处。 */
export async function changes(id: string, text: string): Promise<number> {
  const baseline = await readBaseline(await docPath(id))
  return baseline === null ? 0 : pairChanges(paragraphDiff(baseline, text)).length
}

const learners = new Map<string, AbortController>()

/** 这几处手改不用学：把当前稿子当作新的基线，以后只算之后再改的。 */
export async function ignoreChanges(id: string, text: string): Promise<void> {
  if (learners.has(id)) throw new Error('正在学习，请稍等')
  const folder = await docPath(id)
  if (await readBaseline(folder) !== null) await writeBaseline(folder, text)
}

/** 从用户的手改里学偏好：学到的自动记住（可在设置里删）；看过之后把当前稿子当作新的基线，同样的修改不会再学一遍。 */
export async function learn(id: string, text: string, deps: Pick<ChatDeps, 'busy'>): Promise<LearnResult> {
  if (deps.busy(id)) throw new Error('这篇文档正在转换、复核或翻译，稍后再试')
  if (learners.has(id)) throw new Error('正在学习，请稍等')
  const folder = await docPath(id)
  const baseline = await readBaseline(folder)
  const list = baseline === null ? [] : pairChanges(paragraphDiff(baseline, text))
  if (!list.length) return { learned: [], changes: 0 }
  const conf = agentOf(await getSettings())
  if (!configured(conf)) throw new Error('请先在设置中配置 Agent 模型')
  const controller = new AbortController()
  learners.set(id, controller)
  const t = performance.now()
  const learned: Preference[] = []
  const dir = await mkdtemp(join(tmpdir(), 'yi-learn-'))
  try {
    const known = preferenceSection(await listPreferences())
    const r = await runAgent({
      conf,
      system: LEARN_SYSTEM + known,
      prompt: learnPrompt(list),
      cwd: dir,
      readable: [],
      editable: '-',
      tools: [rememberTool((x) => rememberPreference(x, 'chat'), (p) => learned.push(p))],
      maxTurns: Number.MAX_SAFE_INTEGER,
      timeoutMs: 2 ** 31 - 1, // setTimeout 的上限（约 24 天），等于不设限；要停就点停止
      signal: controller.signal
    })
    if (r.stopped) throw new Error(r.stopped)
    await writeBaseline(folder, text)
    log.info(`从手改学习 ${Math.round(performance.now() - t)}ms：${list.length} 处修改，${r.turns} 轮，学到 ${learned.length} 条`)
    return { learned, changes: list.length }
  } catch (e) {
    if (controller.signal.aborted) return { learned, changes: list.length }
    log.warn('从手改学习出错')
    throw e
  } finally {
    learners.delete(id)
    await rm(dir, { recursive: true, force: true }).catch(() => {})
  }
}

/** 文档被删除时释放。 */
export async function dispose(id: string) {
  for (const [key, controller] of replies) if (key.startsWith(id + '/')) controller.abort()
  for (const mode of ['edit', 'ask'] as const) {
    await cancel(id, mode)
    sessions.delete(keyOf(id, mode))
  }
}
