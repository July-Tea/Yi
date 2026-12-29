import type { LiveRun } from './live'
import type { ScribeEvent, ScribeSnapshot } from './scribe'
import type { PauseReason, WorkDone, WorkView } from './work'
import type { NoteDraft, NoteView } from './notes'
import type { FoundDoc, LibraryQuery } from './library-search'
import type { Prompt } from './prompts'
import type { Mark, MarkOp } from './marks'
import type { Span, TwinJob } from './twin'
import type { NoteEdit, NotePatch, NoteVersion } from './notes'
import type { OcrLanguage, OcrOptions, OcrStatus, PdfTextPage } from './pdf-location'
/** PDF 提取引擎：云端 Datalab，或本机运行的 Marker */
export type ExtractEngine = 'datalab' | 'marker'
export type MarkerMode = 'auto' | 'fast' | 'balanced' | 'vllm' | 'no_ocr'

export interface MarkerStatus {
  installed: boolean
  /** 实际会用的 marker_single 路径 */
  binary: string
  /** 由 Yi 安装并管理（而不是用户自己指定的路径） */
  managed: boolean
  version?: string
  /** 能找到 uv（一键安装需要） */
  uv: boolean
  /** 能找到 llama-server（均衡、高精度模式要靠它跑视觉模型） */
  llama: boolean
  installing: boolean
  /** 安装过程最近一行输出 */
  line?: string
}

export interface MarkerEvent {
  phase: 'line' | 'done' | 'error'
  line?: string
  error?: string
}

export interface Settings {
  /** PDF 提取用哪个引擎 */
  extractEngine: ExtractEngine
  /** Marker 的识别模式（auto 由 Marker 按设备自选） */
  markerMode: MarkerMode
  /** 自己装好的 marker_single 路径；留空用 Yi 安装的那份 */
  markerPath: string
  /** 清洗与翻译的模型（可选）：留空的项沿用 Agent 模型 */
  baseUrl: string
  model: string
  apiKey: string
  datalabKey: string
  pipelineId: string
  libraryDir: string
  targetLanguage: string
  /** Agent 模型（主配置）：复核与对话用，需支持工具调用和图片输入 */
  agentBaseUrl: string
  agentModel: string
  agentKey: string
  /** Agent 模型用本机的 Claude Code：opus、sonnet、haiku，或 default（它自己设的模型）；空的就是自定义，用上面填的接口 */
  agentClaude: string
  /** 或用本机的 Codex：模型名。和 agentClaude 只填一个 */
  agentCodex: string
  /** 清洗与翻译模型同样 */
  workerClaude: string
  /** 翻译模型用本机的 Codex：模型名；空的就是不用。和 workerClaude 只填一个 */
  workerCodex: string
  /** 转换后用视觉模型对着 PDF 页面自动复核 */
  agentReview: boolean
  /** 转换完成后，按内容把文献放进已有的合适文件夹（不会新建文件夹） */
  autoFile: boolean
  /** 转换完成后自动开始翻译 */
  autoTranslate: boolean
  /** 批注同步到另一种语言时，请翻译模型找出对应的是哪几个字；关掉只标到句子 */
  syncMarks: boolean
  /** 批量导入时同时提取（Datalab）的文档数 */
  extractConcurrency: number
  /** 同时整理、同时复核的文档数（两段各自计数）；某篇做完一段就让出名额，下一篇马上接上 */
  concurrency: number
}

/** Claude Code 的一项额度：用了百分之几，什么时候恢复 */
export interface ClaudeLimit { name: string; percent: number; resets: number | null }
/** 本机的 Claude Code：装没装、登录没有、额度。不含账号信息 */
export interface ClaudeStatus { installed: boolean; version?: string; signedIn: boolean; /** 用的是自己配的接口（三方 API 等），没有额度可看 */ own?: boolean; plan?: string; limits: ClaudeLimit[] }
/** 本机的 Codex。用户自己配了模型服务的，不登录也算 signedIn；models 是它现在能用的，preferred 是它自己设的那个 */
export interface CodexStatus extends ClaudeStatus { models: { id: string; name: string }[]; preferred?: string }
/** 额度有变化。low：清洗、翻译在用，而且剩得不多了，要提醒的那几项 */
export interface ClaudeUsage { source: 'claude' | 'codex'; limits: ClaudeLimit[]; low: ClaudeLimit[] }

