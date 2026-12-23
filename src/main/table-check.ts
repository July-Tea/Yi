/**
 * 表格逐格对照原页的文字层：稿子里的数字或词原页上没有，而原页恰好有个只差一点、表里又没有的，多半是提取时认错了。
 * 不调用模型，也不改稿子，只留下疑问给用户确认。原页没有文字层、或找不准是哪一页时不判断。
 */
import type { ReviewQuestion } from '@shared/types'
import { splitParagraphs } from '@shared/paragraphs'
import { inferLayout, layoutProblems, pipeGrid, rowCells, setLooks, shownLayout, stripLayout } from '@shared/table-layout'
import type { PageLines, PdfRun } from '@shared/pdf-location'
import { looksLikeChart } from '@shared/charts'
import type { PageFinder } from './figures'

const MAX = 12
const squash = (s: string) => s.normalize('NFKC').replace(/[−–‒]/g, '-').replace(/\s+/g, '').toLowerCase()
const NUMBER = /\d[\d,]*\.\d+|\.\d+/g
const WORD = /\p{Script=Latin}{7,}/gu
const plainCell = (s: string) => s.normalize('NFKC').replace(/<[^>]+>/g, ' ').replace(/[*_]/g, '')
/** 「.05」和「0.05」是同一个数 */
const bare = (n: string) => n.replace(/,/g, '').replace(/^0(?=\.)/, '')

const lower = (w: string) => w.toLowerCase()

/** 只多一个、少一个或错一个字符 */
function oneOff(a: string, b: string): boolean {
  if (a === b || Math.abs(a.length - b.length) > 1) return false
  let i = 0
  while (i < a.length && a[i] === b[i]) i++
  let j = 0
  while (j < Math.min(a.length, b.length) - i && a[a.length - 1 - j] === b[b.length - 1 - j]) j++
  return Math.max(a.length, b.length) - i - j <= 1
}
/** 开头大半相同、长短差不多的词 */
const alike = (a: string, b: string) => {
  let i = 0
  while (i < a.length && a[i] === b[i]) i++
  return oneOff(a, b) || (i >= 7 && i >= a.length * 0.6 && Math.abs(a.length - b.length) <= 1)
}

export const cellsOf = (block: string) => stripLayout(block).split('\n').filter((l) => l.trimStart().startsWith('|') && !/^[\s|:-]+$/.test(l)).flatMap(rowCells).filter((c) => c && !/[$\\]/.test(c))

/** 从原页上量表格要用的两样：画的线、粗体字。每页只量一次。 */
export interface PageLooks { lines: (n: number) => Promise<PageLines>; bold: (n: number) => Promise<string[]> }
export function pageLooks(src: PageLooks): PageLooks {
  const once = <T>(get: (n: number) => Promise<T>) => {
    const kept = new Map<number, Promise<T>>()
    return (n: number) => kept.get(n) ?? kept.set(n, get(n)).get(n)!
  }
  return { lines: once((n) => src.lines(n)), bold: once((n) => src.bold(n)) }
}

/** 一张表在原页的第几页；找不准返回 undefined */
export async function pageOf(cells: string[], finder: PageFinder): Promise<number | undefined> {
  let [best] = await finder.rank(cells.map(plainCell).join(' '))
  // 跨好几页的长表，哪一页都只有一部分：拿中间一小截去找
  if (cells.length > 40 && !(best?.score >= 0.6)) [best] = await finder.rank(cells.slice(cells.length >> 1, (cells.length >> 1) + 12).map(plainCell).join(' '))
  return best?.score >= 0.6 ? best.page : undefined
}

/**
 * 表格各行在原页上的高度（行中线）和整张表的左右边界。按先后顺序整体对齐，内容重复的行不会错位；
 * 没对上的行是 undefined。
 */
