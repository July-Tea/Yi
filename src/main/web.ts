/**
 * 上网查：搜索、换备用、读网页和 PDF、挡住内网地址都由开源的 pi-web-access 做，这里只管开关它的进程。
 * 单独一个进程，Yi 的环境变量、用户在 Pi 里的配置和密钥都不带进去。查的词、网址和内容不进日志。
 */
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { app } from 'electron'
import { mkdir, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { logger } from './log'

const log = logger('web')
/** 闲这么久就关。搜到的全文存在它那里，关早了接着翻页就找不到了 */
const IDLE = 10 * 60_000
/** 三个都不用密钥，前一个太忙就换下一个；要登录、要另一个模型、会碰本机东西的全关 */
const CONFIG = {
  retrievalOnly: true, allowBrowserCookies: false,
  searchRouting: { providers: ['exa', 'parallel-mcp', 'duckduckgo'], fallbackOn: ['transient', 'quota', 'network', 'invalid-response', 'empty'] },
  webSearch: { allowedProviders: ['exa', 'parallel-mcp', 'duckduckgo'] },
  tools: { sourceCheck: { enabled: false } }, fetch: { allowedModes: ['readable'] }, pdf: { provider: 'unpdf' },
  // 它默认自称 OpenAI File Downloader，有的网站（data.nber.org）见了就 403；如实说自己是谁
  fetchContent: { userAgent: 'Yi/1.0' },
  githubClone: { enabled: false }, youtube: { enabled: false }, video: { enabled: false }, image: { enabled: false },
  maxInlineContentChars: 16_000
}

let live: Promise<Client> | undefined
let timer: NodeJS.Timeout | undefined
let busy = 0

async function open(): Promise<Client> {
  const t = Date.now()
  const dir = join(app.getPath('userData'), 'web')
  const tmp = join(tmpdir(), 'yi-web') // 读过的 PDF 它会存一份文字在这里
  await Promise.all([mkdir(dir, { recursive: true }), mkdir(tmp, { recursive: true })])
  await writeFile(join(dir, 'web-search.json'), JSON.stringify(CONFIG))
  const cli = process.env.YI_WEB_CLI || join(__dirname, 'web-process.mjs')
  const client = new Client({ name: 'yi', version: app.getVersion() })
  client.onclose = () => { live = undefined }
  await client.connect(new StdioClientTransport({
    command: process.execPath, args: [cli], stderr: 'ignore', cwd: dir,
    env: { ELECTRON_RUN_AS_NODE: '1', PATH: '/usr/bin:/bin', HOME: dir, TMPDIR: tmp, PI_CODING_AGENT_DIR: dir }
  }))
  log.info(`搜索进程已启动，${Date.now() - t}ms`)
  return client
}

export async function callWeb(name: 'web_search' | 'fetch_content' | 'get_search_content', args: Record<string, unknown>, signal?: AbortSignal): Promise<string> {
  clearTimeout(timer)
  busy++
  const t = Date.now()
  let how = '出错'
  try {
    live ??= open().catch((e) => { live = undefined; log.warn(`搜索进程没能启动：${(e as Error).name}`); throw new Error('上网查的工具没能启动，再试一次') })
    const r = await (await live).callTool({ name, arguments: args }, undefined, { signal, timeout: 90_000 })
    const text = (r.content as { type: string; text?: string }[]).map((c) => c.text ?? '').join('\n').replace(/^PDF extracted and saved to: .*\n+/gm, '').trim()
    if (r.isError) throw new Error(text.slice(0, 500) || '没查成')
    how = `${text.length} 字`
    return text
  } finally {
    log.debug(`${name} ${signal?.aborted ? '已停止' : how}，${Date.now() - t}ms`)
    if (!--busy) { timer = setTimeout(closeWeb, IDLE); timer.unref() }
  }
}
export function closeWeb() {
  clearTimeout(timer)
  void live?.then((c) => c.close()).catch(() => {})
  live = undefined
}
