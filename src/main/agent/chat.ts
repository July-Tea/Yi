/**
 * 对话 Agent 的会话管理（依赖 Electron：文档库路径、设置、PDF 页面）。
 * 日志只记轮数、工具次数、耗时与状态，不记对话和稿子的内容。
 */
import { reasonOf } from '../reason'
import { mkdir, mkdtemp, readFile, readdir, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { extname, join } from 'node:path'
import { pairChanges, paragraphDiff, rebase } from '@shared/diff'
import type { ChatEvent, ChatRequest, ChatResult, LearnResult, Preference, StoredChatMessage } from '@shared/types'
import { configured } from '../llm'
import { logger } from '../log'
import { atomicWrite, docPath, libraryDir } from '../library'
import { readBaseline, writeBaseline } from '../baseline'
import { listPreferences, rememberPreference } from '../memory'
import { preferenceSection } from '../memory-store'
import { agentOf } from '../models'
import { getSettings } from '../settings'
import { PdfPages } from '../pdfpages'
import { rememberTool } from './chat-tools'
import { CHAT_SYSTEM, LEARN_SYSTEM, createChatAgent, learnPrompt, resumeNote, runTurn, type ChatAgent } from './chat-core'
import { runAgent } from './run'
import { pageTools } from './review'
import { imageTools } from './image-tools'
import { MIME, VIEWABLE, applyImage, assetFile, listImages, undoImage } from '../images'
import { imageEngine } from '../image-engine'
import { digest, routeWorkflow, runWorkflow, type WorkflowMode } from './workflow'

const log = logger('chat')

interface Session {
  chat: ChatAgent
  conf: ReturnType<typeof agentOf>
  prefs: string
  /** 重启后第一条消息前附上的旧对话记录 */
  resume?: string
  busy: boolean
}

const sessions = new Map<string, Session>()

export interface ChatDeps {
  /** 这篇文档正在转换、复核或翻译时不能改稿 */
  busy(id: string): boolean
  emit(event: ChatEvent): void
}

const chatDir = async (id: string) => join(await docPath(id), '.chat')

async function open(id: string, deps: ChatDeps): Promise<Session> {
  const existing = sessions.get(id)
  if (existing) return existing
  const conf = agentOf(await getSettings())
  if (!configured(conf)) throw new Error('请先在设置中配置 Agent 模型')
  const dir = await chatDir(id)
  const prefs = preferenceSection(await listPreferences())
  const remember = rememberTool((text) => rememberPreference(text, 'chat'), (preference) => deps.emit({ id, type: 'remembered', preference }))
  const resume = resumeNote(await history(id))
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
    onEdited: (edit) => deps.emit({ id, type: 'image', edit })
  })
  const session: Session = { conf, chat: createChatAgent(conf, dir, prefs, [remember, ...images]), prefs, resume: resume || undefined, busy: false }
  sessions.set(id, session)
  return session
}

type Checkpoint = { req: ChatRequest; mode: Exclude<WorkflowMode, 'plain'>; version: string; state: 'running' | 'stopped' | 'done'; result?: ChatResult }
const checkpointFile = async (id: string) => join(await chatDir(id), 'workflow.json')
const readCheckpoint = async (id: string): Promise<Checkpoint | undefined> => readFile(await checkpointFile(id), 'utf8').then(JSON.parse).catch(() => undefined)
const running = new Map<string, Promise<ChatResult>>()
const controllers = new Map<string, AbortController>()
export const isActive = (id: string) => running.has(id)

async function versionOf(id: string, file?: string) {
  if (!file || file.includes('/') || file.includes(String.fromCharCode(92)) || !file.toLowerCase().endsWith('.md')) return ''
  const text = await readFile(await docPath(id, file), 'utf8').catch(() => null)
  const pdf = await stat(await docPath(id, '00_original.pdf')).catch(() => null)
  const folder = await docPath(id)
  const source = (await readdir(folder).catch(() => [])).find((name) => name.endsWith('_source.md'))
  const raw = source ? await readFile(join(folder, source), 'utf8').catch(() => null) : null
  return text === null ? '' : digest(JSON.stringify([text, raw, pdf?.size, pdf?.mtimeMs]))
}