export function placeRows(grid: string[][], runs: PdfRun[]): { ys: (number | undefined)[]; left: number; right: number } {
  const lines: { y: number; h: number; runs: PdfRun[]; text: string }[] = []
  for (const r of [...runs].sort((a, b) => a.y + a.h / 2 - b.y - b.h / 2)) {
    const [y, last] = [r.y + r.h / 2, lines.at(-1)]
    if (last && y - last.y < last.h * 0.5) last.runs.push(r)
    else lines.push({ y, h: r.h, runs: [r], text: '' })
  }
  for (const l of lines) l.text = squash(l.runs.sort((a, b) => a.x - b.x).map((r) => r.text).join(''))
  // 「系数; (标准误)」在原页上占两行，认上面那一行
  const rows = grid.map((row) => row.filter((c) => c && !/[$\\]/.test(c)).map((c) => squash(plainCell(c).split(/[;；]\s*/)[0])).filter(Boolean))
  const score = rows.map((cells) => lines.map(({ text }) => {
    const hit = cells.filter((c) => text.includes(c))
    return hit.length && hit.length >= cells.length * 0.5 ? hit.join('').length : 0
  }))
  const best = Array.from({ length: rows.length + 1 }, () => new Array<number>(lines.length + 1).fill(0))
  for (let i = rows.length - 1; i >= 0; i--)
    for (let j = lines.length - 1; j >= 0; j--) best[i][j] = Math.max(best[i + 1][j], best[i][j + 1], score[i][j] ? score[i][j] + best[i + 1][j + 1] : 0)
  const ys: (number | undefined)[] = rows.map(() => undefined)
  let [left, right] = [1, 0]
  for (let i = 0, j = 0; i < rows.length && j < lines.length; ) {
    if (score[i][j] && best[i][j] === score[i][j] + best[i + 1][j + 1]) {
      ys[i] = lines[j].y
      for (const r of lines[j].runs) {
        const t = squash(r.text)
        if (rows[i].some((c) => c === t || (t.length >= 4 && c.includes(t)) || (c.length >= 4 && t.includes(c)))) [left, right] = [Math.min(left, r.x), Math.max(right, r.x + r.w)]
      }
      i++, j++
    } else if (best[i][j] === best[i + 1][j]) i++
    else j++
  }
  return { ys, left, right }
}

/** 同一高度上的几截横线合起来，盖住 left–right 的八成以上才算贯穿整张表。返回这些线的高度。 */
function fullRules(across: PageLines['across'], left: number, right: number): number[] {
  const out: number[] = []
  const sorted = [...across].sort((a, b) => a.y - b.y)
  for (let i = 0; i < sorted.length; ) {
    let k = i + 1
    while (k < sorted.length && sorted[k].y - sorted[k - 1].y < 0.0015) k++ // 线有一两个像素粗
    let [covered, end] = [0, left]
    for (const l of sorted.slice(i, k).sort((a, b) => a.x0 - b.x0)) {
      const [from, to] = [Math.max(l.x0, end), Math.min(l.x1, right)]
      if (to > from) (covered += to - from), (end = to)
    }
    if (right > left && covered >= (right - left) * 0.8) out.push((sorted[i].y + sorted[k - 1].y) / 2)
    i = k
  }
  return out
}

/**
 * 照原页记下表格的样子，以原页量出来的为准，稿子里写得不一样的改过来：
 * 表头是粗体的记 head=bold；竖线贯穿整张表的，左右有外框记 lines=grid，只有列间竖线记 lines=cols；正文里贯穿的横线记 rules=…。
 * 量不出来的（扫描件、浅色的线、对不上的行）不当作「没有」，保持稿子里的写法。
 */
