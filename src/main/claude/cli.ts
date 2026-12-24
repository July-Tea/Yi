/**
 * 用户自己装好、自己登录的 Claude Code。Yi 只启动它，不读、不存登录凭证，也不提供登录：没登录就请用户去终端登录。
 */
import { execFile } from 'node:child_process'
import { access, constants } from 'node:fs/promises'
import { homedir, tmpdir, userInfo } from 'node:os'
import { delimiter, dirname, join } from 'node:path'
import { promisify } from 'node:util'
import type { ClaudeLimit, ClaudeStatus, ClaudeUsage } from '@shared/types'
import { logger } from '../log'

const log = logger('claude')
const run = promisify(execFile)

/** 从访达打开的应用拿不到终端里的 PATH：先看常见位置，再问一次登录 shell */
async function find(): Promise<string | null> {
  const home = homedir()
  const dirs = [...(process.env.PATH ?? '').split(delimiter), join(home, '.local/bin'), join(home, '.claude/local'), '/opt/homebrew/bin', '/usr/local/bin', join(home, '.npm-global/bin'), join(home, '.volta/bin'), join(home, '.bun/bin')]
  const spots = process.env.YI_CLAUDE_BIN ? [process.env.YI_CLAUDE_BIN] : dirs.filter(Boolean).map((d) => join(d, 'claude'))
  for (const file of spots) if (await access(file, constants.X_OK).then(() => true, () => false)) return file
  if (process.env.YI_CLAUDE_BIN || process.platform === 'win32') return null
  const shell = userInfo().shell || '/bin/zsh'
  const said = await run(shell, ['-lic', 'command -v claude'], { timeout: 8000 }).then((r) => r.stdout, () => '')
  const line = said.split('\n').map((l) => l.trim()).findLast((l) => l.startsWith('/'))
  return line && (await access(line, constants.X_OK).then(() => true, () => false)) ? line : null
}
let found: Promise<string | null> | undefined
export async function claudeBin(): Promise<string | null> {
  const bin = await (found ??= find())
  if (!bin || !(await access(bin, constants.X_OK).then(() => true, () => false))) found = undefined // 之后装上了要认得
  return bin
}

/** 只用它自己的登录：环境里的 API Key 会被优先用掉，那就不是订阅了；也不让它以为自己跑在另一个 Claude Code 里 */
export function claudeEnv(bin: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {}
  for (const [k, v] of Object.entries(process.env)) if (!/^(ANTHROPIC_|CLAUDECODE$|CLAUDE_CODE_(?!OAUTH_TOKEN))/.test(k)) env[k] = v
  return {
    ...env, PATH: [dirname(bin), process.env.PATH, '/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/bin'].filter(Boolean).join(delimiter),
    CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1', DISABLE_AUTO_COMPACT: '1', ENABLE_TOOL_SEARCH: 'false', DISABLE_AUTOUPDATER: '1',
    MCP_TOOL_TIMEOUT: '7200000', MAX_MCP_OUTPUT_TOKENS: '200000'
  }
}

/** 不带入用户自己的 Claude Code 设置、插件、记忆和自带工具；对话也不存进它的历史 */
export const ISOLATED = ['-p', '--output-format', 'stream-json', '--verbose', '--no-session-persistence', '--strict-mcp-config', '--setting-sources', '', '--tools', '']

/* ── 额度 ── */

let limits: { at: number; list: ClaudeLimit[] } = { at: 0, list: [] }
const NAMES: Record<string, string> = { session: '5 小时', five_hour: '5 小时', weekly_all: '每周', seven_day: '每周' }

/** 剩不到这么多，每少 1% 提醒一次 */
export const LOW = 10
export const leftOf = (l: ClaudeLimit) => Math.max(0, 100 - l.percent)
/** 每项额度上次提醒时剩多少；恢复了就重新算 */
const told = new Map<string, number>()
export function lowOf(list: ClaudeLimit[]): ClaudeLimit[] {
  return list.filter((l) => {
    const left = leftOf(l)
    if (left >= LOW) { told.delete(l.name); return false }
    if (left >= (told.get(l.name) ?? LOW)) return false
    told.set(l.name, left)
    return true
  })
}
let tell: (usage: ClaudeUsage) => void = () => {}
/** 额度一有变化就告诉界面 */
export const onUsage = (listener: typeof tell) => { tell = listener }

