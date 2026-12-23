import { describe, expect, test } from 'vitest'
import { commandTag, commandsFor, currentStep, doneCount, matchCommands, parseCommand, plainWords, stepsOf, workStatus, type WorkView } from '../src/shared/work'

const view = (over: Partial<WorkView> = {}): WorkView => ({ title: '核对', goal: true, steps: [], state: 'running', startedAt: 0, spent: 0, ...over })
const names = (list: { name: string }[]) => list.map((c) => c.name)

describe('命令', () => {
  test('认得出开始、暂停、继续和结束', () => {
    expect(parseCommand('/goal 核对参考文献')).toEqual({ do: 'start', text: '核对参考文献' })
    expect(parseCommand('、goal 逐节核对')).toEqual({ do: 'start', text: '逐节核对' })
    expect(parseCommand('/pause')).toEqual({ do: 'pause' })
    expect(parseCommand('／goal resume')).toEqual({ do: 'resume' })
    expect(parseCommand('/goal stop using abbreviations')).toEqual({ do: 'start', text: 'stop using abbreviations' })
    for (const text of ['把 /goal 这个词删掉', '/goals 核对', '/tasks 核对', '/stop 这里', '核对']) expect(parseCommand(text)).toBeNull()
  })
  test('原话不带命令，对话里显示成标签', () => {
    expect(plainWords('/goal 核对\n第二行')).toBe('核对\n第二行')
    expect(plainWords('普通的话')).toBe('普通的话')
    expect(commandTag('/goal 核对')).toEqual({ goal: true, text: '核对' })
    expect(commandTag('/resume')).toEqual({ goal: false, text: '继续' })
  })
  test('菜单只列眼下用得上的', () => {
    expect(names(commandsFor(undefined))).toEqual(['goal'])
    expect(names(commandsFor(view()))).toEqual(['pause', 'stop'])
    expect(names(commandsFor(view({ state: 'paused', goal: false })))).toEqual(['resume', 'stop', 'goal'])
    const all = commandsFor(view({ state: 'paused' }))
    expect(names(matchCommands(all, '／s'))).toEqual(['stop'])
    expect(matchCommands(all, '/resume')).toEqual([])
    expect(matchCommands(all, '/goal 核对')).toEqual([])
    expect(matchCommands(all, '看 /goal')).toEqual([])
  })
})

describe('进度', () => {
  const step = (id: string, status: string, childStepIds: string[] = []) => ({ id, text: id, status, childStepIds })
  test('一项任务列步骤，拆细的只列最细一层', () => {
    const steps = stepsOf({ t: { title: 'T', status: 'active', planSteps: [step('a', 'done'), step('b', 'active', ['b1', 'b2']), step('b1', 'active'), step('b2', 'pending')] } })
    expect(steps.map((s) => s.id + ':' + s.status)).toEqual(['a:done', 'b1:active', 'b2:pending'])
    expect(doneCount(steps)).toBe(1)
    expect(currentStep(steps)?.id).toBe('b1')
  })
  test('好几项任务就列任务，卡住的看得出来', () => {
    expect(stepsOf({ a: { title: 'A', status: 'review' }, b: { title: 'B', status: 'cancelled' } }).map((s) => s.status)).toEqual(['active', 'skipped'])
    expect(stepsOf({ t: { title: 'T', status: 'blocked', planSteps: [step('a', 'active')] } })[0].status).toBe('blocked')
    expect(stepsOf({})).toEqual([])
  })
  test('用时把前几段加起来，暂停后不再走', () => {
    expect(workStatus(view(), 30_000)).toEqual({ status: '进行中', elapsed: '' })
    expect(workStatus(view({ spent: 120_000 }), 60_000).elapsed).toBe('3 分钟')
    expect(workStatus(view({ state: 'paused', pausedBy: 'input', spent: 3_720_000 }), 9e9)).toEqual({ status: '等你补充', elapsed: '1 小时 2 分' })
  })
})
