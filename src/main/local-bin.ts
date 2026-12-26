/** 用户自己装的命令行程序（Claude Code、Codex）在哪。 */
import { execFile } from 'node:child_process'
import { access, constants } from 'node:fs/promises'
import { homedir, userInfo } from 'node:os'
import { delimiter, join } from 'node:path'
import { promisify } from 'node:util'
import { registerSecrets } from './log'

const run = promisify(execFile)
const runs = (file: string) => access(file, constants.X_OK).then(() => true, () => false)

/** 从访达打开的应用拿不到终端里的 PATH：先看常见位置，再问一次登录 shell。env 是测试用来指定位置的变量名 */
async function find(name: string, env: string): Promise<string | null> {
  const home = homedir()
  const dirs = [...(process.env.PATH ?? '').split(delimiter), join(home, '.local/bin'), join(home, `.${name}/local`), '/opt/homebrew/bin', '/usr/local/bin', join(home, '.npm-global/bin'), join(home, '.volta/bin'), join(home, '.bun/bin')]
  const given = process.env[env]
  for (const file of given ? [given] : dirs.filter(Boolean).map((d) => join(d, name))) if (await runs(file)) return file
  if (given || process.platform === 'win32') return null
  const said = await run(userInfo().shell || '/bin/zsh', ['-lic', `command -v ${name}`], { timeout: 8000 }).then((r) => r.stdout, () => '')
  const line = said.split('\n').map((l) => l.trim()).findLast((l) => l.startsWith('/'))
  return line && (await runs(line)) ? line : null
}

/** 找到就记住；没找到不记，之后装上了要认得 */
export function finder(name: string, env: string) {
  let found: Promise<string | null> | undefined
  return {
    async get(): Promise<string | null> {
      const bin = await (found ??= find(name, env))
      if (!bin || !(await runs(bin))) found = undefined
      return bin
    },
    forget() { found = undefined; shell = undefined }
  }
}

let shell: Promise<NodeJS.ProcessEnv> | undefined
/**
 * 终端里的环境变量。从访达打开的应用没有，而它们的接口地址、密钥常常写在 .zshrc 里，不带上就和终端里用的不一样。
 * 只在内存里转交给它们，不存；密钥先登记，不会进日志。
 */
export const shellEnv = (): Promise<NodeJS.ProcessEnv> => (shell ??= readShell())
async function readShell(): Promise<NodeJS.ProcessEnv> {
  if (process.env.SHLVL || process.platform === 'win32') return process.env // 本来就是从终端开的
  const said = await run(userInfo().shell || '/bin/zsh', ['-lic', `printf '%s' '${MARK}'; /usr/bin/env -0`], { timeout: 8000, maxBuffer: 4_000_000 }).then((r) => r.stdout, () => '')
  return { ...process.env, ...parseEnv(said) }
}
const MARK = '--yi-env--'
/** 启动脚本自己可能也打印东西，记号之后的才是 */
export function parseEnv(said: string): NodeJS.ProcessEnv {
  const at = said.lastIndexOf(MARK)
  const env = Object.fromEntries((at < 0 ? '' : said.slice(at + MARK.length)).split('\0').flatMap((l) => { const i = l.indexOf('='); return i > 0 ? [[l.slice(0, i), l.slice(i + 1)]] : [] }))
  registerSecrets(...Object.entries(env).flatMap(([k, v]) => (/KEY|TOKEN|SECRET|PASSWORD/i.test(k) && v.length > 7 ? [v] : [])))
  return env
}