/** 设置里测试模型的各项：前四项是 Agent 模型要会的，translate 给清洗与翻译模型。用 Claude Code、Codex 时只试 toolImage，它把前三项都包含了 */
export type ModelCheck = 'reply' | 'image' | 'tool' | 'toolImage' | 'translate'
export interface ModelCheckResult {
  ok: boolean
  ms: number
  /** 没通过的原因 */
  reason?: string
  /** 试译的一句 */
  sample?: { from: string; to: string }
}

export interface FolderRecord {
  id: string
  name: string
  /** 父文件夹 id；顶层为空 */
  parent?: string
}

export interface LibraryState {
  docs: DocRecord[]
  folders: FolderRecord[]
  /** 手动排过的文档与文件夹 id；只有同一层里的先后有意义，没排过的不在里面 */
  order: string[]
}

/** 从文首提取的文献信息（每项都有文内依据，缺的留空） */
export interface PaperCard {
  authors: string[]
  year?: number
  venue?: string
  doi?: string
}

/** scribe：交给转录 Agent，还没做完（停在哪一步见 shared/scribe.ts） */
export type DocStage = 'scribe' | 'queued' | 'converting' | 'ready' | 'failed' | 'imported'

export interface Refigured { after: string; restored: number; missed: number; /** 截下来的图片（相对路径），放弃时要删掉 */ files: string[] }

export interface DocRecord {
  /** 文档文件夹名，同时作为唯一 id */
  id: string
  title: string
  stage: DocStage
  updated: string
  error?: string
  /** 文件夹内的 Markdown 文件（相对路径） */
  files: string[]
  /** 默认打开的文件 */
  primary?: string
  hasPdf: boolean
  /** 所在文件夹 id；未分类为空 */
  folder?: string
  /** 文献卡片：作者、年份、期刊、DOI */
  paper?: PaperCard
  /** 与库中另一篇文献的 DOI 或标题相同 */
  duplicateOf?: string
  /** 上次复核有 Agent 没跑成 */
  reviewIncomplete?: boolean
  /** 没跑成的原因 */
  reviewError?: string
  /** 复核跑成的个数，如 "10/11" */
  reviewCount?: string
  /** 还差哪一步，如「第 15 部分和终审没做完，还差 9 页」 */
  reviewLeft?: string
  /** 上次复核的进度还在，可以接着做 */
  reviewResumable?: boolean
  /** 正在单独重新复核 */
  reviewing?: boolean
  /** 已有译文文件（译了一部分也算） */
  translated?: boolean
  /** 正在翻译，或在翻译队列里等着 */
  translating?: boolean
  /** 转录 Agent 正在做这一篇 */
  scribing?: 'running' | 'queued'
}

export interface ConvertEvent {
  id: string
  stage: 'queued' | 'extracting' | 'cleaning' | 'reviewing' | 'complete' | 'error' | 'cancelled'
  message?: string
  current?: number
  total?: number
  /** 这一段做完了，在等名额（stage 是即将进入的那一段） */
  waiting?: boolean
  /** 整理与复核阶段正在做什么（只含页码、次数，不含正文） */
  agents?: AgentActivity[]
  /** 复核阶段：各页走到哪了 */
  flow?: ReviewFlow
  /** 只重新复核（不重新提取、整理） */
  reviewOnly?: boolean
  /** 结束时：有 Agent 没能完成复核 */
  incomplete?: boolean
  /** 没能完成的原因 */
  reason?: string
  /** 结束时：整理阶段做了什么（只有数量） */
  summary?: { figures: number; rescued: number }
}

/** 复核的四个阶段，按先后 */
export type ReviewStage = 'part' | 'copy' | 'table' | 'final'

/** 复核走到哪了，按页记（只有页码和原因的种类，不含正文） */
export interface ReviewFlow {
  startedAt: number
  /** 原页一共几页 */
  pages: number
  /** 分段要看的页、看过的页 */
  mine: number[]
  looked: number[]
  /** 抄过表格的页 */
  copied: number[]
  /** 终审要重看的页和原因；看过的页 */
  again: { page: number; why: string }[]
  rechecked: number[]
  /** 正在用哪个模型 */
  using?: string
}

export interface AgentActivity {
  name: string
  doing: string
  /** 复核里属于哪个阶段 */
  stage?: ReviewStage
  /** 正在看（或负责）原页第几页 */
  page?: number
  /** 还没轮到 */
  waiting?: boolean
  /** 接口断了，等着接上 */
  retrying?: boolean
  done?: boolean
  failed?: boolean
}

