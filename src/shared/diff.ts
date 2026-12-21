import { splitParagraphs } from './paragraphs'

export interface ParagraphDiff {
  removed: string[]
  added: string[]
}

/** 按段落比较两份稿子：只关心哪些段没了、哪些段是新的（顺序调整不算），主进程与界面共用。 */
export function paragraphDiff(before: string, after: string): ParagraphDiff {
  const count = new Map<string, number>()
  for (const p of splitParagraphs(before)) count.set(p, (count.get(p) ?? 0) + 1)
  const added: string[] = []
  for (const p of splitParagraphs(after)) {
    const n = count.get(p) ?? 0
    if (n > 0) count.set(p, n - 1)
    else added.push(p)
  }
  const removed: string[] = []
  for (const [p, n] of count) for (let i = 0; i < n; i++) removed.push(p)
  return { removed, added }
}

export interface Change {
  /** 没有 before：用户新增的段；没有 after：用户删掉的段 */
  before?: string
  after?: string
}

// 英文按词、中文按字，算两段话有多像
const grams = (s: string) => new Set(s.toLowerCase().match(/\p{Script=Han}|[\p{L}\p{N}]+/gu) ?? [])
const similarity = (a: Set<string>, b: Set<string>) => {
  let both = 0
  for (const t of a) if (b.has(t)) both++
  return both / (a.size + b.size - both || 1)
}

/** 把「没了的段」和「新的段」按相似度配成「改前 → 改后」；配不上的是纯删除或纯新增。 */
export function pairChanges({ removed, added }: ParagraphDiff): Change[] {
  const left = added.map((text) => ({ text, grams: grams(text), used: false }))
  const out: Change[] = []
  for (const before of removed) {
    const g = grams(before)
    let best = -1
    let score = 0.3
    left.forEach((c, i) => {
      if (c.used) return
      const sim = similarity(g, c.grams)
      if (sim >= score) (best = i, (score = sim))
    })
    if (best >= 0) (left[best].used = true, out.push({ before, after: left[best].text }))
    else out.push({ before })
  }
  for (const c of left) if (!c.used) out.push({ after: c.text })
  return out
}

/** 把「before → after」这次改动套到基线上（基线按段落多重集比较，所以新增的段放末尾即可）。 */
export function rebase(baseline: string, before: string, after: string): string {
  const { removed, added } = paragraphDiff(before, after)
  const paras = splitParagraphs(baseline)
  for (const r of removed) {
    const i = paras.indexOf(r)
    if (i >= 0) paras.splice(i, 1)
  }
  const all = [...paras, ...added]
  return all.length ? all.join('\n\n') + '\n' : ''
}
