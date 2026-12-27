/** AI 给稿子的一次改动，拆成一处一处的：按章节归拢，也能去掉其中几处、只留其余的。主进程与界面共用。 */
import { markerOf, tidyColumns } from './columns'
import { layoutDiff, orderedDiff, type Step } from './diff'

export interface Edit {
  /** 在哪个标题下，heading 是那个标题在稿子里的先后（重名的不混在一起） */
  at: string
  heading: number
  /** text 改了字；look 只动了图片大小、对齐这类注释；order 并排、段落先后，合起来算一处改动 */
  kind: 'text' | 'look' | 'order'
  before?: string
  after?: string
  /** 整段换成了别的，不是改几个字 */
  swap?: boolean
  /** 排成一行的几组，连标记 */
  groups?: string[]
  /** 取消了几组并排 */
  gone?: number
  /** 数的时候算几处 */
  n: number
  steps: number[]
}

export const withoutNotes = (s: string) => s.replace(/<!--[\s\S]*?-->/g, '').trim()
const headOf = (block?: string) => /^#{1,6}[ \t]+(.+?)[ \t]*#*[ \t]*(?:\n|$)/.exec(block ?? '')?.[1].replace(/[*_`]/g, '')
const sideOf = (s: Step, old: boolean): string | undefined => (s.kind === 'same' ? s.after : old ? (s.kind === 'add' ? undefined : s.before) : s.kind === 'del' ? undefined : s.after)

export function editsOf(base: string, after: string): { steps: Step[]; edits: Edit[] } {
  const steps = orderedDiff(base, after)
  // 删掉的一段原样出现在别处：只是挪了地方
  const count = (kind: 'del' | 'add') => { const m = new Map<string, number>(); for (const s of steps) if (s.kind === kind) { const t = sideOf(s, kind === 'del')!; m.set(t, (m.get(t) ?? 0) + 1) } return m }
  const [gone, fresh] = [count('del'), count('add')]
  const left = { del: new Map<string, number>(), add: new Map<string, number>() }
  for (const [t, n] of gone) { const both = Math.min(n, fresh.get(t) ?? 0); left.del.set(t, both); left.add.set(t, both) }
  const isOrder = (s: Step) => {
    if (s.kind === 'same') return false
    const [a, b] = [sideOf(s, true), sideOf(s, false)]
    if (markerOf(a ?? '') || markerOf(b ?? '')) return true
    if (s.kind === 'change') return false
    const n = left[s.kind].get((a ?? b)!) ?? 0
    if (n) left[s.kind].set((a ?? b)!, n - 1)
    return n > 0
  }
  const edits: Edit[] = []
  const order: number[] = []
  let live = { at: '', heading: -1 }
  let dead: typeof live | null = null
  steps.forEach((s, i) => {
    const said = headOf(sideOf(s, s.kind === 'del'))
    // 开头的大标题是整篇的名字，不算一节
    if (said !== undefined && i) { if (s.kind === 'del') dead = { at: said, heading: i }; else live = { at: said, heading: i } }
    if (s.kind !== 'del') dead = null
    if (s.kind === 'same') return
    if (isOrder(s)) return void order.push(i)
    const [a, b] = [sideOf(s, true), sideOf(s, false)]
    const last = edits.at(-1)
    // 紧挨着的「删一段、加一段」是换掉了它，要留一起留
    if (s.kind === 'add' && last?.kind === 'text' && last.after === undefined && last.steps[0] === i - 1) return void Object.assign(last, live, { after: b, swap: true, steps: [i - 1, i] })
    const look = a !== undefined && b !== undefined && withoutNotes(a) === withoutNotes(b)
    edits.push({ ...(dead ?? live), kind: look ? 'look' : 'text', before: a, after: b, n: 1, steps: [i] })
  })
  if (order.length) {
    const { groups, gone } = layoutDiff(base, after)
    edits.push({ at: '', heading: -1, kind: 'order', groups, gone, n: groups.length + gone || 1, steps: order })
  }
  return { steps, edits }
}

/** 去掉第 off 处以后的稿子；一处都不去掉就是原样的 after。 */
export function withoutEdits(base: string, after: string, off: number[]): string {
  if (!off.length) return after
  const { steps, edits } = editsOf(base, after)
  if (off.length >= edits.length) return base
  const back = new Set(off.flatMap((i) => edits[i]?.steps ?? []))
  const blocks = steps.flatMap((s, i) => sideOf(s, back.has(i)) ?? [])
  return tidyColumns(blocks).blocks.join('\n\n') + '\n'
}
