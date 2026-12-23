export type PdfRect = { x: number; y: number; w: number; h: number }
export type PdfRun = PdfRect & { text: string; eol?: boolean }
export type PdfTextPage = { width: number; height: number; runs: PdfRun[] }
export type PdfDestination = { page: number; rect: PdfRect }
export type OcrLanguage = 'eng' | 'chi_sim' | 'eng+chi_sim'
export type OcrOptions = { language: OcrLanguage; path: string }
export type OcrStatus = { state: 'ready' | 'missing' | 'broken' | 'language'; brew: boolean; version?: string }

const WORD = /\p{Script=Han}|(?:(?!\p{Script=Han})[\p{L}\p{N}])+/gu
const WINDOW = 5
export const words = (s: string) => s.normalize('NFKC').toLowerCase().match(WORD) ?? []
const markdownWords = (s: string) => words(s.replace(/!\[[^\]]*\]\([^)]*\)|\$\$[\s\S]*?\$\$|\$[^$\n]+\$/g, ' ')
  .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/<[^>]+>/g, ' '))

type WordRun = { word: string; rect: PdfRect }

// A wide gap on the same baseline starts a new line in another column.
// Keep the PDF reading order as a second candidate for layouts with unusual columns.
function streams(page: PdfTextPage): WordRun[][] {
  const lines: { y: number; runs: PdfRun[] }[] = []
  for (const run of [...page.runs].sort((a, b) => a.y - b.y || a.x - b.x)) {
    if (!run.text.trim()) continue
    const line = lines.at(-1)
    if (line && Math.abs(run.y - line.y) < Math.max(0.002, run.h * 0.4)) line.runs.push(run)
    else lines.push({ y: run.y, runs: [run] })
  }
  const grouped = lines.flatMap(({ runs }) => {
    const groups: PdfRun[][] = []
    for (const run of runs.sort((a, b) => a.x - b.x)) {
      const group = groups.at(-1)
      const prev = group?.at(-1)
      if (group && prev && run.x - prev.x - prev.w < 0.023) group.push(run)
      else groups.push([run])
    }
    return groups
  })
  const left = grouped.filter((line) => line[0].x < 0.48 && line.at(-1)!.x + line.at(-1)!.w < 0.58)
  const right = grouped.filter((line) => line[0].x >= 0.48)
  const asWords = (runs: PdfRun[]): WordRun[] => {
    const out: WordRun[] = []
    let last: PdfRun | undefined
    for (const run of runs) {
      const next = words(run.text)
      const prev = out.at(-1)
      if (prev && next.length && last && /[-\u00ad]\s*$/.test(last.text) && (last.eol || run.y > last.y + last.h / 2) && /^\p{Ll}/u.test(run.text.trim())) {
        prev.word += next.shift()!
      }
      for (const word of next) out.push({ word, rect: run })
      if (run.text.trim()) last = run
    }
    return out
  }
  return [asWords(page.runs), asWords(grouped.flat()), ...(left.length && right.length ? [asWords(left.flat()), asWords(right.flat())] : [])]
}

type Evidence = { row: number; page: number; rect: PdfRect; offset: number; key: string }
const signature = (tokens: string[], from: number, width: number) => tokens.slice(from, from + width).join(' ')
const distance = (rect: PdfRect, x: number, y: number) => Math.hypot(Math.max(rect.x - x, x - rect.x - rect.w, 0), Math.max(rect.y - y, y - rect.y - rect.h, 0))

export class PdfLocationIndex {
  private phrases = new Map<string, { row: number; offset: number }[]>()
  private evidence = new Map<number, Evidence[]>()
  private widths = new Set<number>()
  constructor(blocks: string[]) {
    blocks.forEach((s, row) => {
      const tokens = markdownWords(s)
      const width = Math.min(tokens.length, WINDOW)
      if (width < 2 || (width < WINDOW && tokens.join('').length < 8)) return
      this.widths.add(width)
      for (let i = 0; i + width <= tokens.length; i++) {
        const key = signature(tokens, i, width)
        const matches = this.phrases.get(key) ?? []
        if (matches.length < 16) matches.push({ row, offset: i / Math.max(1, tokens.length - 1) })
        this.phrases.set(key, matches)
      }
    })
  }

  add(page: number, text: PdfTextPage) {
    const result = new Map<string, Evidence>()
    for (const stream of streams(text)) {
      const tokens = stream.map((a) => a.word)
      for (const width of this.widths) {
        for (let i = 0; i + width <= tokens.length; i++) {
          const key = signature(tokens, i, width)
          const matches = this.phrases.get(key)
          if (!matches || matches.length >= 16) continue
          const rect = stream[i + Math.floor(width / 2)].rect
          for (const { row, offset } of matches) {
            result.set([row, key, rect.x, rect.y].join('|'), { row, page, rect, offset, key })
          }
        }
      }
    }
    this.evidence.set(page, [...result.values()])
  }

  fromPdf(page: number, x: number, y: number): number | undefined {
    const near = (this.evidence.get(page) ?? []).filter((hit) => distance(hit.rect, x, y) < 0.028)
    const ranked = this.rank(near, (hit) => hit.row)
    if (ranked) return ranked[0].row
    // Clicking an unmatched heading or image must not jump to another paragraph on the page.
    return undefined
  }

  fromMarkdown(row: number, fraction: number): PdfDestination | undefined {
    const hits = [...this.evidence.values()].flatMap((page) => page.filter((hit) => hit.row === row))
    // Distinct parts of one paragraph may be on successive pages. Duplicate full
    // passages have overlapping offsets and must pass the ambiguity check instead.
    const nearest = hits.filter((hit) => Math.abs(hit.offset - fraction) <= 0.14)
    const candidates = new Set(nearest.map((hit) => hit.page))
    const selected = this.rank(candidates.size === 1 && nearest.length >= 2 ? nearest : hits, (hit) => hit.page)
    if (!selected) return undefined
    const target = selected.reduce((best, hit) => Math.abs(hit.offset - fraction) < Math.abs(best.offset - fraction) ? hit : best)
    // Repeated matches at the same offset on the same page still need context.
    if (selected.some((hit) => hit !== target && hit.key === target.key && (Math.abs(hit.rect.y - target.rect.y) > 0.055 || Math.abs(hit.rect.x - target.rect.x) > 0.24))) return undefined
    return { page: target.page, rect: target.rect }
  }

  private rank(hits: Evidence[], by: (hit: Evidence) => number) {
    const groups = new Map<number, Evidence[]>()
    for (const hit of hits) {
      const key = by(hit)
      const list = groups.get(key) ?? []
      list.push(hit)
      groups.set(key, list)
    }
    const score = (group: Evidence[]) => new Set(group.map((hit) => hit.key)).size
    const ranked = [...groups.values()].map((group) => ({ group, score: score(group) })).sort((a, b) => b.score - a.score)
    const first = ranked[0]
    if (!first || (ranked[1] && first.score < ranked[1].score * 1.5 + 1)) return undefined
    return first.group
  }
}

/** 一页上画的线（坐标 0–1）：down 是竖线，across 是横线 */
export interface PageLines { down: { x: number; y0: number; y1: number }[]; across: { y: number; x0: number; x1: number }[] }