export async function markLooks(markdown: string, finder: PageFinder, looks: PageLooks): Promise<{ markdown: string; marked: number }> {
  let marked = 0
  const blocks = splitParagraphs(markdown)
  for (const [i, block] of blocks.entries()) {
    if (!block.trimStart().startsWith('|') || looksLikeChart(blocks, i)) continue
    const cells = cellsOf(block)
    const n = await pageOf(cells, finder)
    const grid = pipeGrid(block)
    if (n === undefined || !grid) continue
    const table = squash(cells.map(plainCell).join(' '))
    const all = (await finder.page(n)).layout.runs
    const runs = all.filter((r) => squash(r.text).length > 2 && table.includes(squash(r.text)))
    if (runs.length < 4) continue
    const [top, bottom] = [Math.min(...runs.map((r) => r.y)), Math.max(...runs.map((r) => r.y + r.h))]
    const [left, right] = [Math.min(...runs.map((r) => r.x)), Math.max(...runs.map((r) => r.x + r.w))]
    const [{ down, across }, heavy] = await Promise.all([looks.lines(n), looks.bold(n).then((t) => squash(t.join('')))])
    const now = shownLayout(block)
    const header = Math.max(now?.header ?? 1, inferLayout(grid)?.header ?? 1)

    // 横线：上下两行都在原页上找到了，才判断它们之间有没有线
    const place = placeRows(grid, all)
    const seen = place.ys.filter((y) => y !== undefined)
    const full = fullRules(across, place.left, place.right)
    // 这张表上至少量到了一条横线，「没量到」才说明真的没有
    const drawn = seen.length > 1 && full.some((y) => y > seen[0]! - 0.04 && y < seen.at(-1)! + 0.04)
    const had = new Set(now?.rules ?? [])
    const rules: number[] = []
    let known = 0
    let ruledRows = 0
    for (let r = header + 1; r < grid.length; r++) {
      const [a, b] = [place.ys[r - 1], place.ys[r]]
      const sure = drawn && a !== undefined && b !== undefined
      const on = sure ? full.some((y) => y > a && y < b) : had.has(r)
      if (sure) known++, (ruledRows += Number(on))
      if (on) rules.push(r)
    }

    const columns: { x: number; long: number }[] = []
    for (const l of [...down].sort((a, b) => a.x - b.x)) {
      const long = Math.min(bottom, l.y1) - Math.max(top, l.y0)
      if (long <= 0) continue
      const last = columns.at(-1)
      if (last && l.x - last.x < 0.0015) last.long = Math.max(last.long, long) // 线有一两个像素粗
      else if (last && l.x - last.x < 0.004) last.long += long // 被横线截成几段、错开一点
      else columns.push({ x: l.x, long })
    }
    const width = grid[0].length
    const whole = columns.filter((c) => c.long >= (bottom - top) * 0.7)
    const ruled = whole.filter((c) => c.x > left && c.x < right).length >= Math.max(1, Math.ceil((width - 1) * 0.6))
    const framed = whole.some((c) => c.x <= left && left - c.x < 0.06) && whole.some((c) => c.x >= right && c.x - right < 0.25)
    const bare = drawn && !columns.some((c) => c.long >= (bottom - top) * 0.3 && c.x > left - 0.06 && c.x < right + 0.06)
    // 有外框和竖线，行与行之间却大多没有横线：不是完整网格
    const sparse = known >= 3 && ruledRows < known * 0.5
    const lines = ruled ? (framed && !sparse ? 'grid' : 'cols') : bare ? undefined : now?.lines

    const names = grid.slice(0, header).flat().flatMap((c) => c.split(' / ')).filter((c) => !/[$\\]/.test(c)).map((c) => squash(plainCell(c))).filter((c) => c.length > 1)
    const thick = names.filter((c) => heavy.includes(c)).length
    const text = squash(all.map((r) => r.text).join(''))
    const legible = names.length > 0 && names.filter((c) => text.includes(c)).length >= names.length * 0.8
    // 这一页认得出粗体，表头的字也都找得到，却一个都不是粗体，才算不加粗
    const bold = names.length > 0 && thick >= names.length * 0.8 ? true : legible && heavy && !thick ? false : !!now?.bold

    const next = { lines: lines ?? null, bold, rules: lines === 'grid' ? [] : rules }
    if (lines === now?.lines && bold === !!now?.bold && next.rules.join() === (now?.rules ?? []).join()) continue
    const out = setLooks(block, next)
    const at = markdown.indexOf(block)
    if (at < 0 || out === block) continue
    markdown = markdown.slice(0, at) + out + markdown.slice(at + block.length)
    marked++
  }
  return { markdown, marked }
}