export function send(id: string, req: ChatRequest, deps: ChatDeps, resume?: Checkpoint): Promise<ChatResult> {
  if (running.has(id)) return Promise.reject(new Error('上一条还在处理'))
  const controller = new AbortController()
  controllers.set(id, controller)
  const run = execute(id, req, deps, controller, resume).finally(() => {
    running.delete(id)
    controllers.delete(id)
  })
  running.set(id, run)
  return run
}

async function execute(id: string, req: ChatRequest, deps: ChatDeps, controller: AbortController, resume?: Checkpoint): Promise<ChatResult> {
  if (deps.busy(id)) throw new Error('这篇文档正在转换、复核或翻译，稍后再和 Agent 对话')
  if (!req.message.trim()) throw new Error('请输入内容')
  const session = await open(id, deps)
  if (controller.signal.aborted) return { reply: '', stopped: '已停止' }
  if (session.busy) throw new Error('上一条还在处理')
  session.busy = true
  const t = performance.now()
  // 看 PDF 页面要开一个隐藏窗口，只在这条消息处理期间开着
  let pages: PdfPages | null = null
  let checkpoint = resume
  try {
    if (resume && await versionOf(id, req.file) !== resume.version) {
      const result = { reply: '', stopped: '文档版本已变化，未恢复任务' }
      await atomicWrite(await checkpointFile(id), JSON.stringify({ ...resume, state: 'done', result }))
      return result
    }
    pages = await PdfPages.open(id).catch(() => null)
    const prefs = preferenceSection(await listPreferences())
    // 用户在设置里改过偏好：告诉 Agent 最新的
    const note = (session.resume ?? '') + (prefs !== session.prefs ? `（用户当前启用的偏好已更新：${prefs.trim() || '没有偏好'}）\n\n` : '')
    session.resume = undefined
    session.prefs = prefs
    const folder = await docPath(id)
    const source = (await readdir(folder)).find((n) => n.endsWith('_source.md'))
    const mode = resume?.mode ?? await routeWorkflow(session.conf, req.message.trim(), resumeNote(await history(id)), !!req.selection, controller.signal).catch(() => 'plain' as const)
    controller.signal.throwIfAborted()
    const dir = session.chat.dir
    const sessionFile = join(dir, 'workflow.jsonl')
    const version = resume?.version ?? await versionOf(id, req.file)
    if (!resume) {
      await mkdir(dir, { recursive: true })
      await rm(sessionFile, { force: true })
      await rm(await checkpointFile(id), { force: true })
      if (mode !== 'plain') {
        await atomicWrite(join(dir, 'doc.md'), req.text)
        checkpoint = { req, mode, version, state: 'running' }
        await atomicWrite(await checkpointFile(id), JSON.stringify(checkpoint))
      }
    }
    const tools = pages ? pageTools(pages, new Map()) : []
    let result = await runTurn(session.chat, {
      req,
      note: mode === 'plain' ? note : resumeNote(await history(id)),
      rawFile: source ? join(folder, source) : undefined,
      tools,
      preserveDraft: !!checkpoint,
      run: mode === 'plain' ? undefined : (prompt, onEvent) => runWorkflow({
        conf: session.conf, cwd: dir, sessionFile, system: CHAT_SYSTEM + prefs,
        prompt, objective: req.message.trim(), mode, readable: source ? ['doc.md', 'raw.md'] : ['doc.md'], editable: 'doc.md',
        tools: [...session.chat.base.filter((tool) => !['read', 'edit'].includes(tool.name)), ...tools],
        signal: controller.signal, onEvent, onStatus: (doing) => deps.emit({ id, type: 'step', doing })
      }),
      signal: controller.signal,
      onText: (delta) => deps.emit({ id, type: 'text', delta }),
      onStep: (doing) => deps.emit({ id, type: 'step', doing }),
      onActivity: (activity) => deps.emit({ id, type: 'activity', activity })
    })
    if (checkpoint && version && result.proposal !== undefined && await versionOf(id, req.file) !== version) {
      result = { ...result, proposal: undefined, stopped: '文档版本已变化，改动已过期' }
    }
    log.info(`对话 ${Math.round(performance.now() - t)}ms：${result.turns} 轮，工具 ${JSON.stringify(result.toolCalls)}，${result.proposal ? '有改动' : '无改动'}${result.stopped ? '，' + result.stopped.split('：')[0] : ''}`) // 接口返回的原因可能带着对话内容，不进日志
    const { turns: _t, toolCalls: _c, ...out } = result
    if (checkpoint && !controller.signal.aborted) {
      await atomicWrite(await checkpointFile(id), JSON.stringify({ ...checkpoint, state: 'done', result: out }))
    }
    return out
  } catch (e) {
    if (controller.signal.aborted) return { reply: '', stopped: '已停止' }
    if (checkpoint) await atomicWrite(await checkpointFile(id), JSON.stringify({ ...checkpoint, state: 'done', result: { reply: '', stopped: reasonOf(e) } }))
    log.warn('对话出错')
    throw new Error(reasonOf(e))
  } finally {
    await pages?.close().catch(() => {})
    session.busy = false
  }
}

