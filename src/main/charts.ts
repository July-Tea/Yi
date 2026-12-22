/**
 * 认出「图表被抽取成的假表格」：坐标刻度、图例、节点词散落在大量空单元格里。
 * 只下「疑似」判断，不删任何东西；宁可漏认，也不把真表格当成图表。
 */
const SEP = /^[\s|:-]+$/
const IMAGE = /!\[[^\]]*\]\([^)\s]+\)/
const FIGURE = /(?:^|\n)[>*#\s]*(?:Figure|Fig\.|图)\s*\w{0,2}\.?\d/i
const TABLE = /(?:^|\n)[>*#\s]*(?:Table|表)\s*\w{0,2}\.?\d/i
/** 只有真表格才有的痕迹：回归表的列号、显著性星号、括号里的标准误、样本量与拟合度 */
const REAL = /\|\s*\(1\)\s*\|[\s\S]*\(2\)|\d\s*(?:<sup>)?\\?\*|\|\s*\(\s*-?\d*\.\d+\s*\)\s*\||\|\s*(?:<b>)?(?:Observations|Adj(?:usted|\.)? R|R-?\s?squared|R\s?(?:<sup>)?2|N\s*\||样本量|观测值|控制变量)/i
const YEARS = /\b(?:19|20)\d\d\s+(?:19|20)\d\d\b/

const rowsOf = (block: string) =>
  block.split('\n').filter((l) => !(SEP.test(l) && l.includes('-'))).map((l) => l.trim().replace(/^\||\|$/g, '').split(/(?<!\\)\|/).map((c) => c.trim()))

/** 一行或一列里的数字间距相等（≥3 个）：坐标轴刻度 */
function isAxis(cells: string[]): boolean {
  const n = cells.flatMap((c) => c.split(/\s+/)).filter(Boolean).map((c) => c.replace(/[−–]/g, '-').replace(/,/g, '').replace(/%$/, ''))
  const values = n.filter((c) => /^-?\d*\.?\d+$/.test(c)).map(Number)
  if (values.length < 3 || values.length < n.length * 0.6) return false
  const step = values[1] - values[0]
  return step !== 0 && values.every((v, i) => !i || Math.abs(v - values[i - 1] - step) < Math.abs(step) * 0.05)
}

export function looksLikeChart(blocks: string[], at: number): boolean {
  const block = blocks[at]
  if (!block.trimStart().startsWith('|') || REAL.test(block)) return false
  const before = blocks.slice(Math.max(0, at - 2), at)
  const after = blocks.slice(at + 1, at + 3)
  // 紧挨着「Table N」题注（且没有更近的图注）的，按真表格处理
  if (TABLE.test(before.at(-1) ?? '') || (TABLE.test(before[0] ?? '') && !FIGURE.test(before.at(-1) ?? '')) || TABLE.test(block)) return false
  const rows = rowsOf(block)
  const cells = rows.flat()
  const filled = cells.filter(Boolean)
  if (!cells.length || !filled.length) return false
  const empty = 1 - filled.length / cells.length
  const near = [...before, ...after]
  let score = empty >= 0.6 ? 2 : empty >= 0.4 ? 1 : 0
  if (near.some((b) => FIGURE.test(b) || IMAGE.test(b)) || FIGURE.test(block)) score++
  const columns = rows[0].map((_, c) => rows.map((r) => r[c] ?? ''))
  if (rows.some(isAxis) || columns.some(isAxis) || filled.some((c) => isAxis([c]))) score++
  if (filled.some((c) => YEARS.test(c))) score++
  // 并排的几张小图：同样的轴标签反复出现
  const labels = filled.filter((c) => /\p{L}{3}/u.test(c))
  if (labels.length - new Set(labels).size >= 1 && empty >= 0.4) score++
  return score >= 3
}

/** 全文里疑似图表残留的块（按原文文本）。 */
export const findCharts = (blocks: string[]) => new Set(blocks.filter((_, i) => looksLikeChart(blocks, i)))
