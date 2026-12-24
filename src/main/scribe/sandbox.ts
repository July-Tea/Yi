/**
 * 沙箱进程：每篇论文一个。sandbox-runtime 在一个进程里只有一份、联网的询问也不说是谁问的，分开进程才对得上是哪一篇。
 * 这里只转话：把要执行的命令交给它包好、把它的询问转给 Yi。命令由 Yi 那边执行，联网的代理留在这个进程里。
 * 测试里由 node 直接运行这份源码，所以只写能直接抹掉的类型。
 */
import { SandboxManager, type SandboxRuntimeConfig } from '@anthropic-ai/sandbox-runtime'

export type ToBox =
  | { type: 'open'; config: SandboxRuntimeConfig }
  | { type: 'wrap'; id: string; command: string; policy: Partial<SandboxRuntimeConfig> }
  | { type: 'answer'; id: number; allow: boolean }
export type FromBox =
  | { type: 'opened'; error?: string }
  | { type: 'wrapped'; id: string; command?: string; error?: string }
  | { type: 'ask'; id: number; host: string }

const send = (message: FromBox) => { if (process.connected) process.send!(message) }
const words = (e: unknown) => (e instanceof Error ? e.message : String(e))
const asking = new Map<number, (allow: boolean) => void>()
let asked = 0

process.on('message', (message: ToBox) => {
  if (message.type === 'open') void SandboxManager.initialize(message.config, ({ host }) => new Promise<boolean>((resolve) => {
    const id = ++asked
    asking.set(id, resolve)
    send({ type: 'ask', id, host })
  })).then(() => send({ type: 'opened' }), (e) => send({ type: 'opened', error: words(e) }))
  if (message.type === 'wrap') void SandboxManager.wrapWithSandbox(message.command, '/bin/bash', message.policy, undefined, { commandId: message.id })
    .then((command) => send({ type: 'wrapped', id: message.id, command }), (e) => send({ type: 'wrapped', id: message.id, error: words(e) }))
  if (message.type === 'answer') { asking.get(message.id)?.(message.allow === true); asking.delete(message.id) }
})
// Yi 关掉这个口子，或者自己退出、崩溃了：跟着收工
process.on('disconnect', () => void SandboxManager.reset().catch(() => {}).finally(() => process.exit(0)))
