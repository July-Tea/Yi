/** 稿子里的一句话在 PDF 第几页：用文字层对，不调用模型。扫描件、对不上的就说不知道，不猜。 */
import { stat } from 'node:fs/promises'
import { citeDoc, citeSpot, placeLabel, sourceOf, wholeOf, type CiteDoc, type CiteSpot } from '@shared/cite'
import { docPath } from './library'
import { logger } from './log'
import { matchPages } from './page-match'
import { PdfPages } from './pdfpages'
import { tokens } from './verify'

const log = logger('cite')
const joined = (s: string) => s.normalize('NFKC').replace(/(\p{L})-\s*\n\s*(?=\p{Ll})/gu, '$1')
const triples = (list: string[]) => new Set(list.length < 3 ? (list.length ? [list.join(' ')] : []) : list.slice(2).map((t, i) => `${list[i]} ${list[i + 1]} ${t}`))
export type PageIndex = Map<string, number[]>
export function indexPages(pages: string[]): PageIndex {
  const on: PageIndex = new Map()
  pages.forEach((p, n) => { for (const key of triples(tokens(joined(p)))) on.set(key, [...(on.get(key) ?? []), n + 1]) })
  return on
}
/** 跨页的算在字多的那一页；一半以上的词都对不上，或几页一样像，就返回 null */
export function pageOfText(on: PageIndex, text: string): number | null {
  const keys = [...triples(tokens(text))]
  const hits = new Map<number, number>()
  for (const key of keys) for (const n of on.get(key) ?? []) hits.set(n, (hits.get(n) ?? 0) + 1)
  const most = Math.max(0, ...hits.values())
  if (!most) return null
  const best = [...hits].filter(([, k]) => k === most).map(([n]) => n).sort((a, b) => a - b)
  // 跨页的两边加起来算
  const both = most + Math.max(0, hits.get(best[0] + 1) ?? 0, hits.get(best[0] - 1) ?? 0)
  return both >= keys.length * 0.5 && (best.length === 1 || (best.length === 2 && best[1] === best[0] + 1)) ? best[0] : null
}

/** 最近几篇的索引；换了 PDF 就重来 */
const known = new Map<string, { stamp: string; index: Promise<PageIndex | null> }>()
async function read(id: string): Promise<PageIndex | null> {
  let pdf: PdfPages | undefined
  try {
    pdf = await PdfPages.open(id)
    const texts: string[] = []
    for (let n = 1; n <= pdf.pages; n++) texts.push(await pdf.text(n).catch(() => ''))
    return indexPages(texts)
  } catch { log.warn('没有读出 PDF 的文字，出处不带页码'); return null } finally { await pdf?.close() }
}
async function pageIndex(id: string): Promise<PageIndex | null> {
  const s = await stat(await docPath(id, '00_original.pdf')).catch(() => null)
  if (!s) return null
  const stamp = `${s.size}/${s.mtimeMs}`
  let have = known.get(id)
  if (have?.stamp !== stamp) have = { stamp, index: read(id) }
  known.delete(id)
  known.set(id, have)
  if (known.size > 4) known.delete(known.keys().next().value!)
  return have.index
}
export async function citePages(id: string, texts: string[]): Promise<(number | null)[]> {
  const on = await Promise.race([pageIndex(id), new Promise<null>((r) => setTimeout(r, 20_000, null))])
  return texts.map((t) => (on ? pageOfText(on, t) : null))
}

/** 第几页开头的是稿子的第几段；没有 PDF、读不出、对不上就是 null */
export async function pageStart(id: string, page: number, markdown: string): Promise<number | null> {
  let pdf: PdfPages | undefined
  try {
    pdf = await PdfPages.open(id)
    if (page < 1 || page > pdf.pages) return null
    const texts: string[] = []
    for (let n = 1; n <= pdf.pages; n++) texts.push(await pdf.text(n).catch(() => ''))
    return matchPages(markdown, texts)[page - 1]?.rows[0] ?? null
  } catch { log.warn('没有读出 PDF 的文字，页码找不到段落'); return null } finally { await pdf?.close() }
}

/** AI 引的一句原话 → 整句和出处。docs 先放它眼前的那一份；对着译文时，页码从另一份的同一段找。 */
export function citeFinder(id: string, docs: string[]) {
  let parsed: CiteDoc[] | undefined
  return async (quote: string): Promise<{ quote: string; label: string } | null> => {
    parsed ??= docs.filter(Boolean).map(citeDoc)
    let spot: CiteSpot | null = null
    const doc = parsed.find((d) => (spot = citeSpot(d, quote)))
    if (!doc || !spot) return null
    const whole = wholeOf((spot as CiteSpot).sentences)
    const other = parsed.find((d) => d !== doc)
    const page = (await citePages(id, [whole, (other && sourceOf(doc, other, spot)) || ''])).find((n) => n)
    return { quote: whole, label: placeLabel(page, (spot as CiteSpot).section) }
  }
}