/** 每次请求都会带回最新的额度，记下来，不用另外去问。remind：这次是清洗或翻译在用 */
export function noteLimits(info: { unifiedWindows?: Record<string, { utilization?: number; resetsAt?: number }> }, remind = false) {
  const list = Object.entries(info.unifiedWindows ?? {}).flatMap(([kind, w]): ClaudeLimit[] => (NAMES[kind] && typeof w.utilization === 'number' ? [{ name: NAMES[kind], percent: Math.round(w.utilization * 100), resets: w.resetsAt ? w.resetsAt * 1000 : null }] : []))
  take(list, remind)
}
function take(list: ClaudeLimit[], remind: boolean) {
  if (!list.length) return
  const low = remind ? lowOf(list) : []
  // 只带回其中几项时，其余的留着原来的数
  const all = [...limits.list.map((l) => list.find((n) => n.name === l.name) ?? l), ...list.filter((n) => !limits.list.some((l) => l.name === n.name))]
  const changed = JSON.stringify(all) !== JSON.stringify(limits.list)
  limits = { at: Date.now(), list: all }
  if (changed || low.length) tell({ limits: all, low })
}

let asked = 0
/** 请求里不一定带回额度：用着的时候，每分钟再问一次。问额度不消耗额度 */
export async function freshen(remind = false) {
  if (Date.now() - asked < 60_000) return
  asked = Date.now()
  const bin = await claudeBin()
  if (bin) take(await usage(bin).catch(noUsage), remind)
}

export const tightest = (): ClaudeLimit | undefined => limits.list.reduce<ClaudeLimit | undefined>((a, b) => (!a || b.percent > a.percent ? b : a), undefined)
export const clock = (at: number, now = new Date()) => {
  const d = new Date(at)
  const time = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
  return d.toDateString() === now.toDateString() ? time : `${d.getMonth() + 1} 月 ${d.getDate()} 日 ${time}`
}
export const outWords = (l?: ClaudeLimit) => `Claude Code 的${l ? (/^\d/.test(l.name) ? ' ' : '') + l.name : ''}额度用完了${l?.resets ? `，${clock(l.resets)} 恢复` : ''}`

const noUsage = (e: { code?: unknown }): ClaudeLimit[] => { log.warn(`没查到额度：退出码 ${String(e.code ?? '未知')}`); return [] }
async function usage(bin: string): Promise<ClaudeLimit[]> {
  // 问的话要放在前面：--tools 后面能跟好几个值，会把它一起吞掉
  const asking = run(bin, ['-p', '/usage', ...ISOLATED.slice(1)], { env: claudeEnv(bin), cwd: tmpdir(), timeout: 20_000, maxBuffer: 4_000_000 })
  asking.child.stdin?.end() // 不关上它会白等三秒
  const { stdout } = await asking
  for (const line of stdout.split('\n')) {
    let m: { usage_report?: { rate_limits?: { limits?: { kind: string; percent: number; resets_at: string | null; scope?: { model?: { display_name?: string } | null } | null }[] | null } | null } }
    try { m = JSON.parse(line) } catch { continue }
    const list = m.usage_report?.rate_limits?.limits
    if (list) return list.map((l) => ({ name: NAMES[l.kind] ?? (l.scope?.model?.display_name ? `每周 ${l.scope.model.display_name}` : l.kind), percent: Math.round(l.percent), resets: l.resets_at ? Date.parse(l.resets_at) : null }))
  }
  return []
}

let last: { at: number; status: ClaudeStatus } | undefined
/** 装没装、登录没有、还剩多少额度。不把邮箱、组织带给界面。查额度不消耗额度。 */
export async function claudeStatus(force = false): Promise<ClaudeStatus> {
  if (!force && last && Date.now() - last.at < 60_000) return { ...last.status, ...(limits.at > last.at ? { limits: limits.list } : {}) }
  if (force) found = undefined
  const bin = await claudeBin()
  let status: ClaudeStatus = { installed: false, signedIn: false, limits: [] }
  if (bin) {
    const env = claudeEnv(bin)
    const [version, auth] = await Promise.all([
      run(bin, ['--version'], { env, timeout: 15_000 }).then((r) => /[\d.]+/.exec(r.stdout)?.[0], () => undefined),
      run(bin, ['auth', 'status'], { env, timeout: 15_000 }).then((r) => r.stdout, (e: { stdout?: string }) => e.stdout ?? '').then((t) => { try { return JSON.parse(t) as { loggedIn?: boolean; subscriptionType?: string } } catch { return {} } })
    ])
    status = { installed: true, version, signedIn: !!auth.loggedIn, plan: auth.subscriptionType, limits: auth.loggedIn ? await usage(bin).catch(noUsage) : [] }
    take(status.limits, false)
  }
  log.info(`检测：${status.installed ? `已安装 ${status.version ?? ''}，${status.signedIn ? '已登录' : '没登录'}，额度 ${status.limits.map((l) => l.percent + '%').join(' / ') || '未知'}` : '没有安装'}`)
  last = { at: Date.now(), status }
  return status
}
