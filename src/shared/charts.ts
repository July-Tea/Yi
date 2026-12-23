/**
 * 认出「图表被抽取成的假表格」：坐标刻度、图例、节点词散落在大量空单元格里。
 * 只下「疑似」判断，不删任何东西；宁可漏认，也不把真表格当成图表。
 */
const SEP = /^[\s|:-]+$/
const IMAGE = /!\[[^\]]*\]\([^)\s]+\)/
const FIGURE = /(?:^|\n)[>*#\s]*(?:Figure|Fig\.|图)\s*\w{0,2}\.?\d/i
const TABLE = /(?:^|\n)[>*#\s]*(?:Table|表)\s*\w{0,2}\.?\d/i
/** 只有真表格才有的痕迹：回归表的列号、显著性星号、括号里的标准误、样本量与拟合度 */
const REAL = /\|\s*\(1\)\s*\|[\s\S]*\(2\)|\d\s*(?:<sup>)?\\?\*|\|\s*\(\s*-?\d*\.\d+\s*\)\s*\||\|\s*(?:<b>)?(?:Observations|Adj(?:usted|\.)? R|R-?\s?squared|R\s?(?:<sup>)?2(?:<\/sup>)?\s*[|,<]|N\s*\||样本量|观测值|控制变量)/i
/** 小图标题，如「(d) Job postings」 */
const PANEL = /^[>*#\s]*\([a-h]\)\s/i
const AXIS_NAME = /^(?:(?:19|20)\d\d\s+)*(?:Date|Year|Month|Quarter)$/
const YEARS = /\b(?:19|20)\d\d\s+(?:19|20)\d\d\b/

const rowsOf = (block: string) =>
  block.split('\n').filter((l) => !(SEP.test(l) && l.includes('-'))).map((l) => l.trim().replace(/^\||\|$/g, '').split(/(?<!\\)\|/).map((c) => c.trim()))

/** 一行或一列里的数字间距相等（≥3 个）：坐标轴刻度 */
function isAxis(cells: string[]): boolean {
  const n = cells.flatMap((c) => c.split(/\s+/)).filter(Boolean).map((c) => c.replace(/[−–]/g, '-').replace(/,/g, '').replace(/%$/, ''))
  const values = n.filter((c) => /^-?\d*\.?\d+$/.test(c)).map(Number)
  if (values.length < 3 || values.length < n.length * 0.6) return false
  const step = values[1] - values[0]
  if (step === 0) return false
  // 并排的几张小图共用一行：同一串刻度重复几遍
  const again = values.findIndex((v, i) => i > 2 && v === values[0])
  return values.every((v, i) => !i || (again > 0 && i % again === 0 ? v === values[0] : Math.abs(v - values[i - 1] - step) < Math.abs(step) * 0.05))
}

/** 一格文字里夹着四个以上等距的数字，如「Effect on wages −0.2 −0.1 0.0 0.1」：竖轴被压成了一行 */
function hasTicks(cell: string): boolean {
  const runs = cell.replace(/[−–]/g, '-').match(/(?:(?<![\w.])-?\d*\.?\d+%?(?:\s+|$)){4,}/g) ?? []
  return runs.some((run) => {
    const values = run.trim().split(/\s+/)
    return values.some((_, i) => i + 4 <= values.length && isAxis(values.slice(i, i + 4)))
  })
}

export function looksLikeChart(blocks: string[], at: number): boolean {
  const block = blocks[at]
  if (!block.trimStart().startsWith('|') || REAL.test(block)) return false
  const before = blocks.slice(Math.max(0, at - 2), at)
  const after = blocks.slice(at + 1, at + 3)
  // 紧挨着「Table N」题注（且没有更近的图注）的，按真表格处理
  if (TABLE.test(before.at(-1) ?? '') || (TABLE.test(before[0] ?? '') && !FIGURE.test(before.at(-1) ?? '') && !before.at(-1)!.trimStart().startsWith('|')) || TABLE.test(block)) return false
  const rows = rowsOf(block)
  const cells = rows.flat()
  const filled = cells.filter(Boolean)
  if (!cells.length || !filled.length) return false
  const empty = 1 - filled.length / cells.length
  const near = [...before, ...after]
  if (filled.some(hasTicks)) return true
  // 图注旁边的「系数 [95% CI]」列表是森林图右侧的标注
  if (near.some((b) => FIGURE.test(b) || PANEL.test(b)) && rows.slice(0, 2).some((r) => r.some((c) => /\[95% C/.test(c)))) return true
  // 表身里单独一格「Date」「2021 2022 Date」：时间轴的轴名
  if (empty >= 0.3 && near.some((b) => FIGURE.test(b)) && rows.slice(1).some((r) => r.some((c) => AXIS_NAME.test(c)))) return true
  let score = empty >= 0.6 ? 2 : empty >= 0.4 ? 1 : 0
  if (near.some((b) => FIGURE.test(b) || IMAGE.test(b)) || FIGURE.test(block)) score++
  const columns = rows[0].map((_, c) => rows.map((r) => r[c] ?? ''))
  const across = rows.some(isAxis)
  const upright = columns.some(isAxis) || filled.some((c) => isAxis([c]))
  if (across || upright) score++
  // 横轴竖轴都在
  if (across && upright && empty >= 0.3) score++
  if (filled.some((c) => YEARS.test(c))) score++
  // 并排的几张小图：同样的轴标签反复出现
  if (filled.some((c) => /^(.{6,}?)\s+\1$/.test(c))) score++ // 两张小图同一个轴名连在一起
  const labels = filled.filter((c) => /\p{L}{3}/u.test(c))
  if (labels.length - new Set(labels).size >= 1 && empty >= 0.4) score++
  // 一个数字都没有，只有一两个轴名反复出现
  if (labels.length >= 8 && new Set(labels).size <= 2 && !filled.some((c) => /\d/.test(c))) return true
  return score >= 3
}

/** 全文里疑似图表残留的块（按原文文本）。 */
export function findCharts(blocks: string[]): Set<string> {
  const found = new Set(blocks.filter((_, i) => looksLikeChart(blocks, i)))
  // 大图拆出来的零头：紧挨着认出来的图，自己又大半是空的
  blocks.forEach((b, i) => {
    if (found.has(b) || !b.trimStart().startsWith('|') || REAL.test(b)) return
    const near = [blocks[i - 1], blocks[i + 1]].some((x) => x !== undefined && found.has(x))
    if (!near || [blocks[i - 1], blocks[i + 1]].some((x) => TABLE.test(x ?? ''))) return
    const cells = rowsOf(b).flat()
    if (cells.length <= 8 && cells.filter(Boolean).length <= cells.length * 0.7) found.add(b)
  })
  return found
}

const HEADING = /^#{1,6}\s/
/** 相邻的几块假表格多半是同一张图拆出来的：中间只隔着零碎短语时并在一起。 */
function groupCharts(blocks: string[], charts: Set<string>): number[][] {
  const groups: number[][] = []
  const loose = (b: string) => !HEADING.test(b) && !IMAGE.test(b) && !b.startsWith('|') && b.length < 60 && !/(?:Figure|Fig\.|Table|图|表)\s*\w?\d/i.test(b)
  blocks.forEach((b, i) => {
    if (!charts.has(b)) return
    const g = groups.at(-1)
    if (g && i - g.at(-1)! <= 6 && blocks.slice(g.at(-1)! + 1, i).every(loose)) g.push(i)
    else groups.push([i])
  })
  return groups
}

const CAPTIONED = /^[>*#\s]*(?:<[^>]+>\s*)*[>*#\s]*(?:Figure|Fig\.|图)\s*\w{0,2}\.?\d/i
const NOTES = /^[>*#\s]*(?:Notes?|Source|注|说明|资料来源)\s*[:：.]/i
/**
 * 旁边那张图片是不是同一张图。中间隔着图注或图下的说明、而且各有各的图注，就是两张图；
 * 只看远近会把一连几张图里的假表格当成重复文字漏掉。
 */
export function hasImageNear(blocks: string[], i: number): boolean {
  for (let k = Math.max(0, i - 4); k < Math.min(blocks.length, i + 5); k++) {
    if (k === i || !IMAGE.test(blocks[k])) continue
    const between = blocks.slice(Math.min(i, k) + 1, Math.max(i, k))
    const step = k < i ? -1 : 1
    const own = (from: number, dir: number) => [1, 2].some((n) => CAPTIONED.test(blocks[from + dir * n] ?? ''))
    if (!between.some((b) => CAPTIONED.test(b) || NOTES.test(b)) || !(own(k, step) || own(i, -step))) return true
  }
  return false
}

/** 还没有对应图片的假表格，按图分组；每组是几个段号。 */
export const fakeTables = (blocks: string[]): number[][] => groupCharts(blocks, findCharts(blocks)).filter((g) => !g.some((i) => hasImageNear(blocks, i)))
