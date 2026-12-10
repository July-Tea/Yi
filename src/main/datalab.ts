/** Datalab Pipeline 提取（REST，等价于原 Python SDK 的 run_pipeline / get_pipeline_execution / get_step_result）。 */
import { readFile } from 'node:fs/promises'
import { basename } from 'node:path'
import { logger, ms } from './log'

const log = logger('datalab')

const HOST = process.env.DATALAB_HOST ?? 'https://www.datalab.to'
const sleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason)
    const t = setTimeout(resolve, ms)
    signal?.addEventListener('abort', () => (clearTimeout(t), reject(signal.reason)), { once: true })
  })

class ApiError extends Error {
  constructor(message: string, readonly status?: number) {
    super(message)
  }
}

async function request(key: string, method: string, path: string, signal?: AbortSignal, body?: FormData) {
  let response: Response
  const t = performance.now()
  try {
    response = await fetch(HOST + path, { method, body, signal, headers: { 'X-Api-Key': key } })
  } catch (e) {
    if (signal?.aborted) {
      log.info(`${method} ${path} 已取消 ${ms(t)}ms`)
      throw e
    }
    log.error(`${method} ${path} 网络错误 ${ms(t)}ms: ${(e as Error).message}${(e as { cause?: unknown }).cause ? ' cause=' + String((e as { cause?: unknown }).cause) : ''}`)
    throw new ApiError('Request failed: ' + (e as Error).message)
  }
  log.debug(`${method} ${path} → ${response.status} ${ms(t)}ms`)
  if (!response.ok) {
    let message = `${response.status} ${response.statusText}`
    try {
      const data = await response.json()
      message = data.detail || data.error || message
    } catch {
      /* 保留状态行 */
    }
    log.error(`${method} ${path} 失败 ${response.status}: ${typeof message === 'string' ? message : JSON.stringify(message)}`)
    throw new ApiError(typeof message === 'string' ? message : JSON.stringify(message), response.status)
  }
  return response.json()
}

/** 429 限流时指数退避重试（最多 10 次），与原 SDK 一致。 */
async function withRetry<T>(fn: () => Promise<T>, retryOn: (e: ApiError) => boolean, signal?: AbortSignal): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await fn()
    } catch (e) {
      if (!(e instanceof ApiError) || !retryOn(e) || attempt >= 10) throw e
      log.warn(`第 ${attempt} 次失败（${e.status ?? '网络'}），准备重试: ${e.message}`)
      await sleep(Math.min(120, 5 * 2 ** (attempt - 1)) * 1000 * (0.5 + Math.random() / 2), signal)
    }
  }
}

export async function extractPdf(
  pdfPath: string,
  pipelineId: string,
  apiKey: string,
  signal?: AbortSignal
): Promise<{ markdown: string; images: Record<string, Buffer> }> {
  if (!apiKey) throw new Error('Datalab API key 未配置')
  if (!pipelineId) throw new Error('Datalab Pipeline ID 未配置')
  const bytes = await readFile(pdfPath)
  log.info(`提交 PDF ${basename(pdfPath)} ${bytes.length} 字节，pipeline=${pipelineId}`)
  const form = () => {
    const f = new FormData()
    f.append('file', new Blob([new Uint8Array(bytes)], { type: 'application/pdf' }), basename(pdfPath))
    return f
  }
  const started = await withRetry(
    () => request(apiKey, 'POST', `/api/v1/pipelines/${pipelineId}/run`, signal, form()),
    (e) => e.status === 429,
    signal
  )
  const executionId: string | undefined = started?.execution_id
  log.info(`已创建执行 ${executionId}`)
  if (!executionId) throw new Error('Pipeline 启动失败，未返回 execution_id: ' + JSON.stringify(started))

  let status = ''
  let completed: unknown
  for (let i = 0; i < 300; i++) {
    completed = await withRetry(
      () => request(apiKey, 'GET', `/api/v1/pipelines/executions/${executionId}`, signal),
      (e) => e.status === undefined || [408, 429].includes(e.status) || e.status >= 500,
      signal
    )
    const next = String((completed as { status?: string }).status ?? '').toLowerCase()
    if (next !== status) log.info(`执行状态：${status || '(初始)'} → ${next}（第 ${i + 1} 次轮询）`)
    status = next
    if (['completed', 'completed_with_errors', 'failed'].includes(status)) break
    await sleep(1000, signal)
  }
  if (['failed', 'error', 'cancelled', 'canceled'].includes(status))
    throw new Error('Pipeline 执行失败: ' + JSON.stringify(completed))
  if (!['completed', 'completed_with_errors'].includes(status)) throw new Error('Pipeline 执行超时（300 秒）')

  const result = await request(apiKey, 'GET', `/api/v1/pipelines/executions/${executionId}/steps/0/result`, signal)
  if (!result?.markdown) throw new Error('Pipeline 未返回 Markdown: ' + JSON.stringify(result).slice(0, 500))
  const images: Record<string, Buffer> = {}
  log.info(`取回结果：markdown ${result.markdown.length} 字符，图片 ${Object.keys(result.images ?? {}).length} 张`)
  for (const [name, data] of Object.entries<unknown>(result.images ?? {}))
    images[name] = typeof data === 'string' ? Buffer.from(data, 'base64') : Buffer.from(data as Uint8Array)
  return { markdown: result.markdown, images }
}