export async function recover(deps: ChatDeps) {
  const dirs = await readdir(await libraryDir(), { withFileTypes: true }).catch(() => [])
  for (const dir of dirs) {
    if (!dir.isDirectory() || dir.name.startsWith('.') || isActive(dir.name) || deps.busy(dir.name)) continue
    const saved = await readCheckpoint(dir.name)
    if (saved?.state !== 'running') continue
    if (!saved.version || await versionOf(dir.name, saved.req.file) !== saved.version) {
      await atomicWrite(await checkpointFile(dir.name), JSON.stringify({ ...saved, state: 'done', result: { reply: '', stopped: '文档版本已变化，未恢复任务' } })).catch(() => {})
      continue
    }
    void send(dir.name, saved.req, deps, saved).catch(() => {})
  }
}

export async function recovered(id: string) {
  const saved = await readCheckpoint(id)
  if (!saved) return null
  if (saved.state === 'running') {
    const active = running.get(id)
    if (active) await active.catch(() => {})
    else return null
  }
  const done = await readCheckpoint(id)
  if (!done?.result) return null
  const result = done.result.proposal && await versionOf(id, done.req.file) !== done.version
    ? { reply: done.result.reply, stopped: '文档版本已变化，改动已过期' } : done.result
  return { request: done.req, result }
}

export async function acknowledge(id: string) {
  if ((await readCheckpoint(id))?.state === 'done') await rm(await checkpointFile(id), { force: true })
}

export async function cancel(id: string) {
  controllers.get(id)?.abort()
  learners.get(id)?.abort()
  await running.get(id)?.catch(() => {})
  const saved = await readCheckpoint(id)
  if (saved?.state === 'running') await atomicWrite(await checkpointFile(id), JSON.stringify({ ...saved, state: 'stopped', result: { reply: '', stopped: '已停止' } }))
}

/** 开始新对话：丢掉这篇的会话历史、对话记录和工作副本。 */
export async function reset(id: string) {
  await dispose(id)
  await rm(await chatDir(id), { recursive: true, force: true }).catch(() => {})
  await saveHistory(id, [])
}

const historyFile = (id: string) => docPath(id, 'chat.json')

export async function history(id: string): Promise<StoredChatMessage[]> {
  try {
    const list = JSON.parse(await readFile(await historyFile(id), 'utf8'))
    return Array.isArray(list) ? list.filter((m) => (m?.role === 'user' || m?.role === 'agent') && typeof m.text === 'string') : []
  } catch {
    return []
  }
}

/** 界面把对话记录交过来落盘；空数组表示清空。 */
export async function saveHistory(id: string, messages: StoredChatMessage[]) {
  if (messages.length) await atomicWrite(await historyFile(id), JSON.stringify(messages))
  else await rm(await historyFile(id), { force: true })
}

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
  await cancel(id)
  sessions.delete(id)
}