export type RowStatus = 'done' | 'stale' | 'pending' | 'running' | 'failed'

export interface PairRow {
  index: number
  source: string
  translation: string | null
  status: RowStatus
  /** 代码、公式、纯图片段落原样保留，不送翻译 */
  verbatim: boolean
  manual?: boolean
  /** 重试后仍保留英文、被接受的短段落 */
  kept?: boolean
  error?: string
}

export interface PairState {
  rows: PairRow[]
  language: string
  running: boolean
}

/** 导出哪一种：原文、译文 */
export type ExportKind = 'source' | 'translated'
export interface ExportResult {
  path: string
  /** 没翻译、用原文顶上的段数 */
  missing: number
  /** 没复制成的图片数 */
  lost: number
}

export type TranslateEvent =
  | { id: string; file: string; type: 'row'; row: Pick<PairRow, 'index' | 'status' | 'translation' | 'error' | 'manual'> }
  | { id: string; file: string; type: 'end'; cancelled: boolean; saveError?: string; failed?: number; /** 失败的原因 */ reason?: string; /** 额度用完、没登录，提前停下时还没译的段数 */ left?: number }

export interface AppInfo {
  name: string
  version: string
  electron: string
  chrome: string
  node: string
  platform: string
  packaged: boolean
}

/** 用户的偏好：Agent 在对话里自动记下，复核与对话都会遵守；用户可在设置里改、停用、删除。 */
export interface Preference {
  id: string
  text: string
  enabled: boolean
  createdAt: string
  source: 'chat' | 'manual'
}

/** 复核时 Agent 拿不准、保持原样的一处，交给后面的 Agent 再看 */
export interface ReviewQuestion {
  /** 稿子里的一小段原文，用来定位 */
  where: string
  question: string
}

export interface AskTurn { q: string; /** 用提示词问的：它的名字 */ prompt?: string; a: string; state: 'busy' | 'done' | 'stopped' | 'failed'; error?: string }
/** 划一处就地问的几句 */
export interface Ask { key: string; anchor: Pick<Mark, 'side' | 'quote' | 'prefix' | 'suffix' | 'pos'>; turns: AskTurn[] }

/** 落盘的对话记录（界面状态的精简版：提议只留状态，不留整篇稿子） */
/** 划一处就地问 */
export interface QuickRequest {
  key: string
  anchor: Pick<Mark, 'quote' | 'prefix' | 'suffix' | 'pos'>
  /** 已经问过的 */
  turns?: { q: string; a: string }[]
  message?: string
  text: string
  translated?: string
}

/** 「提问」交给「修改」的一件事 */
export interface Handed {
  id: string
  /** 要改什么，写给「修改」看的 */
  request: string
  /** 说的是稿子里哪一段 */
  quote?: string
  /** 用户当时的原话 */
  said: string
  /** 要动图片：图片一改就生效，得用户点了才开始 */
  images?: boolean
  /** 已经发给「修改」了 */
  sent?: boolean
  /** 上次告诉「提问」时的结果；没变就不再说 */
  told?: string
}

export interface StoredChatMessage {
  role: 'user' | 'agent'
  text: string
  /** 用提示词说的：它的名字；text 仍是全文 */
  prompt?: string
  quote?: string
  /** 「提问」里：这一轮交出去的事 */
  handed?: Handed[]
  /** 「修改」里：这句是「提问」交来的，对应哪一件 */
  from?: string
  remembered?: { preference: Preference; removed?: boolean }[]
  images?: { edit: ImageEdit; restored?: boolean }[]
  captures?: Capture[]
  wrote?: Wrote[]
  proposal?: { state: 'applied' | 'discarded' | 'expired' }
  error?: string
  activity?: ChatActivity[]
  parts?: ChatReplyPart[]
  stopped?: boolean
  /** 目标或任务停在了这一条；之后说的话，继续时一并交给它 */
  paused?: PauseReason
  /** 目标或任务在这一条做完了 */
  finished?: WorkDone
  /** 退出时没答完，还能接着答 */
  cut?: boolean
  /** 就地问过、转到这里接着聊的：Agent 还没见过，下次说话时一起带上 */
  carried?: boolean
}

