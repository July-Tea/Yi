import { splitParagraphs } from './paragraphs'
import { layoutOf, pipeGrid, rowCells } from './table-layout'
import type { ReviewQuestion } from './types'

/** 合并几批疑问：同一处只留一条。 */
export function mergeQuestions(...lists: ReviewQuestion[][]): ReviewQuestion[] {
  const seen = new Set<string>()
  const out: ReviewQuestion[] = []
  for (const q of lists.flat()) if (!seen.has(q.where)) (seen.add(q.where), out.push(q))
  return out
}

/** 只差写法、不差内容的都抹平：格式标记、空白、各种减号和星号。 */
export function normCell(s: string): string {
  let t = s.normalize('NFKC').replace(/<br\s*\/?>/gi, ' ').replace(/<[^>]+>/g, '').replace(/\\([*_%$&#|{}~^])/g, '$1')
  t = t.replace(/\*\*([^*]+)\*\*/g, '$1').replace(/^\*([^*]+)\*$/, '$1').replace(/__([^_]+)__/g, '$1')
  t = t.replace(/\\(?:text|mathrm|mathbf|mathit|operatorname)\b/g, '').replace(/\\times/g, '×').replace(/\\ast\b/g, '*').replace(/[$^_{}\\]/g, '')
  t = t.replace(/[−–—‒‐]/g, '-').replace(/[∗⁎＊]/g, '*').replace(/[;；\s]+/g, '').toLowerCase()
  return /\d/.test(t) ? t.replace(/(^|[^\d])0(?=\.\d)/g, '$1') : t.replace(/[^\p{L}\p{N}*]+/gu, '')
}

/* ── 表格里的疑问：稿子和原页各是什么 ── */

const LONG = 60
const cut = (s: string) => s.trim().slice(0, LONG)
export const sayCell = (draft: string, seen: string) => `稿子里是「${cut(draft)}」，原页上像是「${cut(seen)}」，请对照原页确认`
export const sayEmpty = (column: string, seen: string) => `这一行的 ${column} 列是空的，原页上像是「${cut(seen)}」，请对照原页确认`

/** 两种读法；draft 为空表示稿子里那一格空着（在 column 列）。不是这类疑问返回 null */
export function readingOf(q: ReviewQuestion): { draft: string; seen: string; column?: string } | null {
  const cell = /^稿子里是「([\s\S]*)」，原页上像?是「([\s\S]*)」，请对照原页确认$/.exec(q.question)
  if (cell) return { draft: cell[1], seen: cell[2] }
  const empty = /^这一行的 ([A-Z]+) 列是空的，原页上像是「([\s\S]*)」，请对照原页确认$/.exec(q.question)
  return empty && { draft: '', seen: empty[2], column: empty[1] }
}

/** 只是换行、斜体这类写法不同，内容一样 */
export const sameReading = (a: string, b: string) => {
  const plain = (s: string) => s.split(/<br\s*\/?>|[;；]/i).map(normCell).join('')
  return plain(a) === plain(b)
}

/** 给人看的样子：去掉排版标记，星号照留 */
export const plainReading = (s: string) => s.replace(/<br\s*\/?>|;\s/gi, ' ').replace(/<[^>]+>/g, '').replace(/(\*{1,3})([^*]*\p{L}[^*]*)\1/gu, '$2').replace(/\s+/g, ' ').trim()

/** 稿子里全部的格子：在哪张表、哪一行、哪一列 */
function allCells(markdown: string) {
  return splitParagraphs(markdown).flatMap((block) => (!block.trimStart().startsWith('|') || !pipeGrid(block) ? [] : block.split('\n').flatMap((line) => {
    const cells = line.includes('|') ? rowCells(line) : []
    return cells.map((cell, c) => ({ name: cut(cell), block, line, cells, c }))
  })))
}

/** 稿子改过之后仍要问的：那一格已经不是原来的写法、或者空着的已经补上，就不用再问。别的疑问照留 */
export function openQuestions(markdown: string, list: ReviewQuestion[]): ReviewQuestion[] {
  let all: ReturnType<typeof allCells> | undefined
  return list.filter((q) => {
    const reading = readingOf(q)
    if (!reading) return true
    if (reading.draft && sameReading(reading.draft, reading.seen)) return false
    const at = (all ??= allCells(markdown)).filter((x) => x.name === q.where)
    return at.length > 0 && !(reading.column && at.some(({ cells }) => cells.some((cell) => cell && sameReading(cell, reading.seen))))
  })
}

/** 照原页的读法改好的稿子。说不准是哪一格、原文太长被截断过的，返回 null */
export function takeReading(markdown: string, q: ReviewQuestion): string | null {
  const reading = readingOf(q)
  const at = reading ? allCells(markdown).filter((x) => x.name === q.where) : []
  if (!reading || at.length !== 1 || reading.seen.length >= LONG || /[|\n]/.test(reading.seen)) return null
  const { block, line, cells } = at[0]
  let { c } = at[0]
  const old = cells[c]
  let next: string
  if (reading.column) {
    if (layoutOf(block)?.merges.length) return null // 空着可能是因为被合并的格子盖住
    c = [...reading.column].reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0) - 1
    if (cells[c] !== '') return null
    next = reading.seen
  } else if (old === reading.draft) next = old.includes(';') ? reading.seen : reading.seen.replace(/;\s*/g, '<br>')
  else if (old.split(reading.draft).length === 2) next = old.replace(reading.draft, () => reading.seen)
  else return null
  const parts = line.split(/(?<!\\)\|/)
  parts[c + (line.trimStart().startsWith('|') ? 1 : 0)] = ` ${next} `
  if (markdown.split(block).length !== 2 || block.split(line).length !== 2) return null
  return markdown.replace(block, () => block.replace(line, () => parts.join('|')))
}
