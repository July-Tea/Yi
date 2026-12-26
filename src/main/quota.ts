/** 本机 Claude Code、Codex 的额度：记着最新的数，有变化告诉界面，剩得不多时提醒。 */
import type { ClaudeLimit, ClaudeUsage } from '@shared/types'

/** 剩不到这么多，每少 1% 提醒一次 */
const LOW = 10
const leftOf = (l: ClaudeLimit) => Math.max(0, 100 - l.percent)

let tell: (usage: ClaudeUsage) => void = () => {}
/** 额度一有变化就告诉界面 */
export const onUsage = (listener: typeof tell) => { tell = listener }

const NAMES = { claude: 'Claude Code', codex: 'Codex' }

export class Quota {
  at = 0
  list: ClaudeLimit[] = []
  /** 每项额度上次提醒时剩多少；恢复了就重新算 */
  private told = new Map<string, number>()
  constructor(private source: ClaudeUsage['source']) {}

  private low(list: ClaudeLimit[]): ClaudeLimit[] {
    return list.filter((l) => {
      const left = leftOf(l)
      if (left >= LOW) { this.told.delete(l.name); return false }
      if (left >= (this.told.get(l.name) ?? LOW)) return false
      this.told.set(l.name, left)
      return true
    })
  }

  /** remind：这次是翻译在用 */
  take(list: ClaudeLimit[], remind: boolean) {
    if (!list.length) return
    const low = remind ? this.low(list) : []
    // 只带回其中几项时，其余的留着原来的数
    const all = [...this.list.map((l) => list.find((n) => n.name === l.name) ?? l), ...list.filter((n) => !this.list.some((l) => l.name === n.name))]
    const changed = JSON.stringify(all) !== JSON.stringify(this.list)
    this.at = Date.now()
    this.list = all
    if (changed || low.length) tell({ source: this.source, limits: all, low })
  }

  tightest = (): ClaudeLimit | undefined => this.list.reduce<ClaudeLimit | undefined>((a, b) => (!a || b.percent > a.percent ? b : a), undefined)
  outWords = (l?: ClaudeLimit) => `${NAMES[this.source]} 的${l ? (/^\d/.test(l.name) ? ' ' : '') + l.name : ''}额度用完了${l?.resets ? `，${clock(l.resets)} 恢复` : ''}`
}

const clock = (at: number, now = new Date()) => {
  const d = new Date(at)
  const time = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
  return d.toDateString() === now.toDateString() ? time : `${d.getMonth() + 1} 月 ${d.getDate()} 日 ${time}`
}
