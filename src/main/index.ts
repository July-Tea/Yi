import { cancelLocationOcr, ocrStatus, readOcrPages, recognizePages, saveOcrPages } from './location-ocr'
import { app, BrowserWindow, dialog, ipcMain, nativeTheme, net, protocol, screen, shell } from 'electron'
import { readFileSync, writeFileSync } from 'node:fs'
import { access, readFile, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import type { ScribeEvent } from '@shared/scribe'
import type { Ask, ModelCheck, ChatEvent, ChatMode, ChatRequest, ConvertEvent, ExportKind, LastPage, LibraryState, MarkEvent, MarkerEvent, QuickRequest, Settings, StoredChatMessage, TranslateEvent } from '@shared/types'
import * as convert from './convert'
import * as translator from './translator'
import { addWidget, serveWidget, widgetFile } from './widgets'
import { citePages, pageStart } from './cite-pages'
import { addNoteImage, changeMarks, listMarks, noteVersions, readNotes, writeNotes, listAsks, saveAsks } from './marks'
import type { MarkOp } from '@shared/marks'
import type { TwinJob } from '@shared/twin'
import { twin } from './twins'
import { refigure } from './refigure'
import { searchLibrary, warmSearch } from './search'
import type { LibraryQuery } from '@shared/library-search'
import { defaultName, exportAll, exportText, exportTo, exportNote, noteName } from './export'
import { absolutePaths } from '@shared/export'
import { atomicWrite, createFolder, docPath, importMarkdownFile, libraryDir, listDocs, moveDoc, moveFolder, removeFolder, renameDoc, renameFolder, trashDoc } from './library'
import { claudeStatus } from './claude/cli'
import { codexStatus } from './codex/server'
import { onUsage } from './quota'
import { appVersion, getSettings, markerHome, setSettings } from './settings'
import { cancelInstall, installMarker, killAll as killMarker, markerStatus, uninstallMarker } from './marker'
import { logPath, logger, ms, summarize } from './log'
import { assetFile, VIEWABLE, applyImage, restoreImage } from './images'
import { imageEngine } from './image-engine'
import { listPrompts, savePrompts } from './prompts'
import { deletePreference, editPreference, listPreferences, rememberPreference } from './memory'

// 编译缓存：第二次起启动时不必重新编译主进程代码
try { require('node:module').enableCompileCache?.(join(app.getPath('userData'), 'v8-cache')) } catch { /* 没有缓存也能跑 */ }
app.setName('Yi')
const log = logger('app')
/** 窗口还没建好就先把文档列表读出来，页面第一次来要时直接给 */
let firstList: Promise<LibraryState | null> | null = listDocs(() => false).catch(() => null)
const ipcLog = logger('ipc')
protocol.registerSchemesAsPrivileged([{ scheme: 'yi-asset', privileges: { standard: true, secure: true, supportFetchAPI: true } }, { scheme: 'yi-widget', privileges: { standard: true, secure: true } }])

/** 用户看得见的主窗口。复核时另有渲染 PDF 的隐藏窗口，不能拿窗口总数来判断。 */
let mainWindow: BrowserWindow | null = null
/** 端到端测试用：窗口照常渲染，但完全透明、不抢焦点、不进程序坞。打包后的应用不认这个开关。 */
const hidden = !app.isPackaged && !!process.env.YI_E2E_HIDDEN
if (hidden) app.setActivationPolicy?.('accessory')

/** 看着的那一页和窗口的位置大小：退出应用时存盘，下次打开接着用 */
const pageFile = () => join(app.getPath('userData'), 'last-page.json')
function savedPage(): LastPage | null {
  try {
    const page = JSON.parse(readFileSync(pageFile(), 'utf8'))
    return typeof page?.id === 'string' ? page : null
  } catch { return null }
}
let lastPage: LastPage | null = null
let lastBounds: Electron.Rectangle | null = null
const boundsFile = () => join(app.getPath('userData'), 'window.json')
function savedBounds(): Electron.Rectangle | null {
  try {
    const b = JSON.parse(readFileSync(boundsFile(), 'utf8'))
    if (![b?.x, b?.y, b?.width, b?.height].every(Number.isFinite)) return null
    // 上次那块屏幕可能已经拔掉了：标题栏落不到任何屏幕上，就只留大小，位置交给系统
    const seen = screen.getAllDisplays().some(({ workArea: a }) => b.x < a.x + a.width - 100 && b.x + b.width > a.x + 100 && b.y >= a.y && b.y < a.y + a.height - 40)
    return seen ? b : ({ width: b.width, height: b.height } as Electron.Rectangle)
  } catch { return null }
}

/** 设置改了没保存：关窗口、退出前先到界面上问。leaving 是问完要接着做的 */
let held = false
let leaving: 'close' | 'quit' = 'close'
/** 拦下来了返回 true；窗口出了问题问不了就不拦 */
function askFirst(e: Electron.Event, what: typeof leaving): boolean {
  if (!held || !mainWindow || mainWindow.webContents.isCrashed()) return false
  e.preventDefault()
  leaving = what
  if (!hidden) mainWindow.show()
  mainWindow.webContents.send('app:ask-leave')
  return true
}

function createWindow() {
  const win = new BrowserWindow({
    width: 1280,
    height: 820,
    ...lastBounds,
    minWidth: 900,
    minHeight: 600,
    // 页面画出来之前窗口就是正确的底色，不闪白
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#0f0f0f' : '#ffffff',
    titleBarStyle: 'hiddenInset',
    trafficLightPosition: { x: 16, y: 16 },
    ...(hidden ? { show: false, opacity: 0 } : {}),
    webPreferences: { preload: join(__dirname, '../preload/index.js'), sandbox: true, contextIsolation: true, additionalArguments: lastPage ? [`--yi-page=${encodeURIComponent(JSON.stringify(lastPage))}`] : [] }
  })
  win.on('close', (e) => { if (askFirst(e, 'close')) return; // 最大化时记眼前的大小；全屏时记进全屏之前的
    lastBounds = win.isFullScreen() ? win.getNormalBounds() : win.getBounds() })
  mainWindow = win
  if (hidden) {
    win.setIgnoreMouseEvents(true)
    win.showInactive()
  }
  win.on('closed', () => { mainWindow = null; held = false })
  const wc = win.webContents
  // 上限锁在 1 时，系统的捏合手势传不到页面。放开后由页面拦下，只放大阅读区，窗口本身不缩放
  wc.on('did-navigate', () => { held = false })
  wc.on('did-finish-load', () => void wc.setVisualZoomLevelLimits(1, 3).catch(() => {}))
  wc.on('input-event', (_e, input) => {
    if (input.type === 'gesturePinchBegin') log.debug('捏合手势：系统已送达')
    if (input.type === 'gestureDoubleTap') {
      log.debug('智能缩放手势：系统已送达')
      wc.send('gesture:smartzoom')
    }
  })
  // 渲染进程：控制台 warn/error、加载失败、无响应、崩溃都进日志（未捕获异常与未处理 rejection 也会出现在这里）
  wc.on('console-message', (e) => {
    const level = (e as unknown as { level: string | number }).level
    const text = String((e as unknown as { message: string }).message)
    if (level === 'error' || level === 3) logger('renderer').error(text)
    else if (level === 'warning' || level === 2) logger('renderer').warn(text)
  })
  wc.on('did-fail-load', (_e, code, desc, url) => log.error(`页面加载失败 ${code} ${desc} ${url}`))
  wc.on('render-process-gone', (_e, d) => log.error(`渲染进程退出：${d.reason}（exitCode=${d.exitCode}）`))
  wc.on('unresponsive', () => log.warn('窗口无响应'))
  wc.on('responsive', () => log.info('窗口恢复响应'))
  win.on('closed', () => log.info('窗口已关闭'))
  // 应用窗口永远不离开自己的页面：预加载 API 能读到密钥和文档库，外部网页一律交给系统浏览器
  const openOutside = (url: string) => {
    if (/^(https?|mailto):/i.test(url)) void shell.openExternal(url)
  }
  wc.setWindowOpenHandler(({ url }) => {
    openOutside(url)
    return { action: 'deny' }
  })
  const guard = (e: Electron.Event, url: string) => {
    if (url === wc.getURL()) return // 刷新当前页
    e.preventDefault()
    openOutside(url)
  }
  wc.on('will-navigate', guard)
  // 笔记里的组件只能待在自己那一页
  wc.on('will-frame-navigate', (e) => { if (!e.isMainFrame && !e.url.startsWith('yi-widget:')) e.preventDefault() })
  wc.on('will-redirect', guard)
  if (process.env.ELECTRON_RENDERER_URL) void win.loadURL(process.env.ELECTRON_RENDERER_URL)
  else void win.loadFile(join(__dirname, '../renderer/index.html'))
}

/** 每篇在办文档的最新进度：窗口关掉再打开时补给渲染进程。 */
const convertProgress = new Map<string, ConvertEvent>()
const emit = (event: ConvertEvent) => {
  if (['complete', 'error', 'cancelled'].includes(event.stage)) convertProgress.delete(event.id)
  else convertProgress.set(event.id, event)
  BrowserWindow.getAllWindows().forEach((w) => w.webContents.send('convert:event', event))
}

// 对话 Agent 依赖很重，第一次对话时才加载
let chat: typeof import('./agent/chat') | null = null
const loadChat = async () => (chat ??= await import('./agent/chat'))
let chatRecovery: Promise<void> | undefined
/** 上次退出时有没有做到一半的对话任务。绝大多数时候没有，先看一眼，免得每次启动都载入整套 Agent。 */
async function chatInterrupted(): Promise<boolean> {
  const dirs = await readdir(await libraryDir(), { withFileTypes: true }).catch(() => [])
  const found = await Promise.all(dirs.filter((d) => d.isDirectory() && !d.name.startsWith('.')).map((d) =>
    docPath(d.name, '.chat/workflow.json').then((file) => readFile(file, 'utf8')).then((t) => JSON.parse(t)?.state === 'running').catch(() => false)))
  return found.includes(true)
}

// 转录 Agent 同样很重，用到才加载
let scribe: typeof import('./scribe') | null = null
const translateNew = (id: string, file: string) => void translator.start(id, file, emitTranslate).catch((e) => log.warn(`自动翻译未启动 ${id}: ${e instanceof Error ? e.message : e}`))
const loadScribe = async () => {
  if (!scribe) { scribe = await import('./scribe'); scribe.onReady(translateNew) }
  return scribe
}
const emitScribe = (event: ScribeEvent) => BrowserWindow.getAllWindows().forEach((w) => w.webContents.send('scribe:event', event))
const withScribing = (list: LibraryState): LibraryState => (scribe
  ? { ...list, docs: list.docs.map((d) => (d.stage === 'scribe' ? { ...d, scribing: scribe!.stateOf(d.id) } : d)) }
  : list)

const chatDeps = {
  busy: (id: string) => convert.isActive(id) || translator.isTranslating(id),
  emit: (event: ChatEvent) => BrowserWindow.getAllWindows().forEach((w) => w.webContents.send('chat:event', event)),
  emitMark: (event: MarkEvent) => BrowserWindow.getAllWindows().forEach((w) => w.webContents.send('marks:event', event))
}

const emitTranslate = (event: TranslateEvent) =>
  BrowserWindow.getAllWindows().forEach((w) => w.webContents.send('translate:event', event))

/** 所有 IPC 统一经此注册：记录调用、耗时与错误。 */
function handle(channel: string, fn: (event: Electron.IpcMainInvokeEvent, ...args: any[]) => unknown) {
  ipcMain.handle(channel, async (event, ...args) => {
    const t = performance.now()
    // 设置、对话、偏好、批注、笔记与查找词不进日志
    const privateChannel = /^(?:chat|memory|prompts|locationOcr|search|marks|notes|figures|scribe):/.test(channel)
    const shown = channel === 'settings:set' || channel === 'settings:test' || privateChannel ? `<${channel}>` : summarize(args)
    try {
      const result = await fn(event, ...args)
      ipcLog.debug(`${channel} ${JSON.stringify(shown)} → ok ${ms(t)}ms`)
      return result
    } catch (e) {
      // 业务拒绝（同名、非法路径等）只记一行；系统错误与代码缺陷才带堆栈
      const unexpected = !(e instanceof Error) || 'code' in e || e instanceof TypeError || e instanceof RangeError || e instanceof ReferenceError
      if (privateChannel) ipcLog.warn(`${channel} → 失败 ${ms(t)}ms`)
      else if (unexpected) ipcLog.error(`${channel} ${JSON.stringify(shown)} → 失败 ${ms(t)}ms: ${e instanceof Error ? e.stack : e}`)
      else ipcLog.warn(`${channel} ${JSON.stringify(shown)} → 拒绝 ${ms(t)}ms: ${(e as Error).message}`)
      throw e
    }
  })
}

function registerIpc() {
  handle('locationOcr:status', (_e, options) => ocrStatus(options))
  handle('locationOcr:cached', (_e, id, language) => readOcrPages(id, language))
  handle('locationOcr:save', (_e, id, language, stamp, pages) => saveOcrPages(id, language, stamp, pages))
  handle('locationOcr:recognize', (_e, id, options, pages) => recognizePages(id, options, pages))
  handle('locationOcr:cancel', (_e, id) => cancelLocationOcr(id))
  handle('translate:load', (_e, id: string, file: string) => translator.load(id, file))
  handle('translate:start', (_e, id: string, file: string, indices?: number[]) =>
    translator.start(id, file, emitTranslate, indices)
  )
  handle('translate:startMany', (_e, items: { id: string; file: string }[]) => translator.enqueue(items, emitTranslate))
  handle('translate:cancelMany', (_e, items: { id: string; file: string }[]) => translator.cancelMany(items, emitTranslate))
  handle('translate:cancel', (_e, id: string, file: string) => translator.cancel(id, file, emitTranslate))
  handle('translate:saveRow', (_e, id: string, file: string, i: number, text: string) =>
    translator.saveRow(id, file, i, text)
  )
  ipcMain.on('app:page', (e, page: LastPage | null) => { if (e.sender === mainWindow?.webContents) lastPage = page })
  ipcMain.on('app:hold', (e, on: boolean) => { if (e.sender === mainWindow?.webContents) held = on })
  ipcMain.on('app:leave', (e) => {
    if (e.sender !== mainWindow?.webContents) return
    held = false
    if (leaving === 'quit') app.quit()
    else mainWindow.close()
  })
  handle('app:info', async () => ({
    name: 'Yi',
    version: await appVersion(),
    electron: process.versions.electron,
    chrome: process.versions.chrome,
    node: process.versions.node,
    platform: `${process.platform === 'darwin' ? 'macOS' : process.platform} ${process.arch}`,
    packaged: app.isPackaged
  }))
  handle('app:reveal', (_e, what: 'log' | 'config') => (what === 'log' ? shell.showItemInFolder(logPath()) : shell.openPath(app.getPath('userData'))))
  handle('chat:send', async (_e, id: string, req: ChatRequest, mode?: ChatMode) => (await loadChat()).send(id, req, chatDeps, mode))
  handle('chat:attach', async (_e, id: string, mode?: ChatMode) => { await chatRecovery; return chat?.attach(id, chatDeps, mode) ?? false })
  handle('chat:recovered', async (_e, id: string, mode?: ChatMode) => { await chatRecovery; return (await loadChat()).recovered(id, mode) })
  handle('chat:acknowledge', async (_e, id: string, mode?: ChatMode) => (await loadChat()).acknowledge(id, mode))
  handle('chat:again', async (_e, id: string, req: ChatRequest, mode?: ChatMode) => (await loadChat()).resumeTurn(id, req, chatDeps, mode))
  handle('chat:answer', (_e, id: string, allow: boolean) => chat?.answer(id, allow === true))
  handle('chat:cancel', (_e, id: string, mode?: ChatMode) => chat?.cancel(id, mode))
  handle('chat:work', async (_e, id: string) => { await chatRecovery; return (await loadChat()).work(id) })
  handle('chat:resume', async (_e, id: string, req: ChatRequest, keep: boolean | string) => (await loadChat()).resumeWork(id, req, keep, chatDeps))
  handle('chat:endWork', async (_e, id: string) => (await loadChat()).endWork(id, chatDeps))
  handle('chat:reset', async (_e, id: string, mode?: ChatMode) => (await loadChat()).reset(id, mode))
  handle('chat:dropCaptures', async (_e, id: string, files: string[]) => (await loadChat()).dropCaptures(id, files))
  handle('chat:history', async (_e, id: string, mode?: ChatMode) => (await loadChat()).history(id, mode))
  handle('chat:save', async (_e, id: string, messages: StoredChatMessage[], mode?: ChatMode) => (await loadChat()).saveHistory(id, messages, mode))
  handle('chat:adopt', async (_e, id: string, before: string, after: string) => (await loadChat()).adopt(id, before, after))
  handle('chat:changes', async (_e, id: string, text: string) => (await loadChat()).changes(id, text))
  handle('chat:ignoreChanges', async (_e, id: string, text: string) => (await loadChat()).ignoreChanges(id, text))
  handle('chat:learn', async (_e, id: string, text: string) => (await loadChat()).learn(id, text, { busy: (d) => convert.isActive(d) || translator.isTranslating(d) }))
  handle('marks:list', (_e, id: string) => listMarks(id))
  handle('marks:change', async (_e, id: string, op: MarkOp) => { await changeMarks(id, op) })
  handle('marks:ask', async (_e, id: string, mark: string, text: string, translated?: string) => (await loadChat()).reply(id, mark, text, chatDeps, translated))
  handle('marks:quick', async (_e, id: string, req: QuickRequest) => (await loadChat()).quick(id, req, chatDeps))
  handle('marks:asks', (_e, id: string) => listAsks(id))
  handle('marks:twin', (_e, id: string, job: Omit<TwinJob, 'row'>) => twin(id, job))
  handle('marks:saveAsks', (_e, id: string, asks: Ask[]) => saveAsks(id, asks))
  handle('marks:stop', (_e, id: string, mark: string) => chat?.stopReply(id, mark))
  handle('notes:read', (_e, id: string) => readNotes(id))
  handle('notes:write', (_e, id: string, text: string, fresh?: boolean) => writeNotes(id, text, !!fresh))
  handle('notes:addImage', (_e, id: string, data: Uint8Array) => addNoteImage(id, data))
  handle('notes:addWidget', (_e, id: string, title: string, html: string) => addWidget(id, title, html))
  handle('notes:openWidget', async (_e, id: string, path: string, how: 'browser' | 'folder') => {
    const file = await widgetFile(id, path)
    await access(file)
    if (how === 'folder') shell.showItemInFolder(file)
    else await shell.openExternal(pathToFileURL(file).toString())
  })
  handle('notes:pages', (_e, id: string, texts: string[]) => citePages(id, texts))
  handle('notes:pageRow', (_e, id: string, page: number, markdown: string) => pageStart(id, page, markdown))
  handle('notes:versions', (_e, id: string) => noteVersions(id))
  handle('images:edit', async (_e, id: string, file: string, op: unknown) => applyImage(await docPath(id), file, op, imageEngine))
  handle('images:restore', async (_e, id: string, backup: string) => restoreImage(await docPath(id), backup, imageEngine))
  // 右键「复制图片」：由浏览器复制指针下已经显示出来的那张，不接收路径
  handle('images:copyAt', (e, x: number, y: number) => e.sender.copyImageAt(Math.round(Number(x)), Math.round(Number(y))))
  handle('images:reveal', async (_e, id: string, file: string) => shell.showItemInFolder((await assetFile(await docPath(id), file, [...VIEWABLE, '.svg'])).abs))
  handle('prompts:list', () => listPrompts())
  handle('prompts:save', (_e, list: unknown) => savePrompts(list))
  handle('memory:list', () => listPreferences())
  handle('memory:add', async (_e, text: string) => (await rememberPreference(text, 'manual')).list)
  handle('memory:update', (_e, id: string, patch: { text?: string; enabled?: boolean }) => editPreference(id, patch))
  handle('memory:remove', (_e, id: string) => deletePreference(id))
  handle('settings:get', () => getSettings())
  handle('settings:set', async (_e, value: Settings) => { await setSettings(value); await scribe?.settingsChanged(emitScribe) })
  handle('settings:busy', async () => convert.activeCount() + translator.translatingCount() + (scribe?.activeCount() ?? 0))
  onUsage((usage) => BrowserWindow.getAllWindows().forEach((w) => w.webContents.send('claude:usage', usage)))
  handle('settings:claude', (_e, force?: boolean) => claudeStatus(force))
  handle('settings:codex', (_e, force?: boolean) => codexStatus(force))
  // 要用到 Agent 那一套，点了测试才载入
  handle('settings:test', async (_e, run: string, value: Settings, check: ModelCheck) => (await import('./model-test')).testModel(run, value, check))
  handle('settings:stopTest', async (_e, run: string) => (await import('./model-test')).stopModelTest(run))
  handle('settings:pickLibraryDir', async () => {
    const r = await dialog.showOpenDialog({ properties: ['openDirectory', 'createDirectory'], title: '选择文档库位置' })
    return r.canceled ? null : r.filePaths[0]
  })

  // 写到哪里只由保存框决定，不接受界面传来的路径
  let exported = ''
  handle('export:text', (_e, id: string, file: string, kind: ExportKind) => exportText(id, file, kind).then(async (r) => ({ ...r, text: absolutePaths(r.text, await docPath(id)) }))) // 只用来复制
  handle('export:save', async (_e, docs: { id: string; file: string }[], kind: ExportKind) => {
    if (docs.length === 1) {
      const r = await dialog.showSaveDialog({ defaultPath: await defaultName(docs[0].id, kind), filters: [{ name: 'Markdown', extensions: ['md'] }] })
      if (r.canceled || !r.filePath) return null
      exported = r.filePath
      return [await exportTo(r.filePath, docs[0].id, docs[0].file, kind)]
    }
    const r = await dialog.showOpenDialog({ properties: ['openDirectory', 'createDirectory'], buttonLabel: '导出到这里' })
    if (r.canceled || !r.filePaths[0]) return null
    const done = await exportAll(r.filePaths[0], docs, kind)
    exported = done[0]?.path ?? ''
    return done
  })
  handle('notes:export', async (_e, id: string, text: string) => {
    const r = await dialog.showSaveDialog({ defaultPath: await noteName(id), filters: [{ name: 'Markdown', extensions: ['md'] }] })
    if (r.canceled || !r.filePath) return null
    exported = r.filePath
    return exportNote(r.filePath, id, text)
  })
  handle('export:reveal', () => { if (exported) shell.showItemInFolder(exported) })

  handle('figures:restore', (_e, id: string, text: string) => refigure(id, text))
  handle('search:warm', (_e, docs: { id: string; file: string }[]) => warmSearch(docs))
  handle('search:library', (_e, docs: { id: string; file: string }[], query: LibraryQuery) => searchLibrary(docs, query))
  handle('library:list', async () => {
    const early = firstList
    firstList = null
    const list = await early
    // 有没做完的转换或复核时状态马上会变，重新读
    return withScribing(list && !list.docs.some((d) => d.stage === 'failed' || d.reviewIncomplete) ? list : await listDocs(convert.isActive, translator.isTranslating))
  })
  handle('library:read', async (_e, id: string, file: string) => readFile(await docPath(id, file), 'utf8'))
  handle('library:readPdf', async (_e, id: string) => readFile(await docPath(id, '00_original.pdf')))
  handle('library:write', async (_e, id: string, file: string, content: string) =>
    atomicWrite(await docPath(id, file), content)
  )
  handle('library:createFolder', (_e, name: string, parent?: string) => createFolder(name, parent))
  handle('library:moveFolder', (_e, id: string, parent: string | null, order?: string[]) => moveFolder(id, parent, order))
  handle('library:renameFolder', (_e, id: string, name: string) => renameFolder(id, name))
  handle('library:removeFolder', (_e, id: string) => removeFolder(id))
  handle('library:moveDoc', (_e, id: string | string[], folder: string | null, order?: string[]) => moveDoc(id, folder, order))
  handle('library:rename', (_e, id: string, title: string) => renameDoc(id, title))
  handle('library:remove', async (_e, id: string) => { cancelLocationOcr(id); translator.cancelDoc(id, emitTranslate); await chat?.dispose(id); await scribe?.dispose(id); await convert.cancel(id); await trashDoc(id) }) // 在翻译或排队的先停掉，免得往已删的文件夹里写
  handle('library:path', (_e, id: string) => docPath(id))
  handle('library:reveal', async (_e, id: string) => { // 直接打开这一篇的文件夹
    const failed = await shell.openPath(await docPath(id))
    if (failed) throw new Error(failed)
  })
  handle('library:importMarkdown', async () => {
    const r = await dialog.showOpenDialog({ properties: ['openFile'], filters: [{ name: 'Markdown', extensions: ['md', 'markdown'] }] })
    return r.canceled ? null : importMarkdownFile(r.filePaths[0])
  })

  handle('scribe:create', async (_e, paths: string[]) => (await loadScribe()).create(paths))
  handle('scribe:again', async (_e, id: string) => {
    if (chat?.isActive(id)) throw new Error('这篇文档正在处理对话请求')
    if (convert.isActive(id)) throw new Error('这篇文档正在转换')
    translator.cancelDoc(id, emitTranslate) // 稿子要换，译到一半的先停
    await (await loadScribe()).again(id)
  })
  handle('scribe:keep', async (_e, id: string) => (await loadScribe()).keep(id))
  handle('scribe:get', async (_e, id: string) => (await loadScribe()).get(id))
  handle('scribe:defaults', async () => (await loadScribe()).defaults())
  handle('scribe:edit', async (_e, id: string, goal: string, rules: string) => (await loadScribe()).edit(id, goal, rules))
  handle('scribe:start', async (_e, id: string, goal: string, rules: string) => (await loadScribe()).start(id, goal, rules, emitScribe))
  handle('scribe:resume', async (_e, id: string, note: string) => (await loadScribe()).resume(id, note, emitScribe))
  handle('scribe:tell', async (_e, id: string, text: string) => (await loadScribe()).tell(id, text, emitScribe))
  handle('scribe:stop', (_e, id: string) => scribe?.stop(id))
  handle('scribe:reset', async (_e, id: string) => (await loadScribe()).reset(id, emitScribe))
  handle('scribe:answer', (_e, id: string, allow: boolean) => scribe?.answer(id, allow === true))
  handle('scribe:draft', async (_e, id: string) => (await loadScribe()).draft(id))

  handle('convert:pickPdfs', async () => {
    const r = await dialog.showOpenDialog({ properties: ['openFile', 'multiSelections'], filters: [{ name: 'PDF', extensions: ['pdf'] }] })
    return r.canceled ? [] : r.filePaths
  })
  handle('convert:startMany', (_e, paths: string[]) => convert.startMany(paths, emit))
  handle('convert:cancelAll', () => convert.cancelAll())
  handle('convert:start', (_e, pdf: string) => convert.start(pdf, emit))
  handle('convert:retry', (_e, id: string) => convert.retry(id, emit))
  handle('convert:cancel', (_e, id: string) => convert.cancel(id))
  handle('convert:review', (_e, id: string, fresh?: boolean) => {
    if (chat?.isActive(id)) throw new Error('这篇文档正在处理对话请求')
    return convert.review(id, emit, fresh === true)
  })
  handle('convert:dismissReview', (_e, id: string) => convert.dismissReview(id))
  handle('convert:draft', (_e, id: string) => convert.draftNow(id))
  handle('convert:progress', () => [...convertProgress.values()])

  // 本机 Marker：状态、一键安装、卸载。安装的输出实时推给设置页。
  const emitMarker = (event: MarkerEvent) => BrowserWindow.getAllWindows().forEach((w) => w.webContents.send('marker:event', event))
  handle('marker:status', async (_e, options?: { version?: boolean; path?: string }) => markerStatus(markerHome(), options?.path ?? (await getSettings()).markerPath, options?.version !== false))
  handle('marker:install', async () => {
    try {
      await installMarker(markerHome(), (line) => emitMarker({ phase: 'line', line }))
      emitMarker({ phase: 'done' })
    } catch (e) {
      emitMarker({ phase: 'error', error: e instanceof Error ? e.message : String(e) })
      throw e
    }
  })
  handle('marker:cancelInstall', () => cancelInstall())
  handle('marker:uninstall', () => uninstallMarker(markerHome()))
}

process.on('exit', (code) => log.info(`进程退出 code=${code}`))
app.on('before-quit', (e) => {
  if (askFirst(e, 'quit')) return
  log.info('应用即将退出')
  scribe?.stopAll()
  killMarker() // 退出时不留下还在跑的 Marker
})
app.on('child-process-gone', (_e, d) => log.error(`子进程异常：${d.type} ${d.reason} exitCode=${d.exitCode}`))

app.on('will-quit', () => {
  try { if (lastBounds) writeFileSync(boundsFile(), JSON.stringify(lastBounds)) } catch (e) { log.warn(`没记下退出前的窗口大小：${String(e)}`) }
  try { writeFileSync(pageFile(), JSON.stringify(lastPage)) } catch (e) { log.warn(`没记下退出前的页面：${String(e)}`) }
})

app.whenReady().then(() => {
  lastPage = savedPage()
  lastBounds = savedBounds()
  // yi-asset://doc/<文档id>/<相对路径>：仅提供文档文件夹内的本地图片。
  protocol.handle('yi-asset', async (request) => {
    try {
      const [, id, ...rest] = new URL(request.url).pathname.split('/').map(decodeURIComponent)
      return await net.fetch(pathToFileURL(await docPath(id, rest.join('/'))).toString())
    } catch (e) {
      logger('asset').warn(`图片请求失败 ${request.url}: ${e instanceof Error ? e.message : e}`)
      return new Response('Not found', { status: 404 })
    }
  })
  protocol.handle('yi-widget', (request) => serveWidget(request.url))
  // 打包版用 Info.plist 里的 icns；开发模式跑的是 Electron.app，需手动替换 Dock 图标
  if (!app.isPackaged && !hidden) app.dock?.setIcon(join(__dirname, '../../build/icon.png'))
  registerIpc()
  // 「自动翻译」打开时，转换完成后接着翻译（默认关闭）。
  convert.onReady(translateNew)
  // 先开窗口，页面加载与下面的日志并行；启动信息不挡界面
  const recovering = convert.recover(emit).catch(() => log.warn('恢复复核失败'))
  chatRecovery = recovering.then(chatInterrupted).then(async (left) => { if (left) await (await loadChat()).recover(chatDeps) }).catch(() => log.warn('恢复对话任务失败'))
  createWindow()
  setTimeout(() => void loadChat().catch(() => {}), 4000) // 界面都稳下来了再载入，第一次打开对话时不用等
  app.on('activate', () => (mainWindow ? mainWindow.show() : createWindow()))
  void (async () => {
    const settings = await getSettings()
    log.info(
      `启动 Yi ${await appVersion()} | electron ${process.versions.electron} chrome ${process.versions.chrome} node ${process.versions.node} | ${process.platform}-${process.arch} | packaged=${app.isPackaged}`
    )
    log.info(`日志=${logPath()} userData=${app.getPath('userData')} 文档库=${settings.libraryDir}`)
    log.info(`配置状态：datalabKey=${!!settings.datalabKey} pipeline=${!!settings.pipelineId} agentKey=${!!settings.agentKey} agentModel=${settings.agentModel} agentBase=${settings.agentBaseUrl} 翻译模型=${settings.model || '沿用 Agent'} 语言=${settings.targetLanguage}`)
  })()
})

app.on('window-all-closed', () => process.platform !== 'darwin' && app.quit())
