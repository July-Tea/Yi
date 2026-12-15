/**
 * 文献卡片：一次模型调用同时给出原题（不翻译、不改写）、作者、年份、期刊、DOI。
 * 每个字段都必须能在文首找到依据，找不到就丢弃，宁缺毋滥；标题退回第一个标题。
 */
import type { PaperCard } from '@shared/types'
import { Llm, parseJson } from './llm'
import { tokens } from './verify'

const SYSTEM = `你从学术文档的开头部分提取文献信息。只输出 JSON，不要其它文字：
{"title":"原始标题","authors":["作者全名"],"year":2019,"venue":"期刊或会议名","doi":"10.xxxx/xxxx"}
规则：title 保持原文语言和措辞，不翻译、不改写，不要把期刊名、章节名（如 Abstract）当标题；authors 只放人名，按原文顺序；year 是发表年份；doi 只写 DOI 本身。任何字段在文中找不到就留空字符串或空数组，不要猜测或补全。`

const firstHeading = (md: string) => /^#[ \t]+(.+)$/m.exec(md)?.[1].trim()

export const cleanTitle = (t: string) =>
  t
    .replace(/^#+\s*/, '')
    .replace(/[*_`]/g, '')
    .replace(/^["“「『]|["”」』]$/g, '')
    .replace(/\s+/g, ' ')
    .trim()

/** 标题的词是否几乎都出现在文首：防止模型编造或改写。 */
export function appearsIn(title: string, head: string): boolean {
  const t = tokens(title)
  if (t.length < 2) return false
  const set = new Set(tokens(head))
  return t.filter((w) => set.has(w)).length / t.length >= 0.9
}

/** 宽松版（允许单个词，如只有姓氏的人名）。 */
const inText = (s: string, head: string, ratio = 0.9) => {
  const t = tokens(s)
  if (!t.length) return false
  const set = new Set(tokens(head))
  return t.filter((w) => set.has(w)).length / t.length >= ratio
}

export const normalizeDoi = (doi: string) => doi.trim().toLowerCase().replace(/^https?:\/\/(?:dx\.)?doi\.org\//, '').replace(/[.,;)\]]+$/, '')

/** 校验模型给出的卡片；每个字段都要在文首有依据。 */
export function validateCard(raw: unknown, head: string): PaperCard & { title?: string } {
  const r = (raw ?? {}) as Record<string, unknown>
  const out: PaperCard & { title?: string } = { authors: [] }
  if (typeof r.title === 'string') {
    const t = cleanTitle(r.title)
    if (t && t.length <= 300 && appearsIn(t, head)) out.title = t
  }
  if (Array.isArray(r.authors))
    out.authors = r.authors
      .filter((a): a is string => typeof a === 'string')
      .map((a) => a.replace(/[*_`<>]|\d+$/g, '').replace(/\s+/g, ' ').trim())
      .filter((a) => a.length >= 2 && a.length <= 60 && inText(a, head))
      .slice(0, 30)
  const year = typeof r.year === 'number' ? r.year : parseInt(String(r.year ?? ''), 10)
  if (year >= 1900 && year <= 2100 && head.includes(String(year))) out.year = year
  if (typeof r.venue === 'string' && r.venue.trim().length >= 2 && r.venue.length <= 200 && inText(r.venue, head, 0.8)) out.venue = r.venue.trim()
  if (typeof r.doi === 'string') {
    const doi = normalizeDoi(r.doi)
    if (/^10\.\d{4,9}\/\S+$/.test(doi) && head.toLowerCase().includes(doi)) out.doi = doi
  }
  return out
}

export interface Card {
  title: string
  paper: PaperCard
}

export async function extractCard(markdown: string, llm: Llm | undefined, fallback: string): Promise<Card> {
  const heading = firstHeading(markdown)
  const base = heading ? cleanTitle(heading) : fallback
  if (!llm) return { title: base, paper: { authors: [] } }
  const head = markdown.slice(0, 4000)
  try {
    const { title, ...paper } = validateCard(parseJson(await llm.chat({ system: SYSTEM, user: head, maxTokens: 600, tag: 'card' })), head)
    return { title: title ?? base, paper }
  } catch {
    return { title: base, paper: { authors: [] } } // 提取失败不影响文档：沿用第一个标题
  }
}
