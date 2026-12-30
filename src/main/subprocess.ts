/** 跑本机命令（本地 OCR 用）：整组结束，退出时不留孤儿。 */
import { spawn, type ChildProcess } from 'node:child_process'
import { homedir } from 'node:os'
import { delimiter, join } from 'node:path'

const TIMEOUT_MS = 30 * 60 * 1000
const KILL_GRACE_MS = 5000

/** 图形界面启动的应用拿不到登录 shell 的 PATH，补上常见位置（Homebrew 装的 ocrmypdf 等在这些地方）。 */
export function searchPath(extra = process.env.PATH ?? ''): string {
  const dirs = ['/opt/homebrew/bin', '/usr/local/bin', join(homedir(), '.local/bin'), join(homedir(), '.cargo/bin')]
  return [...new Set([...extra.split(delimiter).filter(Boolean), ...dirs])].join(delimiter)
}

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
 * 终止整个进程组：命令可能拉起子进程，只杀父进程会留下孤儿。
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
        env: { ...process.env, PATH: searchPath(), PYTHONUNBUFFERED: '1', ...opts.env },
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
      // 正常结束也扫一遍：它拉起的子进程若还留在这个进程组里，一并结束，不让它们常驻后台
      signalGroup(child, 'SIGKILL')
      done()
      if (aborted) return reject(opts.signal?.reason ?? new Error('已取消'))
      if (timedOut) return reject(new Error(`运行超过 ${Math.round((opts.timeoutMs ?? TIMEOUT_MS) / 60000)} 分钟，已终止`))
      resolve({ code, tail })
    })
  })
}
