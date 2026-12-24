/** 转录：把 PDF 交给一个 Agent，在这篇文档自己的工作文件夹里从头抄到尾。主进程和界面共用。 */
import type { ChatEvent, ChatReplyPart } from './types'

/** 最多同时转录几篇，多的排队 */
export const AT_ONCE = 2

/** setup：等用户定目标；queued：排队，前面的做完自动开始；paused：停着，可以继续 */
export type ScribeState = 'setup' | 'queued' | 'running' | 'paused' | 'done'

export interface ScribeView {
  id: string
  state: ScribeState
  goal: string
  /** 排版和表格的规则，跟着目标一起交给 Agent */
  rules: string
  /** 眼下在做什么 */
  doing: string
  /** 沙箱里的命令想访问一个没放行过的网站，等用户点头 */
  ask?: { host: string; command: string }
  /** 用户插的话，它还没看到的。sent：已经交给它，做完手头这一步就看 */
  notes?: { text: string; sent?: boolean }[]
  /** 停下的原因 */
  error?: string
  startedAt?: number
  /** 以前几次一共做了多久（毫秒） */
  spent: number
  pages?: number
  /** 打开看过的页数 */
  seen: number
  /** 用的模型。开始时定下，做到底都是它 */
  using?: string
}

export type ScribeSnapshot = ScribeView & { parts: ChatReplyPart[] }
export type ScribeEvent = { id: string } & ({ type: 'view'; view: ScribeView } | { type: 'grow'; event: ChatEvent })

/** 过程里用户说的话，当作一步记下 */
export const SAID = 'said'

/** Agent 的工作文件夹（在这篇文档的文件夹里），它只能动这里面的东西 */
export const WORKSPACE = 'workspace'
export const PAPER = 'paper.md'
/** 预览还没交出来的稿子：图片还在工作文件夹里 */
export const draftImages = (markdown: string) => markdown.replace(/(!\[[^\]]*\]\()(?:\.\/)?(assets\/)/g, `$1${WORKSPACE}/$2`)
