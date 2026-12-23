/**
 * 清洗分块：按预计输出长度（而不是段数）决定一次交给模型多少内容，尽量在标题前断开。
 * 只做估算与切分，不改动原文任何字符；表格的对齐空格只是在估算时不计。
 */
import { splitParagraphs } from '@shared/paragraphs'
import { layoutOf, setLayout, stripLayout, type TableLayout } from '@shared/table-layout'

const HAN = /\p{Script=Han}/gu
const PIPE_SEP = /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/
const isPipe = (line: string) => line.trimStart().startsWith('|')
export const isTable = (block: string) => isPipe(block) || /^\s*<table\b/i.test(block)

/** 预计输出 token 数。系数来自真实清洗记录：英文约 4.6 字符、中文约 1.8 字、表格约 3 字符一个 token。 */
export function estimateTokens(text: string): number {
  let total = 0
  for (const line of text.split('\n')) {
    const table = isPipe(line)
    const shown = table ? line.replace(/[ \t]{2,}/g, ' ').replace(/-{4,}/g, '---') : line
    const han = shown.match(HAN)?.length ?? 0
    total += han / 1.8 + (shown.length - han) / (table ? 3 : 4.5)
  }
  return total
}

/**
 * 从 start 起该取到哪一块（不含）。carried 是上次留下的末段长度。
 * 装到目标附近为止；已经过六成又遇到标题，就在标题前断开；标题不留在块尾。
 */
export function planEnd(sizes: number[], isHeading: (i: number) => boolean, start: number, target: number, carried = 0): number {
  let end = start
  let sum = carried
  while (end < sizes.length) {
    if (end > start && (sum >= target || sum + sizes[end] > target * 1.25 || (sum >= target * 0.6 && isHeading(end)))) break
    sum += sizes[end++]
  }
  if (end < sizes.length) while (end > start + 1 && isHeading(end - 1)) end--
  return end
}

/** 在长度最接近一半处切成两组。 */
export function halve(units: string[]): [string[], string[]] {
  const sizes = units.map(estimateTokens)
  const total = sizes.reduce((a, b) => a + b, 0)
  let cut = 1
  let best = Infinity
  let left = 0
  for (let i = 1; i < units.length; i++) {
    left += sizes[i - 1]
    const gap = Math.abs(total - 2 * left)
    if (gap <= best) {
      best = gap
      cut = i
    }
  }
  return [units.slice(0, cut), units.slice(cut)]
}

export interface Halves {
  parts: [string[], string[]]
  join: (first: string, second: string) => string
}

const plainJoin = (a: string, b: string) => a + '\n\n' + b

/** 把一组内容拆成两半：多段按段拆；单块先按内部段落拆，再按表格的行拆（每份都带表头）。拆不动返回 null。 */
export function splitUnits(units: string[]): Halves | null {
  if (units.length > 1) return { parts: halve(units), join: plainJoin }
  const inner = splitParagraphs(units[0] ?? '')
  if (inner.length > 1) return { parts: halve(inner), join: plainJoin }
  // 版式注释的坐标是按整张表数的：拆开时先摘下，接回去再放上
  const layout = layoutOf(inner[0] ?? '')
  const lines = stripLayout(inner[0] ?? '').split('\n')
  const sep = lines.findIndex((l) => PIPE_SEP.test(l) && l.includes('|'))
  const rows = lines.slice(sep + 1)
  if (sep < 1 || rows.length < 4 || !lines.slice(sep - 1).every(isPipe)) return null
  const head = lines.slice(sep - 1, sep + 1)
  const [a, b] = halve(rows)
  return {
    parts: [[[...lines.slice(0, sep + 1), ...a].join('\n')], [[...head, ...b].join('\n')]],
    join: (first, second) => joinTables(first, second, head[0], layout)
  }
}

const cells = (row: string) => row.trim().replace(/^\||\|$/g, '').split(/(?<!\\)\|/).map((c) => c.replace(/[*_\s]+/g, ' ').trim().toLowerCase())
const sameRow = (a: string, b: string) => {
  const [x, y] = [cells(a), cells(b)]
  return x.length === y.length && x.filter((c, i) => c === y[i]).length >= x.length * 0.6
}

/** 把拆开清洗的同一张表接回去：去掉后一半重复的表头。列数对不上就各自成表，不硬接。 */
export function joinTables(first: string, second: string, header: string, layout: TableLayout | null = null): string {
  const a = splitParagraphs(first)
  const b = splitParagraphs(second)
  const [up, down] = [stripLayout(a.at(-1) ?? '').split('\n'), stripLayout(b[0] ?? '').split('\n')]
  if (!up.length || !down.length || ![...up, ...down].every(isPipe) || !PIPE_SEP.test(up[1] ?? '') || !PIPE_SEP.test(down[1] ?? '')) return plainJoin(first, second)
  if (cells(up[0]).length !== cells(down[0]).length) return plainJoin(first, second)
  // 模型若没重复表头，后一半的第一行就是数据，不能丢
  const repeated = sameRow(down[0], up[0]) || sameRow(down[0], header)
  const table = [...up, ...(repeated ? [] : [down[0]]), ...down.slice(2)].join('\n')
  const whole = layout ?? layoutOf(a.at(-1)!)
  return [...a.slice(0, -1), whole ? setLayout(table, whole) : table, ...b.slice(1)].join('\n\n')
}

/** 单次输出的安全用量：接口上限 8000，留出余量 */
const SAFE_OUTPUT = 5500

/** 块大小随校验结果和模型的实际用量调整：没过就缩小，连续通过再慢慢放大。 */
export class ChunkBudget {
  private streak = 0
  /** 实际用量 ÷ 预计用量。各家分词不同，有的还带思考，能差出几倍 */
  private ratio = 1
  private readonly min: number
  private readonly max: number
  constructor(private goal: number) {
    this.min = goal * 0.4
    this.max = goal * 1.5
  }
  /** 下一块的目标长度（预计 token） */
  get target() {
    return Math.max(this.min, Math.min(this.goal, this.limit))
  }
  /** 一次最多交给模型多长（预计 token），再长就先拆 */
  get limit() {
    return SAFE_OUTPUT / this.ratio
  }
  observe(estimated: number, actual?: number) {
    if (!actual || estimated < 200) return // 太短的块比例不稳
    this.ratio = Math.max(1, this.ratio * 0.7 + (actual / estimated) * 0.3)
  }
  failed() {
    this.streak = 0
    this.goal = Math.max(this.min, this.goal * 0.7)
  }
  passed() {
    if (++this.streak < 3) return
    this.streak = 0
    this.goal = Math.min(this.max, this.goal * 1.2)
  }
}
