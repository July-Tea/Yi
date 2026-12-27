/**
 * 滚动条上标什么：查找命中、标题与各轮对话的位置、拖动时报的分组。
 * 各处只管交出「是什么、在哪」，画和点都由 components/scrollbars.tsx 统一做。位置在要用时才量，长文里不提前量。
 */
import { domText, fromRange } from '@/lib/dom-text'

export interface Card { tag?: string; title?: string; before?: string; hit?: string; after?: string }
interface Mark {
  /** 在哪个滚动区里，看它就知道 */
  inside: Node
  /** 离窗口顶上多远 */
  top(): number
  card(): Card
}
export interface Hit extends Mark { now: boolean; pick(): void }
export type Landmark = Mark

const hits = new Map<object, Hit[]>()
const landmarks = new Map<object, () => Landmark[]>()
const groups = new Map<Element, () => string>()
const listeners = new Set<() => void>()
const tell = () => listeners.forEach((f) => f())
export const onMarks = (f: () => void) => { listeners.add(f); return () => void listeners.delete(f) }

/** 返回的函数把它撤掉。 */
export function offerHits(list: Hit[]) {
  const key = {}
  hits.set(key, list)
  tell()
  return () => { hits.delete(key); tell() }
}
export function offerLandmarks(get: () => Landmark[]) {
  const key = {}
  landmarks.set(key, get)
  tell()
  return () => { landmarks.delete(key); tell() }
}
/** 分了组的长列表：拖滑块时报出眼前是哪一组。 */
export function offerGroup(box: Element, now: () => string) {
  groups.set(box, now)
  return () => void groups.delete(box)
}
export const hitsIn = (box: Element) => [...hits.values()].flatMap((l) => l.filter((h) => box.contains(h.inside)))
export const landmarksIn = (box: Element) => [...landmarks.values()].flatMap((get) => get().filter((m) => box.contains(m.inside)))
export const groupIn = (box: Element) => groups.get(box)?.() ?? ''

const laidOut = (el: Element) => el.checkVisibility({ contentVisibilityAuto: true })

/** 屏外的段落没排版，里面的字量不得（一量就逼它排）：改量那一段，按 part 估在段里的位置。 */
export function topOf(at: Element | Range, part = 0.5): number {
  let el = at instanceof Range ? at.startContainer.parentElement : at
  if (!el) return 0
  if (at instanceof Range && laidOut(el)) {
    const r = at.getBoundingClientRect()
    if (r.height) return r.top + r.height / 2
  }
  while (!laidOut(el) && el.parentElement) el = el.parentElement
  const r = el.getBoundingClientRect()
  return r.top + r.height * part
}

const BLOCK = 'th, td, li, figcaption, caption, h1, h2, h3, h4, h5, h6, pre, blockquote, p'
const wordy = /[\p{Script=Latin}\p{N}]/u
/** 从两头截一段，不把英文单词切开；切了的地方加省略号。 */
export function around(text: string, start: number, end: number): Pick<Card, 'before' | 'hit' | 'after'> {
  let from = Math.max(0, start - 30)
  let to = Math.min(text.length, end + 44)
  while (from > 0 && from < start && wordy.test(text[from]) && wordy.test(text[from - 1])) from++
  while (to < text.length && to > end && wordy.test(text[to]) && wordy.test(text[to - 1])) to--
  return { before: from ? '…' + text.slice(from, start).trimStart() : text.slice(0, start), hit: text.slice(start, end), after: to < text.length ? text.slice(end, to).trimEnd() + '…' : text.slice(end) }
}

const kindOf = (block: Element) =>
  block.matches('th, thead *') ? '表头' : block.matches('td') ? '表格' : /^H\d$/.test(block.tagName) ? '标题' : block.matches('figcaption, caption, [data-caption]') ? '题注'
    : block.closest('.footnotes, .footnote-def') ? '脚注' : block.closest('blockquote') ? '引用' : block.matches('pre') ? '代码' : undefined

export function cardOfRange(range: Range): Card {
  const block = range.startContainer.parentElement?.closest(BLOCK) ?? range.startContainer.parentElement
  if (!block) return {}
  const text = domText(block)
  const at = fromRange(text, range)
  return { tag: kindOf(block), ...(at ? around(text.text, at.start, at.end) : { hit: range.toString() }) }
}
export const cardOfSource = (text: string, start: number, end: number): Card => ({
  tag: /^#{1,6} /.test(text) ? '标题' : /^\|/.test(text) ? '表格' : /^\[\^/.test(text) ? '脚注' : /^>/.test(text) ? '引用' : undefined,
  ...around(text, start, end)
})

const plain = (el: Element) => domText(el).text.replace(/\s+/g, ' ').trim()
/** 开头几句：说完一整句再停，至少 40 个字。 */
export function opening(text: string, least = 40, most = 160) {
  const stops = /[。！？]|[.!?](?=\s|$)/gu
  for (let m = stops.exec(text); m; m = stops.exec(text)) if (m.index + 1 >= least) return m.index < most ? text.slice(0, m.index + 1) : text.slice(0, most) + '…'
  return text.length > most ? text.slice(0, most) + '…' : text
}
/** 标题后面的第一行字；紧跟着又是标题就没有。 */
export function lineAfter(heading: Element) {
  let el: Element | null = heading
  for (let up = 0; el && !el.nextElementSibling && up < 6; up++) el = el.parentElement
  const next = el?.nextElementSibling
  if (!next || next.matches('h1, h2, h3') || next.querySelector('h1, h2, h3')) return ''
  return opening(plain(next))
}
/** 一轮对话：问了什么、答案的开头，以及答案里有什么。 */
export function cardOfTurn(turn: Element): Card {
  const asked = turn.querySelector('[data-asked]')
  const answers = [...turn.querySelectorAll('.reading')].filter((el) => !asked?.contains(el))
  const rows = Math.max(0, ...answers.flatMap((a) => [...a.querySelectorAll('table')].map((t) => t.tBodies[0]?.rows.length ?? 0)))
  const count = (what: string) => answers.reduce((n, a) => n + a.querySelectorAll(what).length, 0)
  const images = count('img')
  const tag = rows ? `${rows} 行的表格` : images ? `${images} 张图` : turn.querySelector('[data-changes]') ? '有改动' : count('pre') ? '代码' : count('.katex-display') ? '公式' : undefined
  return { tag, title: asked ? opening(plain(asked), 1, 80) : undefined, after: opening(answers.flatMap((el) => [...el.querySelectorAll('p, li')].filter((p) => !p.closest('table') && !p.querySelector('p, li')).map(plain)).filter(Boolean).join(' ')) }
}
