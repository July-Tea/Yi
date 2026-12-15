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
import type { ModelConf } from './llm'

const log = logger('settings')

/** Settings 字段 ↔ .env 变量名 */
const KEYS: Record<keyof Settings, string> = {
  datalabKey: 'DATALAB_API_KEY',
  pipelineId: 'DATALAB_PIPELINE_ID',
  baseUrl: 'LLM_BASE_URL',
  model: 'LLM_MODEL',
  apiKey: 'LLM_API_KEY',
  chunkParagraphs: 'LLM_CHUNK_PARAGRAPHS',
  targetLanguage: 'TARGET_LANGUAGE',
  libraryDir: 'LIBRARY_DIR',
  supervisorBaseUrl: 'SUPERVISOR_BASE_URL',
  supervisorModel: 'SUPERVISOR_MODEL',
  supervisorKey: 'SUPERVISOR_API_KEY',
  visionReview: 'VISION_REVIEW',
  autoFile: 'AUTO_FILE',
  autoTranslate: 'AUTO_TRANSLATE',
  concurrency: 'CONVERT_CONCURRENCY'
}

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
  baseUrl: 'https://api.deepseek.com/v1',
  model: '',
  apiKey: '',
  chunkParagraphs: 10,
  targetLanguage: '简体中文',
  libraryDir: join(app.getPath('documents'), 'Yi 文档库'),
  supervisorBaseUrl: '',
  supervisorModel: '',
  supervisorKey: '',
  visionReview: true,
  autoFile: true,
  autoTranslate: false,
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
    if (field === 'chunkParagraphs') out.chunkParagraphs = Math.max(1, parseInt(value, 10) || 10)
    else if (field === 'concurrency') out.concurrency = clampConcurrency(parseInt(value, 10))
    else if (field === 'visionReview' || field === 'autoTranslate' || field === 'autoFile') out[field] = truthy(value)
    else (out[field] as string) = value
  }
  registerSecrets(out.apiKey, out.datalabKey, out.supervisorKey)
  return out
}

const quote = (v: string | number) => '"' + String(v).replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n') + '"'

/** 应用内「设置」保存：写入用户目录的 .env。 */
export async function setSettings(value: Settings): Promise<Settings> {
  const next: Settings = { ...defaults(), ...value, chunkParagraphs: Math.max(1, Math.floor(value.chunkParagraphs) || 10), concurrency: clampConcurrency(value.concurrency) }
  registerSecrets(next.apiKey, next.datalabKey, next.supervisorKey)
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

/** 主管模型配置：接口地址、密钥留空时沿用主模型；没填模型名则视为未配置。 */
export function supervisorOf(s: Settings): ModelConf | undefined {
  if (!s.supervisorModel.trim()) return undefined
  return { model: s.supervisorModel.trim(), baseUrl: s.supervisorBaseUrl.trim() || s.baseUrl, apiKey: s.supervisorKey.trim() || s.apiKey }
}
