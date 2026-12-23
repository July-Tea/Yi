/** 有些操作会换掉整段文字（重新翻译、采纳改动）。动手之前算出哪些批注划在这些段落上，好提醒一声。 */
import { haystack, locateMark, plainQuote, type Mark } from './marks'
import type { PairRow } from './types'

export interface Covered { marks: Mark[]; /** 手动改过的译文段数 */ manual: number }
type Row = Pick<PairRow, 'source' | 'translation' | 'verbatim' | 'status' | 'manual'>

/** 重新翻译会换掉的：rows 是整篇，at 不给就是「把没译好的都译一遍」。 */
export function coveredByTranslation(rows: Row[], marks: Mark[], at?: number[]): Covered {
  const hit = new Set(rows.flatMap((r, i) => (r.translation && !r.verbatim && (at ? at.includes(i) : r.status !== 'done') ? [i] : [])))
  const mine = marks.filter((m) => m.side === 'translated')
  const manual = [...hit].filter((i) => rows[i].manual).length
  if (!hit.size || !mine.length) return { marks: [], manual }
  const ends: number[] = []
  let text = ''
  for (const r of rows) { text += plainQuote((r.status !== 'pending' && r.translation) || r.source) + ' '; ends.push(text.length) }
  const h = haystack(text)
  return {
    manual,
    marks: mine.filter((m) => {
      const spot = locateMark(h, m)
      if (!spot) return false
      for (let i = ends.findIndex((e) => e > spot.start); i >= 0 && i < ends.length && (i ? ends[i - 1] : 0) < spot.end; i++) if (hit.has(i)) return true
      return false
    })
  }
}

/** 整篇从 before 改成 after：划中的那句话本身被改掉或删掉的批注。只动了旁边的字，批注会自己跟过去，不算。 */
export function coveredByEdit(before: string, after: string, marks: Mark[]): Covered {
  const mine = marks.filter((m) => m.side === 'source')
  if (!mine.length) return { marks: [], manual: 0 }
  const [old, now] = [haystack(plainQuote(before)), haystack(plainQuote(after)).norm]
  return { manual: 0, marks: mine.filter((m) => { const s = locateMark(old, m); return !!s && !now.includes(haystack(old.raw.slice(s.start, s.end)).norm) }) }
}

export const coverText = ({ marks, manual }: Covered): string => {
  const [colors, talks] = [marks.filter((m) => m.color).length, marks.filter((m) => m.comments.length).length]
  return [colors && `${colors} 处高亮`, talks && `${talks} 处评论`, manual && `${manual} 段你改过的译文`].filter(Boolean).join('、')
}
