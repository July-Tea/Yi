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