/** AI 在回答时动了笔记或批注的一处 */
export interface Wrote {
  what: 'note' | 'mark'
  /** 写进去的全文；批注是划中的原话 */
  text: string
  ref?: string
  /** 写在笔记的哪个标题下 */
  under?: string
  /** 那个标题属于哪一大节 */
  within?: string
  /** 只动了排版 */
  layout?: boolean
  /** 改了哪几个字：撤销、恢复、在笔记里找到它都靠这个 */
  patch?: NotePatch
  undone?: boolean
}

export type ChatReplyPart = { type: 'text'; text: string } | { type: 'activity'; steps: ChatActivity[] }

export interface ChatActivity {
  key: string
  tool?: string
  label: string
  status: 'running' | 'succeeded' | 'failed' | 'interrupted'
  startedAt: number
  finishedAt?: number
  /** 转录页展开看的：执行的命令、写了什么 */
  detail?: string
  /** 命令的输出（太长只留结尾） */
  output?: string
}

/** 从用户手改里学到的偏好 */
export interface LearnResult {
  learned: Preference[]
  /** 这次看了几处手改 */
  changes: number
}

/** 对一张图片做了一次修改（原图已备份，可还原） */
export interface ImageEdit {
  /** 如 assets/x.png */
  file: string
  /** 给人看的一句话，如「顺时针旋转 90°」 */
  action: string
  width: number
  height: number
  beforeWidth: number
  beforeHeight: number
  /** 备份在文档文件夹里的相对路径，还原时用 */
  backup: string
}

/** ask：提问，只读稿子；edit：修改，给出改动由用户采纳。各有各的对话。 */
export type ChatMode = 'ask' | 'edit'

export interface ChatRequest {
  file?: string
  /** 发送时编辑器里的全文（Agent 在它的副本上改） */
  text: string
  /** 用户眼前是译文时，译文的全文：提问就看着它答，引用的话才对得上 */
  translated?: string
  /** 用户选中的内容（可选） */
  selection?: string
  /** 在笔记页说的话：连同眼前的笔记和光标、选区一起给 */
  note?: NoteView
  /** 就地问过、转来接着聊的那几句 */
  carried?: StoredChatMessage[]
  /** 「提问」替用户交来的 */
  handed?: Pick<Handed, 'id' | 'said' | 'images'>
  /** 之前交给「修改」的事有了什么结果 */
  news?: string
  message: string
  /** 用提示词说的：它的名字，只给界面显示 */
  prompt?: string
}

/** 从 PDF 截下来的图 */
export interface Capture { file: string; page: number; width: number; height: number }

/** 要用户点头的事。outside：要在沙箱外面跑这条命令；不然是联网，没有 host 的是整条命令要联网（Codex 的沙箱不能按网站放行） */
export interface SandboxAsk { host?: string; command: string; outside?: boolean; reason?: string }
export type ChatEvent = { id: string; mode: ChatMode } & (
  | { type: 'activity'; activity: ChatActivity }
  | { type: 'text'; delta: string }
  /** 说到一半接口断了，会重新说：刚才那半截不要了 */
  | { type: 'retract' }
  | { type: 'step'; doing: string }
  /** 目标和任务的最新进度；null 是没有了 */
  | { type: 'work'; work: WorkView | null }
  /** 窗口重新打开：正在处理的这一轮到目前为止的全部过程，之后的事件接着往上加 */
  | { type: 'live'; run: LiveRun }
  /** 这一条处理完了，前面的事件都已发出 */
  | { type: 'end' }
  | { type: 'remembered'; preference: Preference }
  /** 提问时沙箱要联网或提权，等用户点头；null 是问完了 */
  | { type: 'ask'; ask: SandboxAsk | null }
  | { type: 'handed'; handed: Handed }
  | { type: 'image'; edit: ImageEdit }
  | { type: 'capture'; capture: Capture }
  | ({ type: 'wrote' } & Omit<Wrote, 'undone'>)
)

/** AI 动了批注或笔记，或正在评论里回复 */
export type MarkEvent =
  | { id: string; type: 'marks'; op: MarkOp }
  | { id: string; type: 'notes'; edit: NoteEdit; before: string; after: string; /** 哪份对话写的 */ mode: ChatMode; wrote: Wrote }
  /** AI 正在往笔记里写、还没写完的内容；null 是写完或没写成 */
  | { id: string; type: 'note-draft'; draft: NoteDraft | null }
  | { id: string; type: 'reply'; mark: string; delta: string }

