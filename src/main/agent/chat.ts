/**
 * 对话 Agent 的会话管理（依赖 Electron：文档库路径、设置、PDF 页面）。
 * 日志只记轮数、工具次数、耗时与状态，不记对话和稿子的内容。
 */
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { extname, join } from 'node:path'
import { pairChanges, paragraphDiff, rebase } from '@shared/diff'
import type { ChatEvent, ChatRequest, ChatResult, LearnResult, Preference, StoredChatMessage } from '@shared/types'
import { configured } from '../llm'
import { logger } from '../log'
import { atomicWrite, docPath } from '../library'
import { readBaseline, writeBaseline } from '../baseline'
import { listPreferences, rememberPreference } from '../memory'
import { preferenceSection } from '../memory-store'
import { agentOf, getSettings } from '../settings'
import { PdfPages } from '../pdfpages'
import { rememberTool } from './chat-tools'
import { LEARN_SYSTEM, createChatAgent, learnPrompt, resumeNote, runTurn, type ChatAgent } from './chat-core'
import { runAgent } from './run'
import { pageTools } from './review'
import { imageTools } from './image-tools'
import { MIME, VIEWABLE, applyImage, assetFile, listImages, undoImage } from '../images'
import { imageEngine } from '../image-engine'

const log = logger('chat')

interface Session {
  chat: ChatAgent
  prefs: string
  /** 重启后第一条消息前附上的旧对话记录 */
  resume?: string
  busy: boolean
  controller?: AbortController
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
  if (!configured(conf)) throw new Error('请先在设置中配置复核模型')
  const dir = await chatDir(id)
  await rm(dir, { recursive: true, force: true }) // 上次运行留下的工作副本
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
  const session: Session = { chat: createChatAgent(conf, dir, prefs, [remember, ...images]), prefs, resume: resume || undefined, busy: false }
  sessions.set(id, session)
  return session
}

export async function send(id: string, req: ChatRequest, deps: ChatDeps): Promise<ChatResult> {
  if (deps.busy(id)) throw new Error('这篇文档正在转换、复核或翻译，稍后再和 Agent 对话')
  if (!req.message.trim()) throw new Error('请输入内容')
  const session = await open(id, deps)
  if (session.busy) throw new Error('上一条还在处理')
  session.busy = true
  const controller = (session.controller = new AbortController())
  const t = performance.now()
  // 看 PDF 页面要开一个隐藏窗口，只在这条消息处理期间开着
  const pages = await PdfPages.open(id).catch(() => null)
  try {
    const prefs = preferenceSection(await listPreferences())
    // 用户在设置里改过偏好：告诉 Agent 最新的
    const note = (session.resume ?? '') + (prefs !== session.prefs ? `（用户当前启用的偏好已更新：${prefs.trim() || '没有偏好'}）\n\n` : '')
    session.resume = undefined
    session.prefs = prefs
    const folder = await docPath(id)
    const source = (await readdir(folder)).find((n) => n.endsWith('_source.md'))
    const result = await runTurn(session.chat, {
      req,
      note,
      rawFile: source ? join(folder, source) : undefined,
      tools: pages ? pageTools(pages, new Map()) : [],
      signal: controller.signal,
      onText: (delta) => deps.emit({ id, type: 'text', delta }),
      onStep: (doing) => deps.emit({ id, type: 'step', doing }),
      onActivity: (activity) => deps.emit({ id, type: 'activity', activity })
    })
    log.info(`对话 ${Math.round(performance.now() - t)}ms：${result.turns} 轮，工具 ${JSON.stringify(result.toolCalls)}，${result.proposal ? '有改动' : '无改动'}${result.stopped ? '，' + result.stopped : ''}`)
    const { turns: _t, toolCalls: _c, ...out } = result
    return out
  } catch (e) {
    log.warn(`对话出错：${e instanceof Error ? e.message : e}`)
    throw e
  } finally {
    await pages?.close()
    session.busy = false
    session.controller = undefined
  }
}

export const cancel = (id: string) => (sessions.get(id)?.controller?.abort(), learners.get(id)?.abort())

/** 开始新对话：丢掉这篇的会话历史、对话记录和工作副本。 */
export async function reset(id: string) {
  dispose(id)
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
  if (!configured(conf)) throw new Error('请先在设置中配置复核模型')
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
    log.warn(`从手改学习出错：${e instanceof Error ? e.message : e}`)
    throw e
  } finally {
    learners.delete(id)
    await rm(dir, { recursive: true, force: true }).catch(() => {})
  }
}

/** 文档被删除时释放。 */
export function dispose(id: string) {
  learners.get(id)?.abort()
  sessions.get(id)?.controller?.abort()
  sessions.delete(id)
}
