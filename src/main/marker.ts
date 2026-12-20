/**
 * 本地提取引擎 Marker（datalab-to/marker）：把 PDF 转成 Markdown 与图片，与云端 Datalab 二选一。
 *
 * 按需启用，不常驻后台：每转一篇就启动一次 marker_single，转完进程即退出（含它拉起的推理服务）。
 * 安装在 Yi 自己的用户目录里（独立虚拟环境），不碰系统 Python；也可指向用户自己装好的 marker_single。
 *
 * 本模块不依赖 Electron，路径由调用方传入，便于单独测试。
 */
import { spawn, type ChildProcess } from 'node:child_process'
import { access, constants, mkdir, mkdtemp, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { delimiter, extname, join } from 'node:path'
import type { ExtractEngine, MarkerMode, MarkerStatus } from '@shared/types'
import { logger } from './log'

const log = logger('marker')

export const MARKER_MODES: readonly MarkerMode[] = ['auto', 'fast', 'balanced', 'vllm', 'no_ocr']

/** 设置里读到的值不合法时的兜底：引擎回到 Datalab，模式回到自动。 */
export const parseEngine = (v: unknown): ExtractEngine => (v === 'marker' ? 'marker' : 'datalab')
/** 默认「均衡」：与 Datalab Pipeline 的 Balanced 对应。 */
export const DEFAULT_MODE: MarkerMode = 'balanced'
export const parseMode = (v: unknown): MarkerMode => ((MARKER_MODES as readonly unknown[]).includes(v) ? (v as MarkerMode) : DEFAULT_MODE)

const IMAGE_EXT = new Set(['.jpg', '.jpeg', '.png', '.webp', '.gif'])
const TIMEOUT_MS = 30 * 60 * 1000
const KILL_GRACE_MS = 5000

/** 图形界面启动的应用拿不到登录 shell 的 PATH，补上常见位置（uv、llama-server 都装在这些地方）。 */
export function searchPath(extra = process.env.PATH ?? ''): string {
  const dirs = ['/opt/homebrew/bin', '/usr/local/bin', join(homedir(), '.local/bin'), join(homedir(), '.cargo/bin')]
  return [...new Set([...extra.split(delimiter).filter(Boolean), ...dirs])].join(delimiter)
}

const isExecutable = (p: string) => access(p, constants.X_OK).then(() => true, () => false)

export const managedBinary = (home: string) => join(home, 'venv', 'bin', 'marker_single')

/** 要用的 marker_single：用户指定的路径优先，否则用 Yi 自己装的那份。 */
export const resolveBinary = (home: string, custom?: string) => custom?.trim() || managedBinary(home)

async function which(name: string): Promise<string | null> {
  for (const dir of searchPath().split(delimiter)) {
    const p = join(dir, name)
    if (await isExecutable(p)) return p
  }
  return null
}

/** 本机有没有 llama-server（均衡、高精度模式靠它跑视觉模型）。也认 Marker 的 LLAMA_CPP_BINARY 环境变量。 */
export async function hasLlama(): Promise<boolean> {
  const custom = process.env.LLAMA_CPP_BINARY?.trim()
  if (custom && (await isExecutable(custom))) return true
  return !!(await which('llama-server'))
}

/** 这个模式是否要靠 llama.cpp 才能发挥作用。 */
export const needsLlama = (mode: MarkerMode) => mode === 'balanced' || mode === 'vllm'

/** 取出进程输出里最后一行有内容的文字（进度条用 \r 刷新同一行）。 */
export function lastLine(text: string): string {
  return (
    text
      .split(/[\r\n]+/)
      .map((l) => l.trim())
      .filter(Boolean)
      .at(-1) ?? ''
  )
}

interface RunOptions {
  cwd?: string
  env?: NodeJS.ProcessEnv
  signal?: AbortSignal
  timeoutMs?: number
  /** 每有新输出就回调最近一行 */
  onLine?(line: string): void
}

interface RunResult {
  code: number | null
  /** 输出末尾（供报错用） */
  tail: string
}

/** 给整个进程组发信号；组已经空了会报错，忽略即可。 */
function signalGroup(child: ChildProcess, sig: NodeJS.Signals): boolean {
  if (!child.pid) return false
  try {
    process.kill(-child.pid, sig)
    return true
  } catch {
    return false
  }
}

/**
 * 终止整个进程组：marker 会拉起推理服务等子进程，只杀父进程会留下孤儿。
 * 先礼后兵（SIGTERM），宽限期后一定补一轮 SIGKILL——即使父进程已经退出，也要扫一遍它的子孙。
 */
function terminate(child: ChildProcess) {
  if (!signalGroup(child, 'SIGTERM')) {
    try {
      child.kill('SIGTERM')
    } catch {
      /* 已经退出 */
    }
  }
  setTimeout(() => signalGroup(child, 'SIGKILL'), KILL_GRACE_MS).unref()
}

/** 正在运行的子进程：应用退出时要一并结束，不能留孤儿。 */
const live = new Set<ChildProcess>()
export function killAll() {
  for (const child of live) {
    signalGroup(child, 'SIGKILL')
    // 进程恰好在这一刻拉起子进程时，新子进程会漏过第一轮信号（仍在同一个进程组里）：再扫两轮
    setTimeout(() => signalGroup(child, 'SIGKILL'), 50).unref()
    setTimeout(() => signalGroup(child, 'SIGKILL'), 250).unref()
  }
  live.clear()
}

/** 运行一个命令，等它结束。signal 中止或超时都会杀掉整个进程组。 */
export function run(command: string, args: string[], opts: RunOptions = {}): Promise<RunResult> {
  return new Promise((resolve, reject) => {
    if (opts.signal?.aborted) return reject(opts.signal.reason ?? new Error('已取消'))
    let child: ChildProcess
    try {
      child = spawn(command, args, {
        cwd: opts.cwd,
        env: { ...process.env, PATH: searchPath(), PYTHONUNBUFFERED: '1', HF_HUB_DISABLE_TELEMETRY: '1', TOKENIZERS_PARALLELISM: 'false', ...opts.env },
        stdio: ['ignore', 'pipe', 'pipe'],
        detached: true
      })
    } catch (e) {
      return reject(e)
    }
    live.add(child)
    let tail = ''
    let aborted = false
    let timedOut = false
    const onData = (chunk: Buffer) => {
      tail = (tail + chunk.toString('utf8')).slice(-4000)
      const line = lastLine(tail)
      if (line) opts.onLine?.(line)
    }
    child.stdout?.on('data', onData)
    child.stderr?.on('data', onData)
    const onAbort = () => {
      aborted = true
      terminate(child)
    }
    opts.signal?.addEventListener('abort', onAbort, { once: true })
    const timer = setTimeout(() => {
      timedOut = true
      terminate(child)
    }, opts.timeoutMs ?? TIMEOUT_MS)
    const done = () => {
      live.delete(child)
      clearTimeout(timer)
      opts.signal?.removeEventListener('abort', onAbort)
    }
    child.once('error', (e) => {
      done()
      reject(e)
    })
    child.once('close', (code) => {
      // 正常结束也扫一遍：它拉起的推理服务等子进程若还留在这个进程组里，一并结束，不让它们常驻后台
      signalGroup(child, 'SIGKILL')
      done()
      if (aborted) return reject(opts.signal?.reason ?? new Error('已取消'))
      if (timedOut) return reject(new Error(`运行超过 ${Math.round((opts.timeoutMs ?? TIMEOUT_MS) / 60000)} 分钟，已终止`))
      resolve({ code, tail })
    })
  })
}

/** 在输出目录里找转换结果：<dir>/<名字>/<名字>.md，以及同目录下的图片。 */
async function collect(outDir: string): Promise<{ markdown: string; images: Record<string, Buffer> }> {
  const walk = async (dir: string): Promise<string | null> => {
    const entries = await readdir(dir, { withFileTypes: true })
    const md = entries.find((e) => e.isFile() && e.name.toLowerCase().endsWith('.md'))
    if (md) return dir
    for (const e of entries) if (e.isDirectory()) {
      const found = await walk(join(dir, e.name))
      if (found) return found
    }
    return null
  }
  const dir = await walk(outDir)
  if (!dir) throw new Error('Marker 没有生成 Markdown')
  const names = await readdir(dir)
  const mdName = names.find((n) => n.toLowerCase().endsWith('.md'))!
  const markdown = await readFile(join(dir, mdName), 'utf8')
  if (!markdown.trim()) throw new Error('Marker 生成的 Markdown 为空')
  const images: Record<string, Buffer> = {}
  for (const n of names) if (IMAGE_EXT.has(extname(n).toLowerCase())) images[n] = await readFile(join(dir, n))
  return { markdown, images }
}

/* ── 分段提取：长文档按页分段，每段单独落盘，中断后接着做；同时给出真实进度 ── */

/** 超过这个页数才分段；更短的文档一次做完（启动一次 Marker 的开销比分段省下的更大）。 */
export const SPLIT_ABOVE_PAGES = 40
export const CHUNK_PAGES = 25

export interface Chunk {
  /** 传给 --page_range 的值，页码从 0 开始，闭区间 */
  range: string
  from: number
  to: number
}

/** 把页数均分成每段不超过 size 页的若干段（不留零碎的尾巴）；页数未知或不长就只有一段（range 为空串，表示整本）。 */
export function planChunks(pageCount: number | undefined, size = CHUNK_PAGES, splitAbove = SPLIT_ABOVE_PAGES): Chunk[] {
  if (!pageCount || pageCount <= splitAbove) return [{ range: '', from: 0, to: Math.max(0, (pageCount ?? 1) - 1) }]
  const n = Math.ceil(pageCount / size)
  const per = Math.ceil(pageCount / n)
  const out: Chunk[] = []
  for (let from = 0; from < pageCount; from += per) {
    const to = Math.min(pageCount - 1, from + per - 1)
    out.push({ range: `${from}-${to}`, from, to })
  }
  return out
}

/** 一段结尾没收住、下一段开头又是小写接着写的，说明一句话被分页切开了：用空格接上，不要硬断成两段。 */
export function joinChunks(parts: string[]): string {
  let out = ''
  for (const raw of parts) {
    const part = raw.replace(/^\s+/, '')
    if (!out) {
      out = raw.trimEnd()
      continue
    }
    const last = out.split('\n').at(-1) ?? ''
    const plain = (line: string) => line.length > 0 && !/^(\s{0,3}(#|>|[-*+]\s|\d+[.)]\s|```|\||!\[|\$\$))/.test(line)
    const cut = plain(last) && !/[.!?:;。！？：；)\]"”’}$]\s*$/.test(last) && /^[a-z]/.test(part)
    out = cut ? out.trimEnd() + ' ' + part.trimEnd() : out.trimEnd() + '\n\n' + part.trimEnd()
  }
  return out + '\n'
}

export interface ExtractProgress {
  /** 已完成的页数 */
  pages: number
  total: number
  chunk: number
  chunks: number
}

export interface ExtractOptions {
  binary: string
  mode: MarkerMode
  signal?: AbortSignal
  timeoutMs?: number
  /** 子进程最近一行输出（仅用于状态提示，不落盘） */
  onLine?(line: string): void
  /** PDF 总页数（用来决定要不要分段）；不知道就整本一次做完 */
  pageCount?: number
  /** 分段结果的存放目录；分段时必须给，中断后下次接着做 */
  cacheDir?: string
  /** 每完成一段回报一次，用于进度条 */
  onProgress?(p: ExtractProgress): void
  /** 测试用：覆盖每段页数与分段门槛 */
  chunkPages?: number
  splitAbove?: number
}

type Extracted = { markdown: string; images: Record<string, Buffer> }

/** 跑一次 marker_single，把结果留在 outDir 里。 */
async function runMarker(pdfPath: string, outDir: string, range: string, opts: ExtractOptions) {
  const args = [pdfPath, '--output_dir', outDir, '--output_format', 'markdown']
  if (opts.mode !== 'auto') args.push('--mode', opts.mode)
  if (range) args.push('--page_range', range)
  const { code, tail } = await run(opts.binary, args, { signal: opts.signal, timeoutMs: opts.timeoutMs, onLine: opts.onLine })
  if (code !== 0) {
    log.error(`Marker 退出码 ${code}，末尾输出：${tail.slice(-600)}`)
    throw new Error(`Marker 转换失败（退出码 ${code}）：${lastLine(tail).slice(0, 200)}`)
  }
}

/** 分段缓存：计划（模式、页数、各段范围）变了就作废，免得把不同设置的结果拼在一起。 */
async function openCache(cacheDir: string, plan: unknown) {
  const file = join(cacheDir, 'plan.json')
  const want = JSON.stringify(plan)
  const have = await readFile(file, 'utf8').catch(() => '')
  if (have !== want) {
    await rm(cacheDir, { recursive: true, force: true })
    await mkdir(cacheDir, { recursive: true })
    await writeFile(file, want, 'utf8')
  }
}

const exists = (p: string) => access(p).then(() => true, () => false)

/** 清掉分段缓存（整份提取结果已经落盘之后调用）。 */
export const clearChunkCache = (cacheDir: string) => rm(cacheDir, { recursive: true, force: true })

/**
 * 用本地 Marker 把 PDF 转成 Markdown 与图片，接口与 Datalab 的 extractPdf 返回值一致。
 * 长文档（页数已知且超过门槛）分段做：每段做完立刻落盘，中途取消或失败后重试只做剩下的；每段完成时回报进度。
 */
export async function extractWithMarker(pdfPath: string, opts: ExtractOptions): Promise<Extracted> {
  if (!(await isExecutable(opts.binary))) throw new Error('找不到 Marker。请在「设置 → 服务」里安装，或指定 marker_single 的路径。')
  const chunks = planChunks(opts.pageCount, opts.chunkPages, opts.splitAbove)
  const t = performance.now()

  if (chunks.length === 1 || !opts.cacheDir) {
    const out = await mkdtemp(join(tmpdir(), 'yi-marker-'))
    try {
      log.info(`启动 Marker：模式=${opts.mode}，整本一次处理`)
      await runMarker(pdfPath, out, '', opts)
      const result = await collect(out)
      log.info(`Marker 完成 ${Math.round(performance.now() - t)}ms：markdown ${result.markdown.length} 字符，图片 ${Object.keys(result.images).length} 张`)
      return result
    } finally {
      await rm(out, { recursive: true, force: true }).catch(() => {})
    }
  }

  const total = opts.pageCount!
  await openCache(opts.cacheDir, { mode: opts.mode, pages: total, chunks: chunks.map((c) => c.range) })
  const parts: Extracted[] = []
  let pages = 0
  let reused = 0
  for (const [i, chunk] of chunks.entries()) {
    opts.signal?.throwIfAborted()
    const dir = join(opts.cacheDir, `chunk-${String(i).padStart(3, '0')}`)
    if (await exists(join(dir, '.done'))) {
      reused++
    } else {
      const partial = dir + '.partial'
      await rm(partial, { recursive: true, force: true })
      await rm(dir, { recursive: true, force: true })
      try {
        log.info(`启动 Marker：模式=${opts.mode}，第 ${i + 1}/${chunks.length} 段（第 ${chunk.from + 1}–${chunk.to + 1} 页）`)
        await runMarker(pdfPath, partial, chunk.range, opts)
        await collect(partial) // 先确认产出有效，再标记完成
        await rename(partial, dir)
        await writeFile(join(dir, '.done'), '', 'utf8')
      } catch (e) {
        await rm(partial, { recursive: true, force: true }).catch(() => {})
        throw e
      }
    }
    parts.push(await collect(dir))
    pages += chunk.to - chunk.from + 1
    opts.onProgress?.({ pages, total, chunk: i + 1, chunks: chunks.length })
  }
  const images: Record<string, Buffer> = {}
  for (const p of parts) Object.assign(images, p.images)
  const result = { markdown: joinChunks(parts.map((p) => p.markdown)), images }
  log.info(`Marker 完成 ${Math.round(performance.now() - t)}ms：共 ${chunks.length} 段（沿用上次 ${reused} 段），markdown ${result.markdown.length} 字符，图片 ${Object.keys(images).length} 张`)
  return result
}

/* ── 安装与状态 ── */

let installing: AbortController | null = null
let installLine = ''

export const isInstalling = () => !!installing

export async function markerStatus(home: string, custom?: string, withVersion = true): Promise<MarkerStatus> {
  const binary = resolveBinary(home, custom)
  const installed = await isExecutable(binary)
  let version: string | undefined
  if (installed && withVersion) {
    try {
      const r = await run(binary, ['--version'], { timeoutMs: 30_000 })
      if (r.code === 0) version = /(\d+\.\d+[\w.]*)\s*$/.exec(lastLine(r.tail))?.[1]
    } catch {
      /* 取不到版本不影响使用 */
    }
  }
  return { installed, binary, managed: !custom?.trim(), version, uv: !!(await which('uv')), llama: await hasLlama(), installing: !!installing, line: installing ? installLine : undefined }
}

/** 一键安装到 Yi 的用户目录：独立虚拟环境，需要 uv（它会自己准备合适的 Python）。 */
/** opts.uv：指定 uv 的路径；null 表示没有；缺省则自动查找。 */
export async function installMarker(home: string, onLine: (line: string) => void, opts: { uv?: string | null } = {}): Promise<void> {
  if (installing) throw new Error('正在安装中')
  const uv = opts.uv === undefined ? await which('uv') : opts.uv
  if (!uv) throw new Error('需要先安装 uv（macOS：brew install uv），再回来一键安装。')
  const controller = (installing = new AbortController())
  installLine = ''
  const venv = join(home, 'venv')
  const say = (line: string) => {
    installLine = line
    onLine(line)
  }
  const t = performance.now()
  try {
    log.info('开始安装 Marker')
    await rm(venv, { recursive: true, force: true })
    say('创建运行环境…')
    const a = await run(uv, ['venv', '--python', '3.12', venv], { signal: controller.signal, timeoutMs: 10 * 60_000, onLine: say })
    if (a.code !== 0) throw new Error('创建运行环境失败：' + lastLine(a.tail))
    say('下载并安装 Marker…')
    const b = await run(uv, ['pip', 'install', '--python', join(venv, 'bin', 'python'), 'marker-pdf'], { signal: controller.signal, timeoutMs: 30 * 60_000, onLine: say })
    if (b.code !== 0) throw new Error('安装失败：' + lastLine(b.tail))
    if (!(await isExecutable(managedBinary(home)))) throw new Error('安装完成，但没有找到 marker_single')
    log.info(`Marker 安装完成 ${Math.round(performance.now() - t)}ms`)
  } catch (e) {
    await rm(venv, { recursive: true, force: true }).catch(() => {}) // 不留半截环境
    log.warn(`Marker 安装未完成：${e instanceof Error ? e.message : e}`)
    throw controller.signal.aborted ? new Error('已取消安装') : e
  } finally {
    installing = null
    installLine = ''
  }
}

export function cancelInstall() {
  installing?.abort()
}

/** 卸载 Yi 装的那份（不动用户自己指定的）。 */
export async function uninstallMarker(home: string) {
  if (installing) throw new Error('正在安装中，请先取消')
  await rm(join(home, 'venv'), { recursive: true, force: true })
  log.info('已卸载 Marker')
}