export interface ChatResult {
  reply: string
  /** Agent 改过稿子时给出改后的全文，由用户决定是否采纳 */
  proposal?: string
  stopped?: string
  /** 这一轮交给「修改」的事 */
  handed?: Handed[]
  /** 目标或任务没做完，停下了，可以继续 */
  paused?: PauseReason
  finished?: WorkDone
  /** 普通的一问，退出时没答完，可以继续 */
  cut?: boolean
}

/** 正看着哪一篇、哪个视图：关了窗口再打开时用 */
export interface LastPage { id: string; mode?: string }

export interface YiApi {
  locationOcr: {
    status(options: OcrOptions): Promise<OcrStatus>
    cached(id: string, language: OcrLanguage): Promise<{ stamp: string; pages: Record<number, PdfTextPage> }>
    save(id: string, language: OcrLanguage, stamp: string, pages: Record<number, PdfTextPage>): Promise<void>
    recognize(id: string, options: OcrOptions, pages: number[]): Promise<OcrStatus | { state: 'complete'; stamp: string; bytes: Uint8Array } | { state: 'busy' | 'large' | 'failed' | 'cancelled' }>
    cancel(id: string): Promise<void>
  }
  app: {
    info(): Promise<AppInfo>
    /** 关窗口前看着的那一页；应用刚启动时没有 */
    lastPage: LastPage | null
    keepPage(page: LastPage | null): void
    /** 有没保存的设置：关窗口、退出前先来问 */
    hold(on: boolean): void
    onAskLeave(listener: () => void): () => void
    /** 问过了，接着关窗口或退出 */
    leave(): void
    reveal(what: 'log' | 'config'): Promise<void>
    /** 触控板双指轻点两下。 */
    onSmartZoom(listener: () => void): () => void
  }
  chat: {
    /** 正在处理就接上：先发一个 live 事件补齐过程，返回 true；没在处理返回 false */
    attach(id: string, mode?: ChatMode): Promise<boolean>
    /** 答复提问时的联网、提权请求 */
    answer(id: string, allow: boolean): Promise<void>
    send(id: string, request: ChatRequest, mode?: ChatMode): Promise<ChatResult>
    /** 正在处理就等到有结果；没在处理时，给出窗口关着期间做完、还没进对话记录的那一轮 */
    recovered(id: string, mode?: ChatMode): Promise<{ request: ChatRequest; result: ChatResult } | null>
    acknowledge(id: string, mode?: ChatMode): Promise<void>
    /** 上次没答完就退出了，从断的地方接着答 */
    again(id: string, request: ChatRequest, mode?: ChatMode): Promise<ChatResult>
    cancel(id: string, mode?: ChatMode): Promise<void>
    /** 停着的或正在做的目标、任务 */
    work(id: string): Promise<WorkView | null>
    /** 接着做。message 是用户补充的话，可以是空的；keep 表示上次做到一半的改动还要 */
    resume(id: string, request: ChatRequest, /** 上次做到一半的稿子还要不要；用户去掉过几处的，给去掉以后的全文 */ keep: boolean | string): Promise<ChatResult>
    /** 不做了：停下并丢掉进度 */
    endWork(id: string): Promise<void>
    reset(id: string, mode?: ChatMode): Promise<void>
    history(id: string, mode?: ChatMode): Promise<StoredChatMessage[]>
    /** 空数组表示清空 */
    save(id: string, messages: StoredChatMessage[], mode?: ChatMode): Promise<void>
    /** 放弃了改动：没用上的 PDF 截图一并清掉 */
    dropCaptures(id: string, files: string[]): Promise<void>
    /** 采纳了 Agent 的改动：让「用户手改了几处」的基线跟着走 */
    adopt(id: string, before: string, after: string): Promise<void>
    /** 相对复核结果，用户手改了几处 */
    changes(id: string, text: string): Promise<number>
    /** 这几处手改不用学，以后也不再提 */
    ignoreChanges(id: string, text: string): Promise<void>
    /** 从用户的手改里学偏好（自动记住，可在设置里删） */
    learn(id: string, text: string): Promise<LearnResult>
    onEvent(listener: (event: ChatEvent) => void): () => void
  }
  marks: {
    list(id: string): Promise<Mark[]>
    change(id: string, op: MarkOp): Promise<void>
    /** 请 AI 在这条评论下回复；text 是稿子现在的全文 */
    /** translated：批注划在译文上时，译文的全文 */
    ask(id: string, mark: string, text: string, translated?: string): Promise<void>
    stop(id: string, mark: string): Promise<void>
    /** 划一处就地问一句，或请 AI 代拟一句笔记；边写边发 reply 事件（mark 是 key），停下了返回空的 */
    quick(id: string, req: QuickRequest): Promise<string>
    /** 就地问过的几处，跟着文档存 */
    asks(id: string): Promise<Ask[]>
    saveAsks(id: string, asks: Ask[]): Promise<void>
    /** 划中的字在另一种语言的那一段里是哪几截；空的是没有对应的字，null 是没去问 */
    twin(id: string, job: Omit<TwinJob, 'row'>): Promise<Span[] | null>
    onEvent(listener: (event: MarkEvent) => void): () => void
  }
  notes: {
    read(id: string): Promise<string>
    /** fresh：整篇换掉（恢复旧版本），单独记一版 */
    write(id: string, text: string, fresh?: boolean): Promise<void>
    versions(id: string): Promise<NoteVersion[]>
    /** 这几段原文各在 PDF 第几页；不知道的为 null */
    pages(id: string, texts: string[]): Promise<(number | null)[]>
    /** 第几页开头的是稿子的第几段 */
    pageRow(id: string, page: number, markdown: string): Promise<number | null>
    /** 存成 assets/ 下的新图片，返回相对路径 */
    /** 一个 HTML 文件放进 widgets/，返回笔记里写的路径 */
    addWidget(id: string, title: string, html: string): Promise<string>
    openWidget(id: string, path: string, how: 'browser' | 'folder'): Promise<void>
    addImage(id: string, data: Uint8Array): Promise<string>
    /** 弹出保存框，连同用到的图片写出去；取消返回 null */
    export(id: string, text: string): Promise<ExportResult | null>
  }
  images: {
    /** op 见 main/images.ts 的 ImageOp：crop、trim、rotate、flip、resize */
    edit(id: string, file: string, op: unknown): Promise<ImageEdit>
    /** 还原到某个备份；还原前会把当前版本也备份，所以还原本身也能撤销 */
    restore(id: string, backup: string): Promise<ImageEdit>
    /** 把窗口里这个位置显示的图片放进剪贴板 */
    copyAt(x: number, y: number): Promise<void>
    /** 在访达中显示；只认当前文档 assets/ 下的图片 */
    reveal(id: string, file: string): Promise<void>
  }
  prompts: {
    list(): Promise<Prompt[]>
    /** 整份存；什么都没写的不留 */
    save(list: Prompt[]): Promise<void>
  }
  memory: {
    list(): Promise<Preference[]>
    add(text: string): Promise<Preference[]>
    update(id: string, patch: Partial<Pick<Preference, 'text' | 'enabled'>>): Promise<Preference[]>
    remove(id: string): Promise<Preference[]>
  }
  settings: { get(): Promise<Settings>; /** 正在做的不受影响，用开工时的模型做完 */ set(value: Settings): Promise<Settings>; /** 正在转录、转换、翻译的有几篇 */ busy(): Promise<number>; claude(force?: boolean): Promise<ClaudeStatus>; codex(force?: boolean): Promise<CodexStatus>; onClaudeUsage(listener: (usage: ClaudeUsage) => void): () => void; pickLibraryDir(): Promise<string | null>; /** 用还没保存的值测模型 */ test(run: string, value: Settings, check: ModelCheck): Promise<ModelCheckResult>; stopTest(run: string): Promise<void> }
  figures: {
    /** 把误认成表格的图换回原页截图；只返回改好的全文，不写稿子 */
    restore(id: string, text: string): Promise<Refigured>
  }
  search: {
    /** 预先读好正文，查的时候更快 */
    warm(docs: { id: string; file: string }[]): Promise<void>
    /** 在这些文档的原文与译文里查找；又发起了新的查找时返回 null */
    library(docs: { id: string; file: string }[], query: LibraryQuery): Promise<FoundDoc[] | null>
  }
  library: {
    list(): Promise<LibraryState>
    createFolder(name: string, parent?: string): Promise<string>
    renameFolder(id: string, name: string): Promise<void>
    /** order：移动后目标位置里同类各项的完整顺序；不给则按没排过处理 */
    moveFolder(id: string, parent: string | null, order?: string[]): Promise<void>
    removeFolder(id: string): Promise<void>
    moveDoc(id: string | string[], folder: string | null, order?: string[]): Promise<void>
    read(id: string, file: string): Promise<string>
    readPdf(id: string): Promise<Uint8Array>
    write(id: string, file: string, content: string): Promise<void>
    rename(id: string, title: string): Promise<void>
    remove(id: string): Promise<void>
    /** 文档文件夹的完整路径 */
    path(id: string): Promise<string>
    reveal(id: string): Promise<void>
    importMarkdown(): Promise<string | null>
  }
  export: {
    text(id: string, file: string, kind: ExportKind): Promise<{ text: string; missing: number }>
    /** 弹出保存框写成文件（多篇则选文件夹）；取消返回 null */
    save(docs: { id: string; file: string }[], kind: ExportKind): Promise<ExportResult[] | null>
    /** 在访达中显示刚导出的文件 */
    reveal(): Promise<void>
  }
  convert: {
    pickPdfs(): Promise<string[]>
    start(pdfPath: string): Promise<string>
    /** 批量入队：每个 PDF 一份文档，按并发数依次处理，返回文档 id（与入参顺序一致）；库里已有的同一份 PDF 不重复导入，复用原文档并列在 reused */
    startMany(pdfPaths: string[]): Promise<{ ids: string[]; reused: string[] }>
    /** 取消所有排队中和进行中的转换 */
    cancelAll(): Promise<void>
    retry(id: string): Promise<void>
    /** 只对已转换好的文档重新跑一遍复核 */
    /** 上次没做完的接着做；fresh：整篇从头来 */
    review(id: string, fresh?: boolean): Promise<void>
    /** 不再提示这篇的复核未完成 */
    dismissReview(id: string): Promise<void>
    cancel(id: string): Promise<void>
    /** 复核改到一半的全文；没在复核时为 null */
    draft(id: string): Promise<string | null>
    /** 排队中和进行中文档的最新进度 */
    progress(): Promise<ConvertEvent[]>
    onEvent(listener: (event: ConvertEvent) => void): () => void
  }
  scribe: {
    /** 每份 PDF 建一篇等着开始的文档，返回文档 id */
    create(pdfPaths: string[]): Promise<string[]>
    /** 重新识别已有的文档：回到定目标那一步，现在的稿子等做完才换 */
    again(id: string): Promise<void>
    /** 不重新识别了，回到原来的稿子 */
    keep(id: string): Promise<void>
    get(id: string): Promise<ScribeSnapshot>
    /** 还没开始时改了目标或规则：记在这一篇里 */
    edit(id: string, goal: string, rules: string): Promise<void>
    start(id: string, goal: string, rules: string): Promise<void>
    /** 从停下的地方接着做；note 是顺便交代的话 */
    resume(id: string, note: string): Promise<void>
    /** 插一句话：正在做的，做完手头这一步就看到；停着的，带着这句话接着做 */
    tell(id: string, text: string): Promise<void>
    stop(id: string): Promise<void>
    /** 丢掉做过的，回到定目标那一步 */
    reset(id: string): Promise<void>
    answer(id: string, allow: boolean): Promise<void>
    /** 写到现在的稿子；还没动笔是空的 */
    draft(id: string): Promise<string>
    defaults(): Promise<{ goal: string; rules: string }>
    onEvent(listener: (event: ScribeEvent) => void): () => void
  }
  translate: {
    load(id: string, file: string): Promise<PairState>
    start(id: string, file: string, indices?: number[]): Promise<void>
    /** 批量翻译：按队列依次进行，同时只翻几篇 */
    startMany(items: { id: string; file: string }[]): Promise<void>
    cancel(id: string, file: string): Promise<void>
    /** 一次停掉一批：先清掉排队的，再停进行中的，不会让排队的趁机补上 */
    cancelMany(items: { id: string; file: string }[]): Promise<void>
    saveRow(id: string, file: string, index: number, text: string): Promise<void>
    onEvent(listener: (event: TranslateEvent) => void): () => void
  }
  marker: {
    /** version 为 false 时跳过取版本号（要启动一次 Marker，较慢）；path 是还没保存的自备路径，缺省用已保存的 */
    status(options?: { version?: boolean; path?: string }): Promise<MarkerStatus>
    /** 一键安装；安装期间的输出经 onEvent 推送，结束时返回 */
    install(): Promise<void>
    cancelInstall(): Promise<void>
    uninstall(): Promise<void>
    onEvent(listener: (event: MarkerEvent) => void): () => void
  }
  pathForFile(file: File): string
}
