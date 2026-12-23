/**
 * 表格逐格比对：一边是稿子，一边是只看原页截图独立抄下来的一份，再拿 PDF 文字层当第三方。
 * 只比对、只列不一致，谁对由 Agent 看原页定。
 */
import type { PdfRect } from '@shared/pdf-location'
import { splitParagraphs } from '@shared/paragraphs'
import { columnName, pipeGrid, shownLayout, type TableLayout } from '@shared/table-layout'
import type { ReviewQuestion } from '@shared/types'
import type { PageFinder } from './figures'
import { cellsOf, pageOf, placeRows } from './table-check'

export interface TableSpot { page: number; rect: PdfRect }
export interface Sheet { grid: string[][]; layout: TableLayout | null }
/** 一张表的全部依据 */
export interface TableEvidence {
  /** 开始核对时稿子里的样子，用来认出是哪张表 */
  grid: string[][]
  spots: TableSpot[]
  /** 独立抄录的一份；没抄成是 null */
  blind: Sheet | null
  /** 这几页的文字层 */
  text: string
}
export interface CellDiff { r: number; c: number; draft: string; seen: string; /** 文字层支持抄录的那一份 */ sure: boolean }

/** 只差写法、不差内容的都抹平：格式标记、空白、各种减号和星号。 */
export function normCell(s: string): string {
  let t = s.normalize('NFKC').replace(/<br\s*\/?>/gi, ' ').replace(/<[^>]+>/g, '').replace(/\\([*_%$&#|{}~^])/g, '$1')
  t = t.replace(/\*\*([^*]+)\*\*/g, '$1').replace(/^\*([^*]+)\*$/, '$1').replace(/__([^_]+)__/g, '$1')
  t = t.replace(/\\(?:text|mathrm|mathbf|mathit|operatorname)\b/g, '').replace(/\\times/g, '×').replace(/\\ast\b/g, '*').replace(/[$^_{}\\]/g, '')
  t = t.replace(/[−–—‒‐]/g, '-').replace(/[∗⁎＊]/g, '*').replace(/[;；\s]+/g, '').toLowerCase()
  return /\d/.test(t) ? t.replace(/(^|[^\d])0(?=\.\d)/g, '$1') : t.replace(/[^\p{L}\p{N}*]+/gu, '')
}

/** 表格在原页的哪几页、哪一块。跨页的表每页一块。找不准返回空。 */
export async function locateTable(block: string, finder: PageFinder): Promise<TableSpot[]> {
  const grid = pipeGrid(block)
  if (!grid) return []
  const best = await pageOf(cellsOf(block), finder)
  if (best === undefined) return []
  const placed = new Map<number, ReturnType<typeof placeRows>>()
  const rowsOn = async (n: number) => {
    const p = placeRows(grid, (await finder.page(n)).layout.runs)
    placed.set(n, p)
    return new Set(p.ys.flatMap((y, r) => (y === undefined ? [] : [r])))
  }
  const covered = await rowsOn(best)
  const pages = [best]
  // 前后页上还有这一页没有的行，才算跨页
  for (const step of [-1, 1])
    for (let n = best + step; n >= 1 && n <= finder.pages; n += step) {
      const more = [...(await rowsOn(n))].filter((r) => !covered.has(r))
      if (more.length < 2 || more.length < (grid.length - covered.size) * 0.3) break
      more.forEach((r) => covered.add(r))
      pages.push(n)
    }
  return pages.sort((a, b) => a - b).flatMap((page) => {
    const { ys, left, right } = placed.get(page)!
    const seen = ys.filter((y): y is number => y !== undefined)
    if (seen.length < 2 || right <= left) return []
    const [top, bottom] = [Math.max(0, Math.min(...seen) - 0.09), Math.min(1, Math.max(...seen) + 0.06)]
    // 表格占了大半页宽就截整宽，免得漏掉没对上的列
    const [x0, x1] = right - left > 0.5 ? [0.02, 0.98] : [Math.max(0, left - 0.05), Math.min(1, right + 0.05)]
    return [{ page, rect: { x: x0, y: top, w: x1 - x0, h: bottom - top } }]
  })
}

/** 抄录的回复 → 表格。分几页抄的接成一张，重复的表头去掉。 */
export function parseSheet(reply: string): Sheet | null {
  const tables = splitParagraphs(reply.replace(/^```\w*\s*$/gm, '')).filter((b) => b.trimStart().startsWith('|') && pipeGrid(b))
  if (!tables.length) return null
  const first = pipeGrid(tables[0])!
  const layout = shownLayout(tables[0])
  const head = first.slice(0, layout?.header ?? 1).map((r) => r.map(normCell).join('|'))
  const grid = [...first]
  for (const t of tables.slice(1)) {
    const rows = pipeGrid(t)!
    if (rows[0].length !== first[0].length) return { grid: first, layout }
    grid.push(...rows.filter((r, i) => !(i < head.length && head.includes(r.map(normCell).join('|')))))
  }
  return { grid, layout }
}

const alike = (a: string[], b: string[]) => {
  const [x, y] = [a.filter(Boolean), b.filter(Boolean)]
  if (!x.length || !y.length) return 0
  const left = [...y]
  let hit = 0
  for (const s of x) { const i = left.indexOf(s); if (i >= 0) (left.splice(i, 1), hit++) }
  return hit / Math.max(x.length, y.length)
}

/** 两张表的行按先后对齐：[稿子第几行, 抄录第几行]，单独一边有的另一边是 -1。 */
function pairUp(a: string[][], b: string[][]): [number, number][] {
  const score = a.map((r) => b.map((s) => { const v = alike(r, s); return v >= 0.3 ? v : 0 }))
  const best = Array.from({ length: a.length + 1 }, () => new Array<number>(b.length + 1).fill(0))
  for (let i = a.length - 1; i >= 0; i--) for (let j = b.length - 1; j >= 0; j--) best[i][j] = Math.max(best[i + 1][j], best[i][j + 1], score[i][j] ? score[i][j] + best[i + 1][j + 1] : 0)
  const out: [number, number][] = []
  let [i, j] = [0, 0]
  const loose: { a: number[]; b: number[] } = { a: [], b: [] }
  // 两个对上的行之间，两边剩下一样多的，按位置配对（整行都认错时也比得出来）
  const settle = () => {
    if (loose.a.length === loose.b.length) loose.a.forEach((x, k) => out.push([x, loose.b[k]]))
    else (loose.a.forEach((x) => out.push([x, -1])), loose.b.forEach((y) => out.push([-1, y])))
    loose.a = []
    loose.b = []
  }
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && score[i][j] && best[i][j] === score[i][j] + best[i + 1][j + 1]) (settle(), out.push([i++, j++]))
    else if (i < a.length && (j >= b.length || best[i][j] === best[i + 1][j])) loose.a.push(i++)
    else loose.b.push(j++)
  }
  settle()
  return out
}

/** 稿子里这张表和依据比：逐格不一致的，和结构上不一致的。 */
export function compareTable(block: string, evidence: TableEvidence): { cells: CellDiff[]; notes: string[] } {
  const grid = pipeGrid(block)
  const { blind } = evidence
  if (!grid || !blind) return { cells: [], notes: [] }
  const text = normCell(evidence.text)
  /** 太短的到处都有，说明不了什么 */
  const has = (s: string) => (s.length < 3 ? undefined : text.includes(s))
  const [a, b] = [grid.map((r) => r.map(normCell)), blind.grid.map((r) => r.map(normCell))]
  const [width, wide] = [grid[0].length, blind.grid[0].length]
  const notes: string[] = []
  const cells: CellDiff[] = []
  const show = (row: string[]) => row.filter(Boolean).join(' | ').slice(0, 120)
  if (width !== wide) notes.push(`稿子有 ${width} 列，抄录有 ${wide} 列`)
  for (const [r, s] of pairUp(a, b)) {
    if (r < 0) { if (b[s].some(Boolean)) notes.push(`抄录里有这一行，稿子里没有：${show(blind.grid[s])}`); continue }
    if (s < 0) { if (a[r].some(Boolean)) notes.push(`稿子第 ${r + 1} 行在抄录里找不到：${show(grid[r])}`); continue }
    if (width !== wide) {
      const left = [...a[r]]
      const extra = b[s].filter((x) => { const i = left.indexOf(x); if (i >= 0) left.splice(i, 1); return x && i < 0 })
      if (extra.length) notes.push(`稿子第 ${r + 1} 行和抄录对不上。稿子：${show(grid[r])}；抄录：${show(blind.grid[s])}`)
      continue
    }
    for (let c = 0; c < width; c++) {
      const [x, y] = [a[r][c], b[s][c]]
      if (x === y || y.includes('?') || y.includes('�')) continue
      const [mine, theirs] = [has(x), has(y)]
      if (mine && theirs === false) continue // 文字层支持稿子：是抄错了
      cells.push({ r, c, draft: grid[r][c], seen: blind.grid[s][c], sure: !!theirs && mine !== true })
    }
  }
  if (width === wide && a.length === b.length) {
    const [now, seen] = [shownLayout(block), blind.layout]
    if ((now?.header ?? 1) !== (seen?.header ?? 1)) notes.push(`稿子的表头是 ${now?.header ?? 1} 行，抄录是 ${seen?.header ?? 1} 行`)
    const names = (l: TableLayout | null) => new Set(l?.merges.map((m) => `${columnName(m.c)}${m.r + 1}:${columnName(m.c + m.cols - 1)}${m.r + m.rows}`))
    const [mine, theirs] = [names(now), names(seen)]
    const [less, more] = [[...theirs].filter((m) => !mine.has(m)), [...mine].filter((m) => !theirs.has(m))]
    if (less.length) notes.push(`抄录里合并了、稿子没合并：${less.join('、')}`)
    if (more.length) notes.push(`稿子合并了、抄录没合并：${more.join('、')}`)
  }
  return { cells, notes }
}

export function describeDiffs({ cells, notes }: ReturnType<typeof compareTable>): string[] {
  const quote = (s: string) => (s.trim() ? `「${s.trim().slice(0, 80)}」` : '空')
  return [...notes, ...cells.map((d) => `${columnName(d.c)}${d.r + 1}：稿子${quote(d.draft)}，抄录${quote(d.seen)}${d.sure ? '（PDF 文字层支持抄录）' : ''}`)].slice(0, 40)
}

/** 稿子改过之后，这份依据对应的是哪一段；认不出返回 -1。 */
export function findTable(blocks: string[], evidence: TableEvidence): number {
  const bag = (g: string[][]) => g.flat().map(normCell)
  const want = bag(evidence.grid)
  let best = { i: -1, score: 0.5 }
  blocks.forEach((b, i) => {
    const grid = b.trimStart().startsWith('|') ? pipeGrid(b) : null
    const score = grid ? alike(want, bag(grid)) : 0
    if (score > best.score) best = { i, score }
  })
  return best.i
}

/** 到最后仍和文字层对不上的格子，留给用户定。 */
export function tableQuestions(markdown: string, list: TableEvidence[]): ReviewQuestion[] {
  const blocks = splitParagraphs(markdown)
  return list.flatMap((e) => {
    const i = findTable(blocks, e)
    if (i < 0) return []
    return compareTable(blocks[i], e).cells.filter((d) => d.sure).map((d) => {
      const row = pipeGrid(blocks[i])![d.r]
      const where = d.draft.trim() || row.find((c) => c.trim())?.trim() || ''
      return { where, question: d.draft.trim() ? `稿子里是「${d.draft.trim().slice(0, 60)}」，原页上像是「${d.seen.trim().slice(0, 60)}」，请对照原页确认` : `这一行的 ${columnName(d.c)} 列是空的，原页上像是「${d.seen.trim().slice(0, 60)}」，请对照原页确认`, page: e.spots[0]?.page }
    }).filter((q) => q.where)
  })
}
