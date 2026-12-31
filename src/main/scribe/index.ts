/**
 * 转录：把 PDF 交给一个 Agent，定好目标，由它自己看页、抄写、裁图，直到说做完。
 * 已有的文档也能重新识别：旧稿子留到新的做完才换，换之前另存一份。
 *它有 bash 和写文件的工具，全部在沙箱里（box.ts）。
 */
import { copyFile, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { basename, extname, join } from 'node:path'
import type { ChatActivity, ChatEvent, ChatReplyPart, Settings } from '@shared/types'
import { grow } from '@shared/live'
import { AT_ONCE, PAPER, SAID, WORKSPACE, type ScribeEvent, type ScribeSnapshot, type ScribeView } from '@shared/scribe'
import { runDurable, type RunEvent } from '../agent/durable'
import { RETRY } from '../agent/model'
import { captureTools } from '../agent/study-tools'
import { describeStep, pageTools } from '../agent/page-tools'
import type { AgentTool } from '../agent/run'
import piGoal from '../agent/vendor/pi-goal'
import { writeBaseline } from '../baseline'
import { captureFrom } from '../capture'
import { catalog } from '../catalog'
import { docLogger } from '../doclog'
import { PageFinder } from '../figures'
import { imageEngine } from '../image-engine'
import { atomicWrite, docPath, newFolderName, readMeta, sha256File, writeMeta } from '../library'
import { configured } from '../llm'
import { preferencePrompt } from '../memory'
import { agentOf, modelName, workerOf } from '../models'
import { notify, waitingForUser } from '../notify'
import { PdfPages } from '../pdfpages'
import { reasonOf, retryWords } from '../reason'
import { getSettings } from '../settings'
import { closeBoxes, openBox, type Box } from './box'
import { DEFAULT_GOAL, DEFAULT_RULES, SCRIBE_SYSTEM, scribePrompt } from './prompt'

type Emit = (event: ScribeEvent) => void
/** hosts：用户放行过的网站，只对这一篇有效 */
/** 开始时用的模型，做到底都是它。只记名字和地址，密钥仍从设置里取 */
type Engine = { claude: string } | { codex: string } | { baseUrl: string; model: string }
interface Saved { view: ScribeView; parts: ChatReplyPart[]; hosts: string[]; engine?: Engine }
interface Doc extends Saved {
  controller?: AbortController
  running?: Promise<void>
  /** 在收尾，来不及插话了 */
  closing?: boolean
  answer?: (allow: boolean) => void
  /** 把还没送到的话送过去；没在跑模型时没有 */
  deliver?: () => Promise<void>
  timer?: NodeJS.Timeout
  /** 工作文件夹的沙箱，同一篇一直用同一个 */
  box?: Promise<Box>
}

const OUTPUT = 4000
/** 连着这么多轮只说话不动手，就停下来等用户 */
const SILENT = 3
const docs = new Map<string, Promise<Doc>>()
const dirOf = (id: string) => docPath(id, '.scribe')
const fileOf = async (id: string) => join(await dirOf(id), 'run.json')

/** 每一篇都从自带的开始；改过的只跟着那一篇 */
export const defaults = () => ({ goal: DEFAULT_GOAL, rules: DEFAULT_RULES })

const fresh = async (id: string): Promise<Doc> => ({ view: { id, state: 'setup', ...defaults(), doing: '', spent: 0 }, parts: [], hosts: [] })
const load = (id: string) => {
  let doc = docs.get(id)
  if (!doc) docs.set(id, doc = (async () => {
    const saved = await readFile(await fileOf(id), 'utf8').then((s) => JSON.parse(s) as Saved).catch(() => null)
    if (!saved) return fresh(id)
    // 上次是退出或崩溃时断开的：停在原处，由用户点继续
    if (saved.view.state === 'running' || saved.view.state === 'queued') Object.assign(saved.view, { state: 'paused', error: undefined })
    return { ...saved, view: { ...saved.view, doing: '', ask: undefined }, parts: settle(saved.parts) }
  })())
  return doc
}
/** 停下了：还在转的步骤标成中断 */
const settle = (parts: ChatReplyPart[]): ChatReplyPart[] => parts.map((p) => (p.type === 'activity' && p.steps.some((s) => s.status === 'running') ? { ...p, steps: p.steps.map((s) => (s.status === 'running' ? { ...s, status: 'interrupted' as const, finishedAt: Date.now() } : s)) } : p))

const save = async (id: string, doc: Doc) => {
  clearTimeout(doc.timer)
  doc.timer = undefined
  await mkdir(await dirOf(id), { recursive: true })
  await atomicWrite(await fileOf(id), JSON.stringify({ view: doc.view, parts: doc.parts, hosts: doc.hosts, engine: doc.engine }))
}
const saveSoon = (id: string, doc: Doc) => { doc.timer ??= setTimeout(() => void save(id, doc).catch(() => {}), 2000) }

const engineOf = (s: Settings): Engine => (s.agentCodex ? { codex: s.agentCodex } : s.agentClaude ? { claude: s.agentClaude } : { baseUrl: s.agentBaseUrl, model: s.agentModel })
/** 以前开始的没记下来：从当时显示的名字认 */
const oldEngine = (using: string, s: Settings): Engine => {
  const claude = /^Claude Code（(\w+)）$/.exec(using)?.[1].toLowerCase()
  return claude ? { claude } : { baseUrl: s.agentBaseUrl, model: using }
}
/** 把设置里的 Agent 模型换成这一篇开始时用的那个；翻译模型没单独填的，跟着它走 */
function lock(s: Settings, engine: Engine): Settings {
  if ('claude' in engine) return { ...s, agentClaude: engine.claude, agentCodex: '' }
  if ('codex' in engine) return { ...s, agentClaude: '', agentCodex: engine.codex }
  if (engine.baseUrl !== s.agentBaseUrl) throw new Error(`这篇是用 ${engine.model} 开始的，它的接口地址已经不在设置里了。把地址改回来再继续，或者重新开始`)
  return { ...s, agentClaude: '', agentCodex: '', agentModel: engine.model }
}

const chosen = (s: Settings) => { const conf = agentOf(s); return conf.model ? modelName(conf) : undefined }
/** 设置改了：还没开始的，页面上写的模型跟着变 */
export async function settingsChanged(emit: Emit) {
  const using = chosen(await getSettings())
  for (const [id, loading] of docs) {
    const doc = await loading.catch(() => null)
    if (doc?.view.state !== 'setup' || doc.view.using === using) continue
    doc.view.using = using
    emit({ id, type: 'view', view: { ...doc.view } })
  }
}

export async function get(id: string): Promise<ScribeSnapshot> {
  const doc = await load(id)
  // 还没开始的，用的是设置里现在选的
  if (doc.view.state === 'setup') doc.view.using = chosen(await getSettings())
  return { ...doc.view, parts: doc.parts }
}

/** 同一份 PDF 可以反复转录，每次是一篇新文档，不动库里已有的 */
export async function create(paths: string[]): Promise<string[]> {
  const ids: string[] = []
  for (const path of paths) {
    const stem = basename(path, extname(path))
    const base = newFolderName(stem)
    let id = base
    for (let n = 2; ids.includes(id) || existsSync(await docPath(id)); n++) id = `${base}-${n}`
    const folder = await docPath(id)
    await mkdir(folder, { recursive: true })
    await copyFile(path, join(folder, '00_original.pdf'))
    await writeMeta(id, { title: stem, stem, stage: 'scribe', pdfHash: await sha256File(path) })
    ids.push(id)
  }
  return ids
}

const cleanedOf = async (id: string) => (await readdir(await docPath(id))).find((n) => n.endsWith('_cleaned.md'))
const clear = async (id: string) => {
  await dispose(id)
  await Promise.all([rm(await dirOf(id), { recursive: true, force: true }), rm(await docPath(id, WORKSPACE), { recursive: true, force: true })])
}

/** 重新识别：回到定目标那一步。现在的稿子先不动，做完才换 */
export async function again(id: string) {
  if ((await readMeta(id))?.stage === 'scribe') return
  if (!existsSync(await docPath(id, '00_original.pdf'))) throw new Error('这篇没有 PDF 原件')
  await clear(id)
  await writeMeta(id, { stage: 'scribe', reviewing: false, error: undefined })
  docLogger(id, 'scribe').info('重新识别')
}

/** 不重新识别了，回到原来的稿子 */
export async function keep(id: string) {
  if ((await readMeta(id))?.stage !== 'scribe' || !(await cleanedOf(id))) return
  await clear(id)
  await writeMeta(id, { stage: 'ready' }, false)
  docLogger(id, 'scribe').info('放弃重新识别，沿用原来的稿子')
}

type ReadyHook = (id: string, file: string) => void
let readyHook: ReadyHook | undefined
/** 做完后要自动翻译时调用 */
export const onReady = (hook: ReadyHook) => void (readyHook = hook)

/** 正在转录的，和按先后排着队的 */
const active = new Set<string>()
const line: { id: string; doc: Doc; emit: Emit }[] = []
let quitting = false
export const activeCount = () => active.size
/** 载入过的那篇眼下什么样；没载入过返回空 */
export const peek = async (id: string) => (await docs.get(id))?.view
export const stateOf = (id: string): 'running' | 'queued' | undefined => (active.has(id) ? 'running' : line.some((w) => w.id === id) ? 'queued' : undefined)

/** 还没开始时改的目标和规则：记在这一篇里，切走、退出再回来都在 */
export async function edit(id: string, goal: string, rules: string) {
  const doc = await load(id)
  if (doc.view.state !== 'setup') return
  Object.assign(doc.view, { goal, rules })
  saveSoon(id, doc)
}

export async function start(id: string, goal: string, rules: string, emit: Emit) {
  const doc = await load(id)
  if (doc.view.state !== 'setup') return
  if (!goal.trim()) throw new Error('先写下目标')
  const settings = await getSettings()
  doc.engine = engineOf(settings)
  Object.assign(doc.view, { goal: goal.trim(), rules: rules.trim(), using: modelName(agentOf(settings)) })
  await launch(id, doc, emit)
}

export async function resume(id: string, note: string, emit: Emit) {
  const doc = await load(id)
  if (doc.view.state !== 'paused') return
  const before = doc.view.notes
  if (note.trim()) doc.view.notes = [...(before ?? []), { text: note.trim() }]
  // 没能开始（没配模型、另一篇正在转录）：话留在输入框里，这里不存
  try { await launch(id, doc, emit) } catch (e) { doc.view.notes = before; throw e }
}

/** 插一句话纠偏。停着的，带着它接着做 */
export async function tell(id: string, text: string, emit: Emit) {
  const doc = await load(id)
  if (!text.trim()) return
  if (doc.view.state === 'paused') return resume(id, text, emit)
  if ((doc.view.state !== 'running' && doc.view.state !== 'queued') || doc.closing) throw new Error('已经做完在收尾了，之后可以在「修改」里接着改')
  doc.view.notes = [...(doc.view.notes ?? []), { text: text.trim() }]
  emit({ id, type: 'view', view: { ...doc.view } })
  await save(id, doc)
  await doc.deliver?.()
}

export async function stop(id: string) {
  const doc = await docs.get(id)
  if (!doc) return
  const at = line.findIndex((w) => w.id === id)
  if (at >= 0) {
    const [{ emit }] = line.splice(at, 1)
    doc.view.state = 'paused'
    emit({ id, type: 'view', view: { ...doc.view } })
    await save(id, doc)
    return
  }
  doc.controller?.abort()
  await doc.running
}
/** 退出时：正在跑的命令一起停掉 */
export function stopAll() {
  quitting = true
  for (const doc of docs.values()) void doc.then((d) => d.controller?.abort())
  closeBoxes()
}

export async function reset(id: string, emit: Emit) {
  await stop(id)
  const doc = await load(id)
  clearTimeout(doc.timer)
  await doc.box?.then((b) => b.close(), () => {})
  await Promise.all([rm(await dirOf(id), { recursive: true, force: true }), rm(await docPath(id, WORKSPACE), { recursive: true, force: true })])
  const next = { ...(await fresh(id)) }
  Object.assign(next.view, { goal: doc.view.goal, rules: doc.view.rules })
  docs.set(id, Promise.resolve(next))
  emit({ id, type: 'view', view: next.view })
}
export async function dispose(id: string) {
  await stop(id)
  const doc = await docs.get(id)
  clearTimeout(doc?.timer)
  await doc?.box?.then((b) => b.close(), () => {})
  docs.delete(id)
}

export const answer = async (id: string, allow: boolean) => void (await docs.get(id))?.answer?.(allow)

const opened = (id: string, doc: Doc): Promise<Box> => (doc.box ??= (async () => openBox(await docPath(id, WORKSPACE), join(await dirOf(id), 'stage'), async (image, ext) => (await imageEngine.run(image, ext, { op: 'view', maxEdge: 1200 })).data))().catch((e) => { doc.box = undefined; throw e }))
export async function draft(id: string): Promise<string> {
  // 做完的正在清理，别再为它开箱子
  if (!existsSync(await docPath(id, WORKSPACE)) || (await load(id)).view.state === 'done') return ''
  return (await opened(id, await load(id))).read(PAPER).then((b) => b.toString('utf8'), () => '')
}

const said = (text: string) => `\n\n用户说：${text}`

const LABEL: Record<string, string> = { bash: '执行命令', find_figure: '找图', capture_figure: '从原页裁图', get_goal: '看目标', update_goal: '宣布完成' }
/** 给人看的一句话和展开后的内容。这些只进界面和文档文件夹，不进日志 */
function describe(tool: string, args: Record<string, unknown>): Pick<ChatActivity, 'label' | 'detail'> {
  const path = String(args.path ?? '')
  if (tool === 'bash') return { label: `执行 ${String(args.command ?? '').trim().split('\n')[0].slice(0, 90)}`, detail: String(args.command ?? '').slice(0, OUTPUT) }
  if (tool === 'read') return { label: `读取 ${path}` }
  if (tool === 'write') return { label: `写入 ${path}`, detail: String(args.content ?? '').slice(0, OUTPUT) }
  if (tool === 'edit') return { label: `修改 ${path}`, detail: (Array.isArray(args.edits) ? args.edits : [args]).map((e: { oldText?: string; newText?: string }) => `- ${e.oldText ?? ''}\n+ ${e.newText ?? ''}`).join('\n\n').slice(0, OUTPUT) }
  if (tool === 'capture_figure') return { label: `裁第 ${args.page} 页的图` }
  return { label: LABEL[tool] ?? describeStep(tool, args) }
}

async function launch(id: string, doc: Doc, emit: Emit) {
  const settings = await getSettings()
  doc.engine ??= doc.view.using ? oldEngine(doc.view.using, settings) : engineOf(settings)
  const conf = agentOf(lock(settings, doc.engine))
  if (!configured(conf)) throw new Error('请先在设置中配置 Agent 模型')
  // 上面等设置的时候又点了一次：已经在做或在排队了
  if (active.has(id) || line.some((w) => w.id === id)) return
  line.push({ id, doc, emit })
  Object.assign(doc.view, { state: 'queued', error: undefined, using: modelName(conf) })
  next()
  if (doc.view.state === 'queued') emit({ id, type: 'view', view: { ...doc.view } })
  await save(id, doc) // 马上存：用哪个模型从这一刻起就定了
}

/** 有空位就让排在最前面的开始 */
function next() {
  while (!quitting && active.size < AT_ONCE && line.length) {
    const { id, doc, emit } = line.shift()!
    active.add(id)
    void go(id, doc, emit)
  }
}

function go(id: string, doc: Doc, emit: Emit) {
  const startedAt = Date.now()
  const { view } = doc
  const push = (patch: Partial<ScribeView>) => { Object.assign(view, patch); emit({ id, type: 'view', view: { ...view } }); saveSoon(id, doc) }
  const add = (event: Omit<ChatEvent, 'id' | 'mode'>) => {
    const full = { id, mode: 'edit', ...event } as ChatEvent
    doc.parts = grow({ parts: doc.parts }, full).parts ?? []
    emit({ id, type: 'grow', event: full })
    saveSoon(id, doc)
  }
  const controller = doc.controller = new AbortController()
  push({ state: 'running', error: undefined, startedAt, doing: '准备中' })
  doc.running = getSettings().then((s) => work(id, doc, agentOf(lock(s, doc.engine!)), controller.signal, push, add))
    .then((error) => ({ error, done: error === undefined }), (e) => ({ error: controller.signal.aborted ? undefined : reasonOf(e), done: false }))
    .then(async ({ error, done }) => {
      doc.controller = undefined
      active.delete(id)
      doc.parts = settle(doc.parts)
      docLogger(id, 'scribe')[done || controller.signal.aborted ? 'info' : 'warn'](`转录${done ? '完成' : controller.signal.aborted ? '暂停' : '停下'}，本次 ${Date.now() - startedAt}ms`)
      push({ state: done ? 'done' : 'paused', error, doing: '', ask: undefined, spent: view.spent + Date.now() - startedAt, startedAt: undefined })
      if (done) notify('notifyDone', id, '转录完成')
      else if (error) notify('notifyTrouble', id, `转录停下了：${error.slice(0, 120)}`)
      next()
      await save(id, doc).catch(() => {})
      if (done) await sweep(id, doc).catch((e) => docLogger(id, 'scribe').warn(`过程文件没清掉：${reasonOf(e)}`))
    })
}

/** 交稿以后不会再接着跑：带着页面截图的对话记录和工作文件夹都删掉，过程页用的 run.json 留着 */
async function sweep(id: string, doc: Doc) {
  const box = doc.box
  doc.box = undefined
  await box?.then((b) => b.close(), () => {})
  const store = join(await dirOf(id), 'session.sqlite')
  const paths = [store, `${store}-wal`, `${store}-shm`, join(await dirOf(id), 'stage'), await docPath(id, WORKSPACE), await docPath(id, '.ai-cache')]
  await Promise.all(paths.map((path) => rm(path, { recursive: true, force: true })))
}

/** 跑到它宣布完成为止。返回停下的原因；做完了返回 undefined */
async function work(id: string, doc: Doc, conf: ReturnType<typeof agentOf>, signal: AbortSignal, push: (patch: Partial<ScribeView>) => void, add: (event: any) => void): Promise<string | undefined> {
  const { view } = doc
  const box = await opened(id, doc)
  const pdf = await PdfPages.open(id)
  const refused = new Set<string>()
  let command = ''
  /** 正在等用户点头的网站。同一个网站重试多少次都只问一遍 */
  const asking = new Map<string, Promise<boolean>>()
  let turn: Promise<unknown> = Promise.resolve()
  box.askWith((host) => {
    if (doc.hosts.includes(host)) return Promise.resolve(true)
    if (refused.has(host) || signal.aborted) return Promise.resolve(false)
    const known = asking.get(host)
    if (known) return known
    const from = command
    const asked = turn.then(() => new Promise<boolean>((resolve) => {
      if (signal.aborted) return resolve(false)
      const answered = waitingForUser(id, `等你决定能不能联网访问 ${host}`)
      const finish = (allow: boolean) => { answered(); signal.removeEventListener('abort', no); doc.answer = undefined; if (allow) doc.hosts.push(host); else refused.add(host); push({ ask: undefined }); resolve(allow) }
      const no = () => finish(false)
      signal.addEventListener('abort', no, { once: true })
      doc.answer = finish
      push({ ask: { host, command: from } })
    })).finally(() => asking.delete(host))
    turn = asked
    asking.set(host, asked)
    return asked
  })
  try {
    if (!(await box.exists('paper.pdf'))) await copyFile(await docPath(id, '00_original.pdf'), join(box.root, 'paper.pdf'))
    push({ doing: '思考中' })
    const finder = new PageFinder({ pages: pdf.pages, layout: (n) => pdf.layout(n).catch(() => ({ width: 0, height: 0, runs: [] })) })
    const texts = new Map<number, Promise<string>>()
    const pageText = (n: number) => texts.get(n) ?? texts.set(n, pdf.text(n)).get(n)!
    const pages = pageTools({ pages: pdf.pages, text: (n) => pageText(n), image: (n) => pdf.image(n, 1400), photo: (n, rect) => pdf.photo(n, rect) }, new Map()).map((tool): AgentTool => tool.name !== 'view_page' ? tool : {
      ...tool, description: `看 PDF 某一页（1–${pdf.pages}）：页面图片，和这一页自带的文字`,
      execute: async (key, args, abort, update) => {
        const n = Number((args as { n: number }).n)
        const shown = await tool.execute(key, args, abort, update)
        const layer = (await pageText(n).catch(() => '')).trim()
        return { ...shown, content: [{ type: 'text', text: `第 ${n} 页，共 ${pdf.pages} 页。\n\n${layer ? '自带的文字（顺序和断行可能不对，以图片为准）：' : '这一页没有自带的文字。'}\n\n${layer}` }, ...shown.content] }
      }
    })
    const shots = captureTools({
      ready: async () => ({ pages: pdf.pages }),
      find: captureFrom('', { finder: async () => finder, crop: (n, rect) => pdf.crop(n, rect) }).find,
      shoot: async (page, rect) => {
        const png = await pdf.crop(page, rect)
        if (!png) return null
        let n = 1
        while (await box.exists(`assets/pdf-p${page}-${n}.png`)) n++
        const file = `assets/pdf-p${page}-${n}.png`
        await box.write(file, png)
        const small = await imageEngine.run(png, '.png', { op: 'view', maxEdge: 1200 })
        return { capture: { file, page, width: small.srcWidth, height: small.srcHeight }, data: small.data.toString('base64') }
      },
      onCaptured: () => {}
    }, PAPER)

    const shown = (tool: AgentTool): AgentTool => ({ ...tool, execute: async (key, args, abort, update) => {
      const step: ChatActivity = { key: `${key}-${Date.now()}`, tool: tool.name, ...describe(tool.name, args as Record<string, unknown>), status: 'running', startedAt: Date.now() }
      const end = (status: ChatActivity['status'], output?: string) => add({ type: 'activity', activity: { ...step, status, output: output?.slice(-OUTPUT), finishedAt: Date.now() } })
      add({ type: 'activity', activity: step })
      push({ doing: step.label })
      const shell = tool.name === 'bash'
      if (shell) { command = String((args as { command?: string }).command ?? ''); refused.clear() }
      try {
        const result = await tool.execute(key, args, abort, update)
        const said = result.content.map((c) => (c.type === 'text' ? c.text : '')).join('\n')
        // 命令等不及先退出了，用户可能还没点：等他答完，把结果告诉模型
        if (shell && asking.size) {
          const waited = await Promise.all([...asking].map(async ([host, reply]) => `${host}：${await reply ? '已同意' : '不同意'}`))
          signal.throwIfAborted()
          result.content.push({ type: 'text', text: `联网的询问用户已经答复（${waited.join('；')}）。同意了的可以把命令再执行一次。` })
        } else if (shell && refused.size) result.content.push({ type: 'text', text: `用户不同意访问 ${[...refused].join('、')}。换个办法接着做，不要再试。` })
        end((result as { isError?: boolean }).isError ? 'failed' : 'succeeded', shell ? said : undefined)
        return result
      } catch (e) {
        end(abort?.aborted ? 'interrupted' : 'failed', e instanceof Error ? e.message : String(e))
        throw e
      } finally { push({ doing: '思考中' }) }
    } })

    let finished = false
    let silent = 0
    let spoke = false
    /** 它看到了：从「等着看」挪进过程里 */
    const heard = () => {
      const notes = view.notes ?? []
      if (!notes.some((n) => n.sent)) return
      silent = 0
      for (const n of notes) if (n.sent) {
        const step: ChatActivity = { key: `${SAID}-${Date.now()}-${Math.random()}`, tool: SAID, label: n.text, status: 'running', startedAt: Date.now() }
        add({ type: 'activity', activity: step })
        add({ type: 'activity', activity: { ...step, status: 'succeeded', finishedAt: Date.now() } })
      }
      push({ notes: notes.filter((n) => !n.sent) })
    }
    const mark = (texts: { text: string }[], sent: boolean) => push({ notes: view.notes?.map((n) => (texts.some((t) => t === n) ? Object.assign(n, { sent }) : n)) })
    const onEvent = (event: RunEvent) => {
      if (event.type === 'turn_start') { heard(); void doc.deliver?.(); spoke = false; push({ doing: '思考中' }) }
      if (event.type === 'delta' && event.event.type === 'text_delta') { spoke = true; add({ type: 'text', delta: event.event.delta }) }
      if (event.type === 'delta' && event.event.type === 'toolcall_delta' && view.doing !== '正在写') push({ doing: '正在写' })
      if (event.type === 'turn_end' && event.failed && spoke) add({ type: 'retract' })
      if (event.type === 'turn_end' && !event.failed && spoke) add({ type: 'text', delta: '\n\n' })
      if (event.type === 'tool_start') silent = 0
      if (event.type === 'tool_end' && event.name === 'update_goal' && !event.failed) finished = true
      if (event.type === 'retry') {
        push({ doing: retryWords(event.reason, event.wait, event.attempt, event.max) })
        // 偶尔一两次不用惊动人；连着第三次才说，一轮只说一次
        if (event.attempt === 3) notify('notifyTrouble', id, '模型一直没有回应，还在重试')
      }
    }
    const store = join(await dirOf(id), 'session.sqlite')
    // 上次已经说做完、只是没交出来：不用再跑
    const run = async () => {
      const first = (view.notes ?? []).filter((n) => !n.sent)
      const words = first.map((n) => said(n.text)).join('')
      const waiting = !!view.notes?.length
      let live = false
      mark(first, true)
      try {
        return await runDurable({
          conf, store, signal, keep: true, lean: true, retry: RETRY.review,
          system: SCRIBE_SYSTEM + (await preferencePrompt()),
          prompt: scribePrompt(view.goal, view.rules, pdf.pages),
          ...(existsSync(store) || words ? { resume: words } : {}),
          tools: [...pages, ...shots, ...box.tools].map(shown),
          extensions: [(pi) => piGoal(pi, {
            initialObjective: view.goal,
            canComplete: async () => ((await box.read(PAPER).catch(() => Buffer.alloc(0))).toString().trim() ? undefined : `${PAPER} 还是空的，没有做完。`),
            canContinue: (outcome) => !signal.aborted && outcome === 'completed' && ++silent < SILENT
          })],
          ready: async (branch) => {
            finished = branch.findLast((e) => e.customType === 'pi-goal')?.data?.goal?.status === 'complete'
            return !finished || waiting
          },
          onLive: (steer) => {
            live = true
            let sending: Promise<void> | undefined
            // 送不出去（正等着重连）就留着，下一轮开始时再送
            doc.deliver = () => (sending ??= (async () => {
              for (let next; (next = view.notes?.find((n) => !n.sent));) { await steer(said(next.text)); mark([next], true) }
            })().catch(() => {}).finally(() => { sending = undefined }))
            void doc.deliver()
          },
          onEvent
        })
      } finally {
        doc.deliver = undefined
        if (!live) mark(first, false)
      }
    }
    let result = await run()
    // 它收工时才插进来的话，也要看过才算完
    while (view.notes?.length && !result.stopped && !signal.aborted) result = await run()
    doc.closing = true
    signal.throwIfAborted()
    if (!finished) return result.stopped ?? '它停下来了，但没有说做完。看看过程，可以补充一句再继续'
    push({ doing: '正在收尾' })
    // 收尾要请求翻译模型认标题和归档，它连不上时会拖很久
    const slow = setTimeout(() => notify('notifyTrouble', id, '收尾超过 3 分钟了，看看翻译模型能不能连上'), 3 * 60_000)
    try { await publish(id, box, lock(await getSettings(), doc.engine!), signal) } finally { clearTimeout(slow) }
    return undefined
  } finally {
    doc.closing = false
    box.askWith(undefined)
    await pdf.close()
  }
}

/** 稿子和用到的图从工作文件夹交到文档里，之后就和别的文档一样 */
async function publish(id: string, box: Box, settings: Settings, signal: AbortSignal) {
  let text = (await box.read(PAPER)).toString('utf8').replace(/(!\[[^\]]*\]\()\.\/(assets\/)/g, '$1$2').trimEnd() + '\n'
  const folder = await docPath(id)
  await mkdir(join(folder, 'assets'), { recursive: true })
  const files = [...new Set([...text.matchAll(/!\[[^\]]*\]\((assets\/[^)\s/]+)\)/g)].map((m) => m[1]))]
  const names = new Map<string, string>()
  for (const file of files) {
    // 稿子里写了但没有这张图的照旧跳过；有图却读不出来就停下，交稿后工作文件夹会删掉
    const data = await box.read(file).catch(async (e) => { if (await box.exists(file)) throw e; return null })
    if (data) names.set(file, await place(id, file, data))
  }
  text = text.replace(/(!\[[^\]]*\]\()(assets\/[^)\s/]+)(?=\))/g, (_all, head: string, file: string) => head + (names.get(file) ?? file))
  const stem = (await readMeta(id))?.stem ?? 'document'
  const card = await catalog(id, text, stem, settings, workerOf(settings), signal, 'scribe')
  const old = await cleanedOf(id)
  const name = old ?? `${stem}_cleaned.md`
  if (old) await backup(join(folder, old), text)
  await atomicWrite(join(folder, name), text)
  await writeBaseline(folder, text)
  await writeMeta(id, { stage: 'ready', error: undefined, ...card })
  docLogger(id, 'scribe').info(`交稿：${text.length} 字符，图片 ${files.length} 张，缺 ${files.length - names.size} 张${old ? '，旧稿已另存' : ''}`)
  if (settings.autoTranslate) readyHook?.(id, name)
}

/** 放一张图，返回最后用的名字：旧稿子也有叫这个名字的图时另起一个，不覆盖 */
async function place(id: string, file: string, data: Buffer): Promise<string> {
  const ext = extname(file)
  for (let n = 1; ; n++) {
    const name = n === 1 ? file : `${file.slice(0, -ext.length || undefined)}-v${n}${ext}`
    const path = await docPath(id, name)
    const there = await readFile(path).catch(() => null)
    if (!there) await writeFile(path, data)
    if (!there || there.equals(data)) return name
  }
}

/** 换掉之前另存一份，已有的备份不动 */
async function backup(path: string, next: string) {
  const before = await readFile(path, 'utf8')
  if (before === next) return
  let n = 1
  while (existsSync(`${path}.bak${n === 1 ? '' : n}`)) n++
  await atomicWrite(`${path}.bak${n === 1 ? '' : n}`, before)
}
