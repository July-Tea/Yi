/**
 * 原页的每一页对应稿子里的哪几段。终审照着它一页一页往下看。
 * 用 PDF 文字层对：连着三个词在哪一页出现过。没字可对的（图片、公式、短标题）按前后段落归页，宁可两页都带上。
 */
import { splitParagraphs } from '@shared/paragraphs'
import { groupsOf } from '@shared/columns'
import { tokens } from './verify'

const joined = (s: string) => s.normalize('NFKC').replace(/(\p{L})-\s*\n\s*(?=\p{Ll})/gu, '$1')
const triples = (list: string[]) => new Set(list.slice(2).map((t, i) => `${list[i]} ${list[i + 1]} ${t}`))

export interface PageBlocks {
  /** 稿子里的段号，从小到大 */
  rows: number[]
  /** 这一页没有文字，或没有一段对得上：段落是按前后位置估的，前后各多带了一些 */
  guessed: boolean
}

/** pages[i] 是第 i + 1 页的文字；返回的也按页排。 */
export function matchPages(markdown: string, pages: string[]): PageBlocks[] {
  const blocks = splitParagraphs(markdown)
  const on = new Map<string, number[]>()
  pages.forEach((p, n) => { for (const key of triples(tokens(joined(p)))) on.set(key, [...(on.get(key) ?? []), n]) })
  // 每一段落在哪几页
  const spots = blocks.map((b): number[] => {
    const keys = [...triples(tokens(b))]
    const hits = new Map<number, number>()
    // 好几页都有的（页眉、套话）说明不了什么
    for (const key of keys) { const at = on.get(key); if (at && at.length <= 2) for (const n of at) hits.set(n, (hits.get(n) ?? 0) + 1) }
    const most = Math.max(0, ...hits.values())
    if (most < Math.min(2, keys.length) || !most) return []
    // 跨页的段落两边都算，很长的段落、表格在一页上只有一小块的也算；零星碰上的不算
    return [...hits].filter(([, k]) => k === most || (k >= 3 && (k >= most * 0.12 || k >= 12))).map(([n]) => n).sort((a, b) => a - b)
  })
  // 附录里格式雷同的图表，同样的话几十页都有：在前后已经定下的页之间，挑对得最多的
  for (let i = 0; i < blocks.length; i++) {
    if (spots[i].length) continue
    const a = i ? spots.slice(0, i).findLast((x) => x.length)?.[0] ?? 0 : 0
    const b = spots.slice(i + 1).find((x) => x.length)?.at(-1) ?? pages.length - 1
    const keys = [...triples(tokens(blocks[i]))]
    const hits = new Map<number, number>()
    for (const key of keys) for (const n of on.get(key) ?? []) if (n >= a && n <= b) hits.set(n, (hits.get(n) ?? 0) + 1)
    const most = Math.max(0, ...hits.values())
    if (keys.length && most >= keys.length * 0.5) {
      const best = [...hits].filter(([, k]) => k === most).map(([n]) => n).sort((x, y) => x - y)
      // 一样好的挑离前文最近的两页
      spots[i] = best.slice(0, 2)
    }
  }
  const out: Set<number>[] = pages.map(() => new Set())
  const sure = new Set(spots.flat())
  spots.forEach((at, i) => at.forEach((n) => out[n].add(i)))
  for (let i = 0; i < blocks.length;) {
    if (spots[i].length) { i++; continue }
    let end = i
    while (end < blocks.length && !spots[end].length) end++
    const a = i ? spots[i - 1].at(-1)! : 0
    const b = end < blocks.length ? spots[end][0] : pages.length - 1
    for (let k = i; k < end; k++) {
      const near = b - a <= 1 ? [a, b] : [Math.floor(a + ((b - a) * (k - i)) / (end - i)), Math.ceil(a + ((b - a) * (k - i + 1)) / (end - i))]
      for (let n = near[0]; n <= near[1]; n++) out[n]?.add(k)
      if (b < a) { out[a]?.add(k); out[b]?.add(k) }
    }
    i = end
  }
  // 并排的一组不拆开
  const groups = groupsOf(blocks)
  return out.map((set, n) => {
    const guessed = !sure.has(n)
    // 估的不准，前后各放宽半页左右，至少两段
    if (guessed && blocks.length) {
      // 稿子里一段都没有：可能整页漏了，带上它前后的几段，好知道该补在哪
      if (!set.size) set.add(Math.max(0, ...out.slice(0, n).flatMap((x) => [...x])))
      const [first, last, extra] = [Math.min(...set), Math.max(...set), Math.max(2, Math.ceil(set.size / 2))]
      for (let i = Math.max(0, first - extra); i <= Math.min(blocks.length - 1, last + extra); i++) set.add(i)
    }
    for (const g of groups) if ([...set].some((i) => i >= g.open && i <= g.close)) for (let i = g.open; i <= g.close; i++) set.add(i)
    return { rows: [...set].sort((a, b) => a - b), guessed }
  })
}

/**
 * 每一段归哪几页（页码从 1 数起）。一页归内容占得最多的那一段，占到一定分量的几段都算：
 * 每一页至少有一段管，两段相接的页两边都看。parts 按顺序拼起来就是全文。
 */
export function pagesOfParts(parts: string[], texts: string[]): number[][] {
  const blocks = splitParagraphs(parts.join(''))
  const owner: number[] = []
  parts.forEach((p, i) => { for (const _ of splitParagraphs(p)) owner.push(i) })
  const out: number[][] = parts.map(() => [])
  matchPages(parts.join(''), texts).forEach(({ rows }, n) => {
    const size = parts.map(() => 0)
    for (const r of rows) size[owner[r] ?? parts.length - 1] += blocks[r].length
    const total = size.reduce((a, b) => a + b, 0)
    const most = size.indexOf(Math.max(...size))
    size.forEach((k, i) => { if (i === most || (total && k / total >= 0.15)) out[i].push(n + 1) })
  })
  return out
}

/** 这些段落在哪几页：给终审挑出要重看的页。 */
export function pagesWith(markdown: string, texts: string[], wanted: (block: string) => boolean): number[] {
  const blocks = splitParagraphs(markdown)
  const list = matchPages(markdown, texts)
  const blind = list.every((p) => p.guessed) // 整篇扫描件：只能按估的来
  return list.flatMap(({ rows, guessed }, n) => ((blind || !guessed) && rows.some((i) => wanted(blocks[i])) ? [n + 1] : []))
}
