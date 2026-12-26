/**
 * 用户自己装好的 Claude Code：登录了订阅，或者自己配了接口（三方 API、Bedrock 之类）。
 * Yi 只启动它，不读、不存凭证，也不提供登录：没登录就请用户去终端登录。
 */
import { execFile } from 'node:child_process'
import { readFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { delimiter, dirname, join } from 'node:path'
import { promisify } from 'node:util'
import type { ClaudeLimit, ClaudeStatus } from '@shared/types'
import { finder, shellEnv } from '../local-bin'
import { logger } from '../log'
import { Quota } from '../quota'

const log = logger('claude')
const run = promisify(execFile)

const spot = finder('claude', 'YI_CLAUDE_BIN')
export const claudeBin = spot.get

type Env = NodeJS.ProcessEnv
/** 自己配了接口：换了地址，或用云厂商的 */
const elsewhere = (env: Record<string, unknown>) => {
  if (['BEDROCK', 'VERTEX', 'FOUNDRY'].some((n) => /^(1|true)$/i.test(String(env[`CLAUDE_CODE_USE_${n}`] ?? '')))) return true
  try { return !/(^|\.)anthropic\.com$/.test(new URL(String(env.ANTHROPIC_BASE_URL)).hostname) } catch { return false }
}

/**
 * keys：把环境里的接口设置也给它。只在用户真的另配了接口时给；单有一个 API Key 的不给，
 * 不然它会被优先用掉，那就不是订阅了。也不让它以为自己跑在另一个 Claude Code 里。
 */
export function claudeEnv(bin: string, from: Env = process.env, keys = elsewhere(from)): Env {
  const env: Env = {}
  const drop = keys ? /^(CLAUDECODE$|CLAUDE_CODE_(?!OAUTH_TOKEN|USE_|SKIP_))/ : /^(ANTHROPIC_|CLAUDECODE$|CLAUDE_CODE_(?!OAUTH_TOKEN))/
  for (const [k, v] of Object.entries(from)) if (!drop.test(k)) env[k] = v
  return {
    ...env, PATH: [dirname(bin), from.PATH, '/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/bin'].filter(Boolean).join(delimiter),
    CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1', DISABLE_AUTO_COMPACT: '1', ENABLE_TOOL_SEARCH: 'false', DISABLE_AUTOUPDATER: '1',
    MCP_TOOL_TIMEOUT: '7200000', MAX_MCP_OUTPUT_TOKENS: '200000'
  }
}

/** 不带入用户自己的 Claude Code 设置、插件、记忆和自带工具；对话也不存进它的历史 */
const SHUT = ['-p', '--output-format', 'stream-json', '--verbose', '--no-session-persistence', '--strict-mcp-config']
export const ISOLATED = [...SHUT, '--setting-sources', '', '--tools', '']
/** 自己配的接口多半写在用户设置里，要让它读到；钩子照样全关。别换成 --safe-mode：那样连 Yi 的工具也没了 */
const WITH_SETTINGS = [...SHUT, '--setting-sources', 'user', '--settings', '{"disableAllHooks":true}', '--tools', '']

/** 用谁的账：own 是用户自己配的接口，没有订阅额度可言 */
export interface SignIn { signedIn: boolean; own: boolean; plan?: string; env: Env; args: string[] }
/** 只记判断，环境每次现取。keys：环境里的密钥要不要给它 */
type Who = Pick<SignIn, 'signedIn' | 'own' | 'plan'> & { keys: boolean }
let signed: { at: number; is: Promise<Who> } | undefined
export async function signIn(bin: string, force = false): Promise<SignIn> {
  if (force || !signed || Date.now() - signed.at > 60_000) signed = { at: Date.now(), is: look(bin) }
  const { keys, ...who } = await signed.is
  return { ...who, env: claudeEnv(bin, await shellEnv(), keys), args: who.own ? WITH_SETTINGS : ISOLATED }
}
async function look(bin: string): Promise<Who> {
  const from = await shellEnv()
  const ask = (env: Env) => run(bin, ['auth', 'status'], { env, timeout: 15_000 }).then((r) => r.stdout, (e: { stdout?: string }) => e.stdout ?? '').then((t) => { try { return JSON.parse(t) as { loggedIn?: boolean; authMethod?: string; subscriptionType?: string } } catch { return {} } })
  let keys = elsewhere(from)
  let who = await ask(claudeEnv(bin, from, keys))
  // 没有别的登录，只在环境里放了密钥：那就是要用它
  if (!who.loggedIn && (from.ANTHROPIC_API_KEY || from.ANTHROPIC_AUTH_TOKEN)) who = await ask(claudeEnv(bin, from, (keys = true)))
  // 换了地址又登录着订阅时，它只说登录了订阅：再看一眼设置里的地址。只看地址，不碰密钥
  const there = await readFile(join(from.CLAUDE_CONFIG_DIR || join(homedir(), '.claude'), 'settings.json'), 'utf8').then((t) => elsewhere((JSON.parse(t) as { env?: Env }).env ?? {}), () => false)
  const own = !!who.loggedIn && (there || elsewhere(from) || (!!who.authMethod && who.authMethod !== 'claude.ai' && !from.CLAUDE_CODE_OAUTH_TOKEN))
  return { signedIn: !!who.loggedIn, own, plan: own ? undefined : who.subscriptionType, keys }
}

/* ── 额度 ── */

const quota = new Quota('claude')
export const { tightest, outWords } = quota
const NAMES: Record<string, string> = { session: '5 小时', five_hour: '5 小时', weekly_all: '每周', seven_day: '每周' }

/** 每次请求都会带回最新的额度，记下来，不用另外去问。remind：这次是清洗或翻译在用 */
export function noteLimits(info: { unifiedWindows?: Record<string, { utilization?: number; resetsAt?: number }> }, remind = false) {
  const list = Object.entries(info.unifiedWindows ?? {}).flatMap(([kind, w]): ClaudeLimit[] => (NAMES[kind] && typeof w.utilization === 'number' ? [{ name: NAMES[kind], percent: Math.round(w.utilization * 100), resets: w.resetsAt ? w.resetsAt * 1000 : null }] : []))
  quota.take(list, remind)
}
let asked = 0
/** 请求里不一定带回额度：用着的时候，每分钟再问一次。问额度不消耗额度 */
export async function freshen(remind = false) {
  if (Date.now() - asked < 60_000) return
  asked = Date.now()
  const bin = await claudeBin()
  const who = bin && (await signIn(bin))
  if (who && !who.own) quota.take(await usage(bin, who.env).catch(noUsage), remind)
}

const noUsage = (e: { code?: unknown }): ClaudeLimit[] => { log.warn(`没查到额度：退出码 ${String(e.code ?? '未知')}`); return [] }
async function usage(bin: string, env: Env): Promise<ClaudeLimit[]> {
  // 问的话要放在前面：--tools 后面能跟好几个值，会把它一起吞掉
  const asking = run(bin, ['-p', '/usage', ...ISOLATED.slice(1)], { env, cwd: tmpdir(), timeout: 20_000, maxBuffer: 4_000_000 })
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
  if (!force && last && Date.now() - last.at < 60_000) return { ...last.status, ...(quota.at > last.at && !last.status.own ? { limits: quota.list } : {}) }
  if (force) spot.forget()
  const bin = await claudeBin()
  let status: ClaudeStatus = { installed: false, signedIn: false, limits: [] }
  if (bin) {
    const who = await signIn(bin, force)
    const version = await run(bin, ['--version'], { env: who.env, timeout: 15_000 }).then((r) => /[\d.]+/.exec(r.stdout)?.[0], () => undefined)
    status = { installed: true, version, signedIn: who.signedIn, own: who.own, plan: who.plan, limits: who.signedIn && !who.own ? await usage(bin, who.env).catch(noUsage) : [] }
    quota.take(status.limits, false)
  }
  log.info(`检测：${status.installed ? `已安装 ${status.version ?? ''}，${status.own ? '用自己配的接口' : `${status.signedIn ? '已登录' : '没登录'}，额度 ${status.limits.map((l) => l.percent + '%').join(' / ') || '未知'}`}` : '没有安装'}`)
  last = { at: Date.now(), status }
  return status
}
