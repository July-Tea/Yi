/** AI 写进笔记的几处：归到哪一节、每一处从什么变成什么。 */
import { findPatch, type NotePatch } from './notes'
import type { Wrote } from './types'

/** 以前的记录只有一句「调整了排版」 */
export const isLayout = (w: Wrote) => !!w.layout || (!w.patch && w.text === '调整了排版')

export interface WroteGroup { title: string; /** 在 wrote 里的位置 */ list: number[]; layout?: boolean }
/** 按笔记的大节归拢，先后照写的次序；只动了排版的另算一组，放最后。 */
export function groupWrote(wrote: Wrote[]): WroteGroup[] {
  const notes = wrote.map((w, i) => ({ w, i })).filter(({ w }) => w.what === 'note')
  const texts = notes.filter(({ w }) => !isLayout(w))
  // 全在同一个大节里，就按里面的小标题分
  const one = new Set(texts.map(({ w }) => w.within ?? w.under ?? '')).size === 1
  const groups = new Map<string, WroteGroup>()
  for (const { w, i } of texts) {
    const title = (one ? w.under : w.within ?? w.under) ?? ''
    const g = groups.get(title)
    if (g) g.list.push(i)
    else groups.set(title, { title, list: [i] })
  }
  const looks = notes.filter(({ w }) => isLayout(w)).map(({ i }) => i)
  return [...groups.values(), ...(looks.length ? [{ title: '排版', list: looks, layout: true }] : [])]
}

/** 只多了字或只少了字的，把这一截挪到行首：插入「## 甲」时前面的「## 」会和后一个标题对上，截出来的头尾是错开的 */
function straight({ lead, was, now, tail }: NotePatch): { whole: boolean } {
  if (was && now) return { whole: false }
  let t = was || now
  while (lead && !lead.endsWith('\n') && !t.startsWith('\n') && t && lead.at(-1) === t.at(-1)) { const c = lead.at(-1)!; t = c + t.slice(0, -1); tail = c + tail; lead = lead.slice(0, -1) }
  return { whole: (!lead || lead.endsWith('\n') || t.startsWith('\n')) && (!tail || tail.startsWith('\n') || t.endsWith('\n')) }
}

/** 这一处从什么变成什么，都是整段的。整段新写的没有 before，整段删掉的没有 after。 */
export function wroteChange(w: Wrote, note: string | null): { before?: string; after?: string } {
  const p = w.patch
  if (!p) return { after: w.text }
  if (straight(p).whole) return p.was ? { before: p.was.trim() } : { after: w.text.trim() || p.now.trim() }
  // 前后补到整段：先从笔记里取，笔记后来改过、对不上了就用记下的那几十个字
  const spot = note === null ? null : findPatch(note, p, w.undone)
  const [head, rest] = spot ? [note!.slice(0, spot.from), note!.slice(spot.to)] : [p.lead, p.tail]
  const up = head.split('\n')
  let from = up.length - 1
  while (from > 0 && up[from - 1].trim() && !/^ {0,3}#{1,6}\s/.test(up[from - 1])) from--
  const down = rest.split('\n')
  let to = 0
  while (to + 1 < down.length && down[to + 1].trim() && !/^ {0,3}#{1,6}\s/.test(down[to + 1])) to++
  const [a, b] = [up.slice(from).join('\n'), down.slice(0, to + 1).join('\n')]
  return { before: (a + p.was + b).trim(), after: (a + p.now + b).trim() }
}
