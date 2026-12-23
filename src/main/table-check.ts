/**
 * 表格逐格对照原页的文字层：稿子里的数字或词原页上没有，而原页恰好有个只差一点、表里又没有的，多半是提取时认错了。
 * 不调用模型，也不改稿子，只留下疑问给用户确认。原页没有文字层、或找不准是哪一页时不判断。
 */
import type { ReviewQuestion } from '@shared/types'
import { splitParagraphs } from '@shared/paragraphs'
import { pipeGrid, rowCells, setLooks, shownLayout, stripLayout } from '@shared/table-layout'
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

const cellsOf = (block: string) => stripLayout(block).split('\n').filter((l) => l.trimStart().startsWith('|') && !/^[\s|:-]+$/.test(l)).flatMap(rowCells).filter((c) => c && !/[$\\]/.test(c))

type Vertical = { x: number; y0: number; y1: number }
/** 照原页记下表格的样子。表头是粗体的记 head=bold；画了竖线的：左右有外框的是 lines=grid，只有列间竖线的是 lines=cols。竖线要贯穿整张表才算。 */
export async function markLooks(markdown: string, finder: PageFinder, page: { verticals: (n: number) => Promise<Vertical[]>; bold: (n: number) => Promise<string[]> }): Promise<{ markdown: string; marked: number }> {
  const drawn = new Map<number, Promise<[Vertical[], string]>>()
  let marked = 0
  const blocks = splitParagraphs(markdown)
  for (const [i, block] of blocks.entries()) {
    if (!block.trimStart().startsWith('|') || looksLikeChart(blocks, i)) continue
    const cells = cellsOf(block)
    let [best] = await finder.rank(cells.map(plainCell).join(' '))
    // 跨好几页的长表，哪一页都只有一部分：拿中间一小截去找
    if (cells.length > 40 && !(best?.score >= 0.6)) [best] = await finder.rank(cells.slice(cells.length >> 1, (cells.length >> 1) + 12).map(plainCell).join(' '))
    if (!best || best.score < 0.6) continue
    const table = squash(cells.map(plainCell).join(' '))
    const runs = (await finder.page(best.page)).layout.runs.filter((r) => squash(r.text).length > 2 && table.includes(squash(r.text)))
    if (runs.length < 4) continue
    const [top, bottom] = [Math.min(...runs.map((r) => r.y)), Math.max(...runs.map((r) => r.y + r.h))]
    const [left, right] = [Math.min(...runs.map((r) => r.x)), Math.max(...runs.map((r) => r.x + r.w))]
    let lines = drawn.get(best.page)
    if (!lines) drawn.set(best.page, (lines = Promise.all([page.verticals(best.page), page.bold(best.page).then((t) => squash(t.join('')))])))
    const columns: { x: number; long: number }[] = []
    const [found, heavy] = await lines
    for (const l of [...found].sort((a, b) => a.x - b.x)) {
      const long = Math.min(bottom, l.y1) - Math.max(top, l.y0)
      if (long <= 0) continue
      const last = columns.at(-1)
      if (last && l.x - last.x < 0.0015) last.long = Math.max(last.long, long) // 线有一两个像素粗
      else if (last && l.x - last.x < 0.004) last.long += long // 被横线截成几段、错开一点
      else columns.push({ x: l.x, long })
    }
    const width = rowCells(block.trim().split('\n')[0]).length
    const whole = columns.filter((c) => c.long >= (bottom - top) * 0.7)
    const ruled = whole.filter((c) => c.x > left && c.x < right).length >= Math.max(1, Math.ceil((width - 1) * 0.6))
    const framed = whole.some((c) => c.x <= left && left - c.x < 0.06) && whole.some((c) => c.x >= right && c.x - right < 0.25)
    const now = shownLayout(block)
    const names = (pipeGrid(block) ?? []).slice(0, now?.header ?? 1).flat().flatMap((c) => c.split(' / ')).filter((c) => !/[$\\]/.test(c)).map((c) => squash(plainCell(c))).filter((c) => c.length > 1)
    const bold = names.length > 0 && names.filter((c) => heavy.includes(c)).length >= names.length * 0.8
    // 已经写明的不改，用户可能自己调过
    const looks = { ...(ruled && !now?.lines && { lines: framed ? ('grid' as const) : ('cols' as const) }), ...(bold && !now?.bold && { bold }) }
    if (!Object.keys(looks).length) continue
    const next = setLooks(block, looks)
    const at = markdown.indexOf(block)
    if (at < 0 || next === block) continue
    markdown = markdown.slice(0, at) + next + markdown.slice(at + block.length)
    marked++
  }
  return { markdown, marked }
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
