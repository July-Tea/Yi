/** 整理阶段没能确认的地方：写成一条条「哪里、为什么」，并在原 PDF 上找到位置，由用户拿主意。 */
import type { ReviewQuestion } from '@shared/types'
import { splitParagraphs } from '@shared/paragraphs'
import { PdfLocationIndex } from '@shared/pdf-location'
import { isTable } from './chunking'
import type { PageFinder } from './figures'
import { tokens, type IssueKind, type Verdict } from './verify'

/** 按要紧程度排；只是缺几个词的（coverage）多半是误报，不拿去打扰用户 */
const WHY: [IssueKind, string][] = [
  ['lost', '整理时总会漏内容，已保留提取的原文，排版可能还乱'],
  ['table', '整理后表格的行数变少了，可能缺了几行'],
  ['numbers', '有几个数字和提取稿对不上'],
  ['image', '有一张带图注的插图没能放回来'],
  ['footnote', '脚注的角标和注释没能一一对上'],
  ['duplicated', '内容比提取稿多出不少，可能有重复'],
  ['added', '多出一些提取稿里没有的词，可能是模型补写的']
]

const count = (list: string[]) => list.reduce((m, t) => m.set(t, (m.get(t) ?? 0) + 1), new Map<string, number>())
/** list 里有多少词是 pool 里不够的 */
const gap = (list: string[], pool: Map<string, number>) => [...count(list)].reduce((n, [t, c]) => n + Math.max(0, c - (pool.get(t) ?? 0)), 0)
const most = <T>(list: T[], score: (x: T) => number) => list.reduce<{ x?: T; s: number }>((a, x) => { const s = score(x); return s > a.s ? { x, s } : a }, { s: 0 }).x

/** 段落里一小截没有标记的原文，原样摘抄，拿它就能找回这一段。 */
function snippet(para: string): string {
  const parts = para.replace(/!\[[^\]]*\]\([^)]*\)/g, '\n').split(/[\n|*_`$<>#[\]\\]+/).map((s) => s.trim())
  return parts.reduce((a, b) => (b.length > a.length ? b : a), '').slice(0, 60).trim()
}

export function describe(source: string, final: string, verdict: Verdict): ReviewQuestion | null {
  const why = WHY.find(([k]) => verdict.issues.some((i) => i.kind === k))
  if (!why) return null
  const paras = splitParagraphs(final)
  let para: string | undefined
  if (why[0] === 'added') {
    const have = count(tokens(source))
    para = most(paras, (p) => gap(tokens(p), have))
  } else if (why[0] !== 'duplicated') {
    // 先找原文里缺得最多的那段，再找它现在变成了哪一段
    const have = count(tokens(final))
    const from = why[0] === 'lost' ? verdict.lost[0] : most(splitParagraphs(source).filter((p) => why[0] !== 'table' || isTable(p)), (p) => gap(tokens(p), have))
    const words = new Set(tokens(from ?? ''))
    para = most(paras.filter((p) => why[0] !== 'table' || isTable(p)), (p) => new Set(tokens(p).filter((t) => words.has(t))).size)
    // 表格用题注来指，比某个单元格好认
    const before = para && isTable(para) ? paras[paras.indexOf(para) - 1] : undefined
    if (before && /^[>*\s]*(?:Table|表)\s*\w/i.test(before)) para = before
  }
  const where = snippet(para ?? '') || paras.map(snippet).find((s) => s.length > 8)
  return where ? { where, question: why[1], from: 'clean' } : null
}

/** 仍能在稿子里找到的疑问。 */
export const stillThere = (markdown: string, list: ReviewQuestion[]) => list.filter((q) => markdown.includes(q.where))

/** 给还没有位置的疑问找到原 PDF 上的页码与位置；找不到的原样返回。 */
export async function locate(markdown: string, list: ReviewQuestion[], finder: PageFinder): Promise<ReviewQuestion[]> {
  if (list.every((q) => q.page)) return list
  const paras = splitParagraphs(markdown)
  const index = new PdfLocationIndex(paras)
  for (let n = 1; n <= finder.pages; n++) index.add(n, (await finder.page(n)).layout)
  const out: ReviewQuestion[] = []
  for (const q of list) {
    const row = q.page ? -1 : paras.findIndex((p) => p.includes(q.where))
    if (row < 0) { out.push(q); continue }
    const hit = index.fromMarkdown(row, paras[row].indexOf(q.where) / Math.max(1, paras[row].length))
    const page = hit?.page ?? (await finder.pagesOf(paras[row], 1))[0]
    out.push(page ? { ...q, page, ...(hit ? { rect: { x: hit.rect.x, y: hit.rect.y, w: hit.rect.w, h: hit.rect.h } } : {}) } : q)
  }
  return out
}
