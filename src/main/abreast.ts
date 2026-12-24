/**
 * 复核前先看一遍：稿子里上下排着的图和表，哪些在 PDF 原页上是左右并排的。不调用模型，只给线索，由复核对照原页确认。
 *  - 几张图共用一条图注：把原页那块图的宽高比，和各种排法算出来的比一比，看像哪一种；
 *  - 各有题注的图或表：题注在同一页、同一高度。双栏期刊里左右两栏各放各的，不算并排。
 */
import type { PdfTextPage } from '@shared/pdf-location'
import { captionOf } from '@shared/captions'
import { groupAt, isImage, markerOf, unitOf } from '@shared/columns'
import { figureAbove, isTwoColumn, linesOf, type PageFinder } from './figures'

export interface Abreast { page: number; /** 每一栏是哪一段（图片路径或表的开头） */ columns: string[] }
export interface PageShots {
  /** 图片文件的宽高比 */
  ratio(path: string): Promise<number | null>
  /** 原页上这一块（四周空白裁掉后）的宽高比 */
  region(page: number, rect: { x: number; y: number; w: number; h: number }): Promise<number | null>
}

const pathOf = (b: string) => /!\[[^\]]*\]\(([^)\s]+)/.exec(b)?.[1] ?? ''
const isTable = (b: string) => /^\s*(?:\||<table\b)/i.test(b)

/** PNG、JPEG 的宽高比，只看文件头。 */
export function ratioOf(data: Buffer): number | null {
  if (data.length > 24 && data.readUInt32BE(0) === 0x89504e47) return data.readUInt32BE(16) / data.readUInt32BE(20) || null
  if (data.length > 4 && data[0] === 0xff && data[1] === 0xd8) {
    for (let i = 2; i + 9 < data.length; ) {
      if (data[i] !== 0xff) return null
      const kind = data[i + 1]
      if (kind >= 0xc0 && kind <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(kind)) return data.readUInt16BE(i + 7) / data.readUInt16BE(i + 5) || null
      i += kind === 0xff ? 1 : 2 + data.readUInt16BE(i + 2)
    }
  }
  return null
}

/** n 张图分成几行的所有分法，每行最多四张。 */
function splits(n: number): number[][] {
  if (!n) return [[]]
  return [1, 2, 3, 4].filter((k) => k <= n).flatMap((k) => splits(n - k).map((rest) => [k, ...rest]))
}

/** 哪种分行最像原页：每行拉到一样宽时，整块的宽高比应当对得上。和上下排分不出来时返回 null。 */
export function bestRows(ratios: number[], region: number): number[] | null {
  const score = (rows: number[]) => {
    let at = 0
    let height = 0
    for (const k of rows) { height += 1 / ratios.slice(at, at + k).reduce((a, b) => a + b, 0); at += k }
    return Math.abs(Math.log(1 / height / region))
  }
  const ranked = splits(ratios.length).map((rows) => ({ rows, off: score(rows) })).sort((a, b) => a.off - b.off || a.rows.length - b.rows.length)
  const stacked = score(ratios.map(() => 1))
  const best = ranked[0]
  return best.off < 0.3 && stacked - best.off > 0.25 && best.rows.some((k) => k > 1) ? best.rows : null
}

/** 题注这一行在哪；同一页有几处像的就不算。 */
function captionLine(layout: PdfTextPage, caption: string) {
  const squash = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '')
  const want = squash(caption.replace(/^[>*_#\s]+/, '')).slice(0, 24)
  const hits = want.length < 6 ? [] : linesOf(layout).filter((l) => { const t = squash(l.text); return t.length >= 6 && (t.startsWith(want) || want.startsWith(t)) })
  return hits.length === 1 ? hits[0] : null
}

export async function findAbreast(blocks: string[], finder: PageFinder, shots: PageShots): Promise<Abreast[]> {
  const out: Abreast[] = []
  const free = (i: number) => blocks[i] !== undefined && !markerOf(blocks[i]) && !groupAt(blocks, i)
  // ── 共用一条图注的几张图 ──
  for (let i = 0; i < blocks.length; i++) {
    if (!free(i) || !isImage(blocks[i])) continue
    let end = i
    while (free(end + 1) && isImage(blocks[end + 1])) end++
    const run = blocks.slice(i, end + 1)
    if (run.length > 1 && run.length <= 12 && free(end + 1)) {
      const caption = await finder.caption(blocks[end + 1])
      const rect = caption && figureAbove((await finder.page(caption.page)).layout, caption.y)
      if (caption && rect) {
        const [region, ...ratios] = await Promise.all([shots.region(caption.page, rect), ...run.map((b) => shots.ratio(pathOf(b)))])
        const rows = region && ratios.every((r) => r) ? bestRows(ratios as number[], region) : null
        let at = 0
        for (const k of rows ?? []) { if (k > 1) out.push({ page: caption.page, columns: run.slice(at, at + k).map(pathOf) }); at += k }
      }
    }
    i = end
  }
  // ── 各有题注、挨在一起的图和表 ──
  const units: { rows: number[]; body: number; caption: number }[] = []
  for (let i = 0; i < blocks.length; i++) {
    if (!free(i) || !(isImage(blocks[i]) || isTable(blocks[i]))) continue
    const rows = unitOf(blocks, i)
    const caption = rows.find((k) => k !== i && (captionOf(blocks[k])?.kind === 'caption' || /^[>*_#\s]*(?:Figure|Fig|Table|图|表)/i.test(blocks[k])))
    if (caption !== undefined) units.push({ rows, body: i, caption })
  }
  const spot = async (u: (typeof units)[number]) => {
    const pages = isImage(blocks[u.body]) ? [(await finder.caption(blocks[u.caption]))?.page] : (await finder.rank(blocks[u.body])).filter((x) => x.score >= 0.5).slice(0, 3).map((x) => x.page)
    for (const page of pages) {
      if (page === undefined) continue
      const { layout } = await finder.page(page)
      const line = captionLine(layout, blocks[u.caption])
      if (line) return { page, line, layout }
    }
    return null
  }
  for (let i = 0; i < units.length; i++) {
    const row = [units[i]]
    let first: Awaited<ReturnType<typeof spot>> | undefined
    while (row.length < 4 && units[i + 1] && units[i + 1].rows[0] === row.at(-1)!.rows.at(-1)! + 1) {
      first ??= await spot(units[i])
      const next = first && (await spot(units[i + 1]))
      if (!first || !next || next.page !== first.page || Math.abs(next.line.y - first.line.y) > 0.012 || next.line.x < first.line.x + 0.1 || isTwoColumn(first.layout)) break
      row.push(units[++i])
    }
    if (row.length > 1) out.push({ page: first!.page, columns: row.map((u) => pathOf(blocks[u.body]) || blocks[u.caption].replace(/^[>*_#\s]+/, '').split('\n')[0].replace(/[*_]+/g, '').slice(0, 50)) })
  }
  return out.sort((a, b) => a.page - b.page)
}

export const describeAbreast = (list: Abreast[]): string =>
  list.length ? `\n\n程序比对版面后，觉得下面这些在原页上是并排的，稿子里却是上下排的。逐条用 view_page 看原页，确实左右并排就用 arrange 排好，不是就不动：\n${list.map((a) => `- 第 ${a.page} 页：${a.columns.join(' | ')}`).join('\n')}` : ''
