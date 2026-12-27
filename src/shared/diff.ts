import { groupsOf, withoutMarkers } from './columns'
import { splitParagraphs } from './paragraphs'

export interface ParagraphDiff {
  removed: string[]
  added: string[]
}

const content = (text: string) => withoutMarkers(splitParagraphs(text))

/** 新排成一行的、改了栏数或宽度的几组：连标记一起的 Markdown，界面照样子显示。gone 是取消了几组。 */
export function layoutDiff(before: string, after: string): { groups: string[]; gone: number } {
  const list = (text: string) => { const blocks = splitParagraphs(text); return groupsOf(blocks).map((g) => ({ mark: blocks[g.open] + g.columns.map((c) => c.map((i) => blocks[i]).join('\n')).join('\0'), text: blocks.slice(g.open, g.close + 1).join('\n\n') })) }
  const [a, b] = [list(before), list(after)]
  const groups = b.filter((g) => !a.some((x) => x.mark === g.mark)).map((g) => g.text)
  return { groups, gone: Math.max(0, a.length - b.length) }
}

/** 按段落比较两份稿子：只关心哪些段没了、哪些段是新的（顺序调整不算，并排的标记也不算），主进程与界面共用。 */
export function paragraphDiff(before: string, after: string): ParagraphDiff {
  const count = new Map<string, number>()
  for (const p of content(before)) count.set(p, (count.get(p) ?? 0) + 1)
  const added: string[] = []
  for (const p of content(after)) {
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

/** 按原来的顺序逐段对照：没变的、新增的、删掉的，和改过的（改前与改后配成一对）。 */
export type Step = { kind: 'same'; after: string } | { kind: 'add'; after: string } | { kind: 'del'; before: string } | { kind: 'change'; before: string; after: string }
export function orderedDiff(before: string, after: string): Step[] {
  const [a, b] = [splitParagraphs(before), splitParagraphs(after)]
  let head = 0
  while (head < a.length && head < b.length && a[head] === b[head]) head++
  let tail = 0
  while (tail < a.length - head && tail < b.length - head && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail++
  const [x, y] = [a.slice(head, a.length - tail), b.slice(head, b.length - tail)]
  const same = (list: string[]): Step[] => list.map((after) => ({ kind: 'same', after }))
  const out = same(b.slice(0, head))
  // 一截「删了这些、加了那些」：像的配成一对，先后不打乱
  const flush = (gone: string[], fresh: string[]) => {
    let from = 0
    for (const text of gone) {
      const g = grams(text)
      const at = fresh.findIndex((f, i) => i >= from && similarity(g, grams(f)) >= 0.3)
      if (at < 0) { out.push({ kind: 'del', before: text }); continue }
      for (; from < at; from++) out.push({ kind: 'add', after: fresh[from] })
      out.push({ kind: 'change', before: text, after: fresh[from++] })
    }
    for (; from < fresh.length; from++) out.push({ kind: 'add', after: fresh[from] })
  }
  if (x.length * y.length > 250_000) flush(x, y)
  else {
    const w = y.length + 1
    const len = new Uint16Array((x.length + 1) * w)
    for (let i = x.length - 1; i >= 0; i--) for (let j = y.length - 1; j >= 0; j--) len[i * w + j] = x[i] === y[j] ? len[(i + 1) * w + j + 1] + 1 : Math.max(len[(i + 1) * w + j], len[i * w + j + 1])
    let [i, j] = [0, 0]
    let [gone, fresh]: string[][] = [[], []]
    while (i < x.length || j < y.length) {
      if (i < x.length && j < y.length && x[i] === y[j]) { flush(gone, fresh); [gone, fresh] = [[], []]; out.push({ kind: 'same', after: y[j] }); i++; j++ }
      else if (j >= y.length || (i < x.length && len[(i + 1) * w + j] >= len[i * w + j + 1])) gone.push(x[i++])
      else fresh.push(y[j++])
    }
    flush(gone, fresh)
  }
  return [...out, ...same(b.slice(b.length - tail))]
}

/** 两句话中间不一样的那一截（各自的起止）；不从英文单词中间切开。 */
export function middle(a: string, b: string) {
  const word = (s: string, i: number) => i > 0 && i < s.length && /[A-Za-z0-9]/.test(s[i - 1]) && /[A-Za-z0-9]/.test(s[i])
  let from = 0
  while (from < a.length && from < b.length && a[from] === b[from]) from++
  while (from && (word(a, from) || word(b, from))) from--
  let end = 0
  while (end < a.length - from && end < b.length - from && a[a.length - 1 - end] === b[b.length - 1 - end]) end++
  while (end && (word(a, a.length - end) || word(b, b.length - end))) end--
  return { a: [from, a.length - end] as const, b: [from, b.length - end] as const }
}

export interface WordStep { kind: 'same' | 'del' | 'add'; text: string }
/** 一段话里改了哪几个词，按先后列出来：英文按词、中文按字，公式和链接整个算一个。 */
export function wordDiff(before: string, after: string): WordStep[] {
  const cut = (s: string) => s.match(/\$[^$\n]+\$|!?\[[^\]\n]*\]\([^)\n]*\)|\p{Script=Han}|[\p{L}\p{N}]+(?:[-'’.][\p{L}\p{N}]+)*|\s+|[^]/gu) ?? []
  const [a, b] = [cut(before), cut(after)]
  let head = 0
  while (head < a.length && head < b.length && a[head] === b[head]) head++
  let tail = 0
  while (tail < a.length - head && tail < b.length - head && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail++
  const [x, y] = [a.slice(head, a.length - tail), b.slice(head, b.length - tail)]
  const raw: WordStep[] = [{ kind: 'same', text: a.slice(0, head).join('') }]
  if (x.length * y.length > 400_000) raw.push({ kind: 'del', text: x.join('') }, { kind: 'add', text: y.join('') })
  else {
    const w = y.length + 1
    const len = new Uint16Array((x.length + 1) * w)
    for (let i = x.length - 1; i >= 0; i--) for (let j = y.length - 1; j >= 0; j--) len[i * w + j] = x[i] === y[j] ? len[(i + 1) * w + j + 1] + 1 : Math.max(len[(i + 1) * w + j], len[i * w + j + 1])
    let [i, j] = [0, 0]
    while (i < x.length || j < y.length) {
      if (i < x.length && j < y.length && x[i] === y[j]) { raw.push({ kind: 'same', text: x[i++] }); j++ }
      else if (j >= y.length || (i < x.length && len[(i + 1) * w + j] >= len[i * w + j + 1])) raw.push({ kind: 'del', text: x[i++] })
      else raw.push({ kind: 'add', text: y[j++] })
    }
  }
  raw.push({ kind: 'same', text: a.slice(a.length - tail).join('') })
  const steps: WordStep[] = []
  for (const s of raw) { const last = steps.at(-1); if (!s.text) continue; if (last?.kind === s.kind) last.text += s.text; else steps.push({ ...s }) }
  // 两处改动之间只隔着空格、标点的并成一处，不然碎得没法读；先划掉旧的，再写新的
  const out: WordStep[] = []
  let [gone, fresh] = ['', '']
  const flush = () => { if (gone) out.push({ kind: 'del', text: gone }); if (fresh) out.push({ kind: 'add', text: fresh }); gone = fresh = '' }
  steps.forEach((s, k) => {
    if (s.kind === 'del') gone += s.text
    else if (s.kind === 'add') fresh += s.text
    else if ((gone || fresh) && k < steps.length - 1 && s.text.length < 3 && !/[\p{L}\p{N}]/u.test(s.text)) { gone += s.text; fresh += s.text }
    else { flush(); out.push(s) }
  })
  flush()
  return out
}
