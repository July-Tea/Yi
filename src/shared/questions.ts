import type { ReviewQuestion } from './types'

/** 合并几批疑问：同一处只留一条。 */
export function mergeQuestions(...lists: ReviewQuestion[][]): ReviewQuestion[] {
  const seen = new Set<string>()
  const out: ReviewQuestion[] = []
  for (const q of lists.flat()) if (!seen.has(q.where)) (seen.add(q.where), out.push(q))
  return out
}
