/**
 * 配置全部来自 .env（dotenv 格式）。加载顺序，后者覆盖前者：
 *   1. 项目根目录的 .env（仅开发时；打包后的应用不附带任何配置）
 *   2. 用户目录 ~/Library/Application Support/Yi/.env（应用内「设置」保存到这里）
 *   3. 进程环境变量
 */
import { app } from 'electron'
import { parse } from 'dotenv'
import { chmod, mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { Settings } from '@shared/types'
import { logger, registerSecrets } from './log'
import { parseEngine, parseMode } from './marker'
import { DEFAULT_BASE_URL, normalizeModels } from './models'

const log = logger('settings')

/** Settings 字段 ↔ .env 变量名 */
const KEYS: Record<keyof Settings, string> = {
  datalabKey: 'DATALAB_API_KEY',
  pipelineId: 'DATALAB_PIPELINE_ID',
  baseUrl: 'LLM_BASE_URL',
  model: 'LLM_MODEL',
  apiKey: 'LLM_API_KEY',
  targetLanguage: 'TARGET_LANGUAGE',
  libraryDir: 'LIBRARY_DIR',
  agentBaseUrl: 'AGENT_BASE_URL',
  agentModel: 'AGENT_MODEL',
  agentKey: 'AGENT_API_KEY',
  agentClaude: 'AGENT_CLAUDE_CODE',
  agentCodex: 'AGENT_CODEX',
  workerClaude: 'LLM_CLAUDE_CODE',
  workerCodex: 'LLM_CODEX',
  agentReview: 'AGENT_REVIEW',
  autoFile: 'AUTO_FILE',
  autoTranslate: 'AUTO_TRANSLATE',
  syncMarks: 'SYNC_MARKS',
  extractConcurrency: 'EXTRACT_CONCURRENCY',
  extractEngine: 'EXTRACT_ENGINE',
  markerMode: 'MARKER_MODE',
  markerPath: 'MARKER_PATH',
  concurrency: 'CONVERT_CONCURRENCY'
}

/** Yi 安装的 Marker 放在这里（独立虚拟环境）。 */
export const markerHome = () => join(app.getPath('userData'), 'marker')

const userEnv = () => join(app.getPath('userData'), '.env')

async function readEnv(path: string): Promise<Record<string, string>> {
  try {
    return parse(await readFile(path, 'utf8'))
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT') log.error(`读取 ${path} 失败: ${e}`)
    return {}
  }
}

const defaults = (): Settings => ({
  datalabKey: '',
  pipelineId: '',
  baseUrl: '',
  model: '',
  apiKey: '',
  targetLanguage: '简体中文',
  libraryDir: join(app.getPath('documents'), 'Yi 文档库'),
  agentBaseUrl: '',
  agentModel: '',
  agentKey: '',
  agentClaude: '',
  agentCodex: '',
  workerClaude: '',
  workerCodex: '',
  agentReview: true,
  autoFile: true,
  autoTranslate: false,
  syncMarks: true,
  extractEngine: 'datalab',
  markerMode: 'balanced',
  markerPath: '',
  extractConcurrency: 2,
  concurrency: 2
})

const truthy = (v: string) => /^(1|true|yes|on)$/i.test(v)
const clampConcurrency = (n: number) => Math.min(6, Math.max(1, Math.floor(n) || 2))

// 文件内容只读一次（解析文档路径时会频繁取设置），保存设置后失效
let fileEnv: Promise<Record<string, string>> | null = null
const readFiles = async () => ({
  ...(app.isPackaged ? {} : await readEnv(join(app.getAppPath(), '.env'))),
  ...(await readEnv(userEnv()))
})
const loadEnv = async () => ({ ...(await (fileEnv ??= readFiles())), ...process.env })

/** 版本号以 .env 的 APP_VERSION 为准（deploy 时同步到 package.json），缺省回落到应用自带版本。 */
export async function appVersion(): Promise<string> {
  return ((await loadEnv()).APP_VERSION ?? '').trim() || app.getVersion()
}

export async function getSettings(): Promise<Settings> {
  const env = await loadEnv()
  const out = defaults()
  const pick = (name: string) => (env[name] ?? '').trim()
  for (const field of Object.keys(KEYS) as (keyof Settings)[]) {
    const value = pick(KEYS[field])
    if (!value) continue
    if (field === 'extractEngine') out.extractEngine = parseEngine(value)
    else if (field === 'markerMode') out.markerMode = parseMode(value)
    else if (field === 'concurrency' || field === 'extractConcurrency') out[field] = clampConcurrency(parseInt(value, 10))
    else if (field === 'agentReview' || field === 'autoTranslate' || field === 'autoFile' || field === 'syncMarks') out[field] = truthy(value)
    else (out[field] as string) = value
  }
  // 旧的 .env 可能只写了 LLM 的密钥、没写地址，那时默认是 DeepSeek
  if (env[KEYS.baseUrl] === undefined && out.apiKey) out.baseUrl = DEFAULT_BASE_URL
  registerSecrets(out.apiKey, out.datalabKey, out.agentKey)
  return normalizeModels(out)
}

const quote = (v: string | number) => '"' + String(v).replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n') + '"'

/** 应用内「设置」保存：写入用户目录的 .env。 */
export async function setSettings(value: Settings): Promise<Settings> {
  const next: Settings = { ...defaults(), ...value, agentBaseUrl: value.agentBaseUrl.trim() || DEFAULT_BASE_URL, extractEngine: parseEngine(value.extractEngine), markerMode: parseMode(value.markerMode), markerPath: (value.markerPath ?? '').trim(), concurrency: clampConcurrency(value.concurrency), extractConcurrency: clampConcurrency(value.extractConcurrency) }
  registerSecrets(next.apiKey, next.datalabKey, next.agentKey)
  const before = await getSettings()
  const changed = (Object.keys(next) as (keyof Settings)[]).filter((k) => next[k] !== before[k])
  log.info(`保存设置，变更项：${changed.join(', ') || '无'}`) // 只记键名，不记值
  const body =
    '# 由 Yi 的「设置」生成\n' +
    (Object.keys(KEYS) as (keyof Settings)[]).map((f) => `${KEYS[f]}=${quote(typeof next[f] === 'boolean' ? (next[f] ? '1' : '0') : (next[f] as string | number))}`).join('\n') +
    '\n'
  await mkdir(app.getPath('userData'), { recursive: true })
  await writeFile(userEnv(), body, 'utf8')
  await chmod(userEnv(), 0o600)
  fileEnv = null
  return next
}
