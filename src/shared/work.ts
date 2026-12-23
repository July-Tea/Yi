/** 「修改」里正在进行的目标和任务：界面上的状态条、「/」菜单都从这里取。做法参考 Rika 的 ExtensionBar 和 slashCommands。 */

/** 停在哪：你按了暂停、缺资料等你补充、连着几轮没有新进展、接口或程序出错 */
export type PauseReason = 'you' | 'input' | 'stuck' | 'error'

export interface WorkStep { id: string; text: string; status: 'pending' | 'active' | 'blocked' | 'done' | 'skipped' }

export interface WorkView {
  /** 在哪份稿子上做的 */
  file?: string
  /** 用户的原话，不带命令 */
  title: string
  /** true 是目标（可以同时列着任务），false 是只有任务 */
  goal: boolean
  steps: WorkStep[]
  state: 'running' | 'paused'
  pausedBy?: PauseReason
  /** 这一段从什么时候开始；之前几段一共做了多久（毫秒） */
  startedAt: number
  spent: number
}

/** 做完之后留在回复里的一句话 */
export interface WorkDone { goal: boolean; tasks: number }

interface TaskLike {
  title: string
  status: string
  planSteps?: { id: string; text: string; status: string; childStepIds?: string[] }[]
}

/** 只有一项任务就列它的步骤（拆细了的只列最细一层），有好几项就列任务本身。 */
export function stepsOf(tasks: Record<string, TaskLike>): WorkStep[] {
  const all = Object.entries(tasks)
  if (all.length === 1) {
    const [, task] = all[0]
    const leaves = (task.planSteps ?? []).filter((step) => !step.childStepIds?.length)
    if (leaves.length) return leaves.map((step) => ({ id: step.id, text: step.text, status:
      step.status === 'skipped' ? 'skipped' : step.status === 'done' || task.status === 'done' ? 'done'
        : step.status === 'active' ? (task.status === 'blocked' ? 'blocked' : 'active') : 'pending' }))
  }
  return all.map(([id, task]) => ({ id, text: task.title, status:
    task.status === 'done' || task.status === 'blocked' || task.status === 'pending' ? task.status : task.status === 'cancelled' ? 'skipped' : 'active' }))
}

export const doneCount = (steps: WorkStep[]) => steps.filter((step) => step.status === 'done' || step.status === 'skipped').length
/** 眼下这一步：正在做的，卡住的，不然就是下一步 */
export const currentStep = (steps: WorkStep[]) =>
  steps.find((step) => step.status === 'active') ?? steps.find((step) => step.status === 'blocked') ?? steps.find((step) => step.status === 'pending')

const PAUSED: Record<PauseReason, string> = { you: '已暂停', input: '等你补充', stuck: '没有新进展', error: '出错了' }

/** 状态和用时。不满一分钟不显示用时。 */
export function workStatus(view: WorkView, now = Date.now()): { status: string; elapsed: string } {
  const running = view.state === 'running'
  const minutes = Math.floor((view.spent + (running ? Math.max(0, now - view.startedAt) : 0)) / 60_000)
  return {
    status: running ? '进行中' : PAUSED[view.pausedBy ?? 'you'],
    elapsed: minutes < 1 ? '' : minutes < 60 ? `${minutes} 分钟` : `${Math.floor(minutes / 60)} 小时 ${minutes % 60} 分`
  }
}

/* ── 「/」命令 ── */

export interface SlashCommand {
  /** 斜杠后面的部分，如 goal、goal pause */
  name: string
  description: string
  /** 后面要接着写什么；没有就是选了直接执行 */
  argument?: string
}

/** 眼下能用的命令：没有正在做的，就没有暂停、继续这几条。 */
export function commandsFor(view: WorkView | undefined): SlashCommand[] {
  const start: SlashCommand[] = [
    { name: 'goal', argument: '要达到的结果', description: '一直做到核对通过' },
    { name: 'tasks', argument: '要做的事', description: '先列步骤，再逐项做完' }
  ]
  if (!view) return start
  const word = view.goal ? 'goal' : 'tasks'
  const what = view.goal ? '目标' : '任务'
  const stop = { name: word + ' stop', description: `结束这个${what}` }
  // 正在做的时候发不了新消息，只留用得上的
  return view.state === 'running'
    ? [{ name: word + ' pause', description: `暂停${what}，进度留着` }, stop]
    : [{ name: word + ' resume', description: `接着做${what}` }, stop, ...start]
}

// 中文输入法按斜杠键常常出「、」或「／」
const LEAD = /^[/／、]/

/** 菜单里该列哪些；空的就是不开菜单。 */
export function matchCommands(commands: readonly SlashCommand[], draft: string): SlashCommand[] {
  if (!LEAD.test(draft) || draft.includes('\n')) return []
  const query = draft.slice(1).toLowerCase()
  // 不用再写什么、又已经打全的，直接回车就发，不再占着回车键
  return commands.filter((command) => command.name.startsWith(query) && (command.argument || query !== command.name))
}

export type Command =
  | { do: 'start'; goal: boolean; text: string }
  | { do: 'pause' | 'stop'; goal: boolean }
  | { do: 'resume'; goal: boolean; text: string }

/** 一条消息是不是命令。/goal 后面跟的是 pause、resume、stop 时管正在做的那个，其余都是新目标。 */
export function parseCommand(message: string): Command | null {
  const match = /^[/／、](goal|tasks)(?:\s+([\s\S]*))?$/i.exec(message.trim())
  if (!match) return null
  const goal = match[1].toLowerCase() === 'goal'
  const text = (match[2] ?? '').trim()
  const control = /^(pause|stop|resume)$/i.exec(text)?.[1].toLowerCase()
  if (control === 'pause' || control === 'stop') return { do: control, goal }
  if (control === 'resume') return { do: 'resume', goal, text: '' }
  return { do: 'start', goal, text }
}

/** 用户的原话，去掉前面的命令 */
export function plainWords(message: string): string {
  const command = parseCommand(message)
  return command?.do === 'start' && command.text ? command.text : message.trim()
}

/** 对话里怎么显示一条命令：标签加后面的话 */
export function commandTag(message: string): { label: string; goal: boolean; rest: string } | null {
  const command = parseCommand(message)
  if (!command) return null
  const rest = command.do === 'start' ? command.text : { pause: '暂停', stop: '结束', resume: '继续' }[command.do]
  return { label: command.goal ? '目标' : '任务', goal: command.goal, rest }
}