/** 交给终审的表格清单：每张表在第几页、现在排成什么样、哪里写错了。逐张对照，免得漏看。 */
export async function describeTables(markdown: string, finder: PageFinder): Promise<string> {
  const out: string[] = []
  const blocks = splitParagraphs(markdown)
  for (const [i, block] of blocks.entries()) {
    const grid = block.trimStart().startsWith('|') ? pipeGrid(block) : null
    if (!grid || looksLikeChart(blocks, i)) continue
    const page = await pageOf(cellsOf(block), finder)
    const near = [blocks[i - 1], blocks[i + 1]].find((b) => b && /^[>*_#\s]*(?:Table|表)\s*[A-Z]?\.?\d/i.test(b))
    const name = (near ?? grid[0].filter(Boolean).join(' | ')).replace(/^[>*_#\s]+/, '').split('\n')[0].replace(/[*_]+/g, '').slice(0, 50)
    const layout = shownLayout(block)
    const looks = [
      `${grid.length} 行 ${grid[0].length} 列`, `表头 ${layout?.header ?? 1} 行`, `合并 ${layout?.merges.length ?? 0} 处`,
      layout?.lines === 'grid' ? '完整网格' : layout?.lines === 'cols' ? '列间竖线' : '三线表',
      ...(layout?.rules?.length ? [`正文横线在第 ${layout.rules.join('、')} 行下`] : []), ...(layout?.bold ? ['表头粗体'] : [])
    ]
    const wrong = layoutProblems(block)
    out.push(`- ${page ? `第 ${page} 页` : '页码待查'}「${name}」：${looks.join('，')}${wrong.length ? `。写错的地方：${wrong.join('；')}` : ''}`)
  }
  return out.length ? `\n\n全文有 ${out.length} 张表格，下面是稿子里现在的排法，前面已经逐张对照过原页。写着有错的，或看着和上下文对不上的，打开那一页改好：\n${out.join('\n')}` : ''
}

export async function checkTables(markdown: string, finder: PageFinder): Promise<ReviewQuestion[]> {
  const out: ReviewQuestion[] = []
  for (const block of splitParagraphs(markdown)) {
    if (out.length >= MAX) break
    if (!block.trimStart().startsWith('|')) continue
    const cells = cellsOf(block)
    const [best] = await finder.rank(cells.map(plainCell).join(' '))
    if (!best || best.score < 0.6) continue
    // 表格可能跨页
    const texts: string[] = []
    for (const n of [best.page - 1, best.page, best.page + 1]) if (n >= 1 && n <= finder.pages) texts.push((await finder.page(n)).layout.runs.map((r) => r.text).join(' ').normalize('NFKC'))
    const page = texts.join(' ')
    const solid = squash(page)
    const here = (await finder.page(best.page)).layout.runs.map((r) => r.text).join(' ').normalize('NFKC')
    const table = squash(cells.map(plainCell).join(' '))
    const seen = new Set<string>()
    const look = (cell: string, shown: string, options: string[], key: (s: string) => string, same: (a: string, b: string) => boolean) => {
      const found = key(shown)
      if (seen.has(found) || out.length >= MAX) return
      seen.add(found)
      const near = [...new Map(options.map((o) => [key(o), o]))].filter(([k]) => same(found, k) && !table.includes(k)).map(([, o]) => o)
      if (near.length === 1) out.push({ where: cell.slice(0, 60).trim(), question: `稿子里是「${shown}」，原页上是「${near[0]}」，请对照原页确认`, page: best.page, from: 'clean' })
    }
    const numbers = here.match(NUMBER) ?? []
    const names = here.match(WORD) ?? []
    for (const cell of cells) {
      const text = plainCell(cell)
      for (const n of text.match(NUMBER) ?? []) if (n.replace(/\D/g, '').length >= 3 && !solid.replace(/,/g, '').includes(bare(n))) look(cell, n, numbers, bare, oneOff)
      for (const w of text.match(WORD) ?? []) if (!solid.replace(/-/g, '').includes(w.toLowerCase())) look(cell, w, names, lower, alike)
    }
  }
  return out
}
