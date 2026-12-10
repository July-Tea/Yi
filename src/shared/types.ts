export interface Settings {
  baseUrl: string
  model: string
  apiKey: string
  datalabKey: string
  pipelineId: string
  chunkParagraphs: number
  libraryDir: string
  targetLanguage: string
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
}

export type DocStage = 'converting' | 'ready' | 'failed' | 'imported'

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
  /** 译文进度（可翻译段落） */
  translated?: { done: number; total: number }
}

export interface ConvertEvent {
  id: string
  stage: 'extracting' | 'cleaning' | 'complete' | 'error' | 'cancelled'
  message?: string
  current?: number
  total?: number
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
  error?: string
}

export interface PairState {
  rows: PairRow[]
  language: string
  running: boolean
}

export type TranslateEvent =
  | { id: string; file: string; type: 'row'; row: Pick<PairRow, 'index' | 'status' | 'translation' | 'error' | 'manual'> }
  | { id: string; file: string; type: 'end'; cancelled: boolean; saveError?: string }

export interface AppInfo {
  name: string
  version: string
  electron: string
  chrome: string
  node: string
  platform: string
  packaged: boolean
}

export interface YiApi {
  app: { info(): Promise<AppInfo>; reveal(what: 'log' | 'config'): Promise<void> }
  settings: { get(): Promise<Settings>; set(value: Settings): Promise<Settings>; pickLibraryDir(): Promise<string | null> }
  library: {
    list(): Promise<LibraryState>
    createFolder(name: string, parent?: string): Promise<string>
    renameFolder(id: string, name: string): Promise<void>
    moveFolder(id: string, parent: string | null): Promise<void>
    removeFolder(id: string): Promise<void>
    moveDoc(id: string, folder: string | null): Promise<void>
    read(id: string, file: string): Promise<string>
    readPdf(id: string): Promise<Uint8Array>
    write(id: string, file: string, content: string): Promise<void>
    rename(id: string, title: string): Promise<void>
    remove(id: string): Promise<void>
    reveal(id: string): Promise<void>
    importMarkdown(): Promise<string | null>
  }
  convert: {
    pickPdf(): Promise<string | null>
    start(pdfPath: string): Promise<string>
    retry(id: string): Promise<void>
    cancel(id: string): Promise<void>
    onEvent(listener: (event: ConvertEvent) => void): () => void
  }
  translate: {
    load(id: string, file: string): Promise<PairState>
    start(id: string, file: string, indices?: number[]): Promise<void>
    cancel(id: string, file: string): Promise<void>
    saveRow(id: string, file: string, index: number, text: string): Promise<void>
    onEvent(listener: (event: TranslateEvent) => void): () => void
  }
  pathForFile(file: File): string
}
