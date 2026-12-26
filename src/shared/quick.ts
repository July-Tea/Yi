/** 划一处就地问：交给模型的话。 */
import { haystack, locateMark } from './marks'
import type { QuickRequest } from './types'

const AROUND = 1200
/** 划中的那句前后各一截，到段落边上为止；找不到就是空的 */
export function around(doc: string, anchor: QuickRequest['anchor']): string {
  const hit = locateMark(haystack(doc), anchor)
  if (!hit) return ''
  const up = doc.lastIndexOf('\n\n', Math.max(0, hit.start - AROUND))
  const down = doc.indexOf('\n\n', hit.end + AROUND)
  return doc.slice(up < 0 ? 0 : up + 2, down < 0 ? doc.length : down).slice(0, AROUND * 6).trim()
}

export function quickPrompt(req: QuickRequest): string {
  const near = around(req.translated || req.text, req.anchor)
  const parts = [`用户划中的原话：\n"""\n${req.anchor.quote}\n"""`]
  if (near) parts.push(`它前后的正文：\n"""\n${near}\n"""`)
  if (req.turns?.length) parts.push('刚才的问答：\n' + req.turns.map((t) => `用户：${t.q}\n你：${t.a}`).join('\n\n'))
  parts.push(`用户现在问：${req.message?.trim() ?? ''}`)
  return parts.join('\n\n')
}
