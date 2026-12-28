/**
 * 沙箱：用 Anthropic 的 sandbox-runtime（Claude Code 用的那一套），这里只写配置，不自己实现隔离。
 * Pi 的 bash、read、write、edit 全部经它执行，包括 Yi 自己从工作文件夹里取东西：边界只由它一处把守。
 * - 只能写工作文件夹；用户目录、外接磁盘、临时文件夹都读不到，只有工作文件夹例外。
 * - 每篇论文各有一个沙箱进程（keeper.ts、sandbox.ts），放行和询问互不相干。
 * - 默认不能联网；要访问的网站逐个问用户。
 * 「研究」用 Codex 时换成它自带的沙箱（codex sandbox），读写范围一样；它不能按网站放行，联网只能按命令开（online）。
 */
import type { SandboxRuntimeConfig } from '@anthropic-ai/sandbox-runtime'
import { randomUUID } from 'node:crypto'
import { mkdir, realpath, rm, writeFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { createBashTool, createLocalBashOperations } from 'pi-tools/bash.js'
import { createEditTool } from 'pi-tools/edit.js'
import { createReadTool } from 'pi-tools/read.js'
import { createWriteTool } from 'pi-tools/write.js'
import type { AgentTool } from '../agent/run'
import { MIME } from '../images'
import { closeAll, Keeper } from './keeper'

const literal = (path: string) => ({ path, literal: true as const })
const PRIVATE = ['/Users', '/Volumes', '/private/tmp', '/private/var/folders', '/private/var/root', '/opt/homebrew/var', '/usr/local/var']
const quote = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`

const CONFIG: SandboxRuntimeConfig = { network: { allowedDomains: [], deniedDomains: [] }, filesystem: { denyRead: PRIVATE, allowRead: [], allowWrite: [], denyWrite: ['/tmp/claude', '/private/tmp/claude'] } }
export const closeBoxes = closeAll

export type Box = Awaited<ReturnType<typeof openBox>>

/** root：工作文件夹；stage：交接用的文件夹，在工作文件夹外面，沙箱里的命令只在交接那一下读得到指定的一个文件 */
export async function openBox(rootPath: string, stagePath: string, /** 把图缩到适合给模型看的大小；JPEG、WebP 还是原来的格式，其余成 PNG。Pi 自带的缩图靠 wasm 和线程文件，打包后用不了 */ shrink: (image: Buffer, ext: string) => Promise<Buffer>, codex?: string) {
  await Promise.all([mkdir(rootPath, { recursive: true }), mkdir(stagePath, { recursive: true })])
  const [root, stage] = await Promise.all([realpath(rootPath), realpath(stagePath)])
  const keeper = new Keeper(CONFIG)
  const local = createLocalBashOperations({ shellPath: '/bin/bash' })
  // 不把 Yi 自己的环境变量带进去：里面可能有密钥
  const env = {
    HOME: root, TMPDIR: join(root, '.tmp'), LANG: 'en_US.UTF-8', TERM: 'dumb',
    PATH: [join(root, '.venv/bin'), '/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/bin', '/usr/sbin', '/sbin'].join(':'),
    PIP_DISABLE_PIP_VERSION_CHECK: '1',
    // pip 默认向系统的钥匙串查证书，沙箱里不通；改用它自带的那一份
    PIP_USE_DEPRECATED: 'legacy-certs'
  }
  const policy = (extra: string[] = []): Partial<SandboxRuntimeConfig> => ({ filesystem: {
    denyRead: PRIVATE, allowRead: [root, ...extra].map(literal),
    allowWrite: [literal(root)], denyWrite: [literal(join(root, 'paper.pdf')), '/tmp/claude', '/private/tmp/claude']
  } })
  type Exec = ReturnType<typeof createLocalBashOperations>['exec']
  let online = false
  // 空的 CODEX_HOME，放在工作文件夹外面：用户的配置不读，沙箱里的命令也改不到
  const codexHome = join(stage, 'codex')
  if (codex) await mkdir(codexHome, { recursive: true })
  const codexWrap = (command: string, extra: string[]) => {
    const toml = (path: string, access: string) => `${JSON.stringify(path)}=${JSON.stringify(access)}`
    const files = [toml(':minimal', 'read'), toml('/opt/homebrew', 'read'), toml('/usr/local', 'read'), toml(root, 'write'), toml(join(root, 'paper.pdf'), 'read'), ...extra.map((p) => toml(p, 'read'))]
    const config = [`permissions.yi.filesystem={${files.join(',')}}`, `permissions.yi.network.enabled=${online}`, 'default_permissions="yi"']
    return `CODEX_HOME=${quote(codexHome)} ${quote(codex!)} sandbox ${config.map((c) => `-c ${quote(c)}`).join(' ')} /bin/bash -c ${quote(command)}`
  }
  const run = async (command: string, options: Parameters<Exec>[2], extra?: string[]) => {
    // TMPDIR 会被沙箱改成公用的 /tmp/claude，进去以后再指回来
    const inner = `export TMPDIR=${quote(env.TMPDIR)}; mkdir -p "$TMPDIR"; ${command}`
    const exec = async (wrapped: string) => {
      options.signal?.throwIfAborted()
      return local.exec(wrapped, root, { ...options, env })
    }
    return codex ? exec(codexWrap(inner, extra ?? [])) : keeper.use(inner, policy(extra), exec)
  }
  /** Yi 和 Pi 的文件工具用的小命令：不成就抛错 */
  const quiet = async (command: string, extra?: string[]) => {
    const out: Buffer[] = []
    const { exitCode } = await run(`exec 2>/dev/null; ${command}`, { onData: (d) => void out.push(d) }, extra)
    if (exitCode !== 0) throw new Error('打不开：文件不存在，或者在工作文件夹外面')
    return Buffer.concat(out)
  }
  const readFile = (path: string) => quiet(`cat -- ${quote(path)}`)
  const put = async (path: string, content: string | Buffer) => {
    const from = join(stage, randomUUID())
    await writeFile(from, content)
    try { await quiet(`mkdir -p -- ${quote(dirname(path))} && cat -- ${quote(from)} > ${quote(path)}`, [from]) } finally { await rm(from, { force: true }) }
  }
  const access = async (path: string) => { await quiet(`test -r ${quote(path)}`) }
  /** 看文件头认图片，不信扩展名 */
  const extOf = (head: Buffer) => (head.subarray(1, 4).toString() === 'PNG' ? '.png' : head[0] === 0xff && head[1] === 0xd8 ? '.jpg' : head.subarray(0, 3).toString() === 'GIF' ? '.gif' : head.subarray(8, 12).toString() === 'WEBP' ? '.webp' : null)
  const image = async (path: string) => { const ext = extOf(await quiet(`head -c 12 -- ${quote(path)}`)); return ext && MIME[ext] }
  const look = async (path: string) => { const data = await readFile(path), ext = extOf(data); return ext ? shrink(data, ext) : data }
  const mkdirIn = async (path: string) => { await quiet(`mkdir -p -- ${quote(path)}`) }
  return {
    root,
    /** 要联网时问谁；不设就一律不行 */
    askWith: (fn: Keeper['onAsk']) => { keeper.onAsk = fn },
    /** 用户点头以后，在沙箱外面跑一条命令。环境仍是干净的（不带 Yi 的密钥），只是 HOME 换回用户的。调用的人负责先问 */
    outside: createBashTool(root, { exposeSessionEnvironment: false, operations: { exec: (command: string, _cwd: string, options: Parameters<Exec>[2]) => local.exec(command, root, { ...options, env: { ...env, HOME: homedir(), TMPDIR: tmpdir() } }) } }) as AgentTool,
    /** 只对 Codex 的沙箱有用：接下来的命令能不能联网 */
    online: (on: boolean) => { online = on },
    close: () => keeper.close(),
    read: (name: string) => readFile(join(root, name)),
    write: (name: string, content: string | Buffer) => put(join(root, name), content),
    exists: (name: string) => access(join(root, name)).then(() => true, () => false),
    tools: [
      createReadTool(root, { autoResizeImages: false, operations: { readFile: look, access, detectImageMimeType: image } }),
      createWriteTool(root, { operations: { writeFile: put, mkdir: mkdirIn } }),
      createEditTool(root, { operations: { readFile, access, writeFile: put } }),
      createBashTool(root, { exposeSessionEnvironment: false, operations: { exec: (command: string, _cwd: string, options: Parameters<Exec>[2]) => run(command, options) } })
    ] as AgentTool[]
  }
}
