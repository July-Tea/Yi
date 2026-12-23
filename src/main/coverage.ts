/**
 * 反向查漏：把 PDF 文字层从头到尾在稿子里找一遍，找不到的连续文字列出来。
 * 提取时就丢掉的内容，拿稿子和提取稿比是看不出来的，只有从原页往回找才知道。
 * 不调用模型、不改稿子，只当线索：图里的字、版权声明也会列进来，由 Agent 看原页判断。扫描件没有文字层，查不了。
 */
import { splitParagraphs } from '@shared/paragraphs'
import { tokens } from './verify'

export interface Missing {
  page: number
  /** 原页上的这段文字（截到一定长度） */
  text: string
  /** 大约该在稿子的哪一段后面；开头就缺的是 -1 */
  after: number
}

const MIN = 6
const MIN_CJK = 12
const MAX = 40
const HAN = /\p{Script=Han}/u
const CONTACT = /corresponding author|e-?mail|correspondence (?:to|should)|通讯作者|通讯地址|downloaded from|all rights reserved|creative commons|版权所有/i

/** 行尾断词接上；其余照旧 */
const joined = (s: string) => s.normalize('NFKC').replace(/(\p{L})-\s*\n\s*(?=\p{Ll})/gu, '$1')
const letters = (s: string) => s.toLowerCase().replace(/[\d\s\p{P}\p{S}]+/gu, '')

/** 几页上重复出现的行：页眉页脚。 */
function running(pages: string[]): Set<string> {
  const seen = new Map<string, number>()
  for (const p of pages) for (const l of new Set(p.split('\n').map(letters))) if (l.length > 2) seen.set(l, (seen.get(l) ?? 0) + 1)
  const enough = Math.max(3, pages.length * 0.2)
  return new Set([...seen].filter(([, n]) => n >= enough).map(([l]) => l))
}

/** pages[i] 是第 i + 1 页的文字，每行一换行。 */
export function findMissing(markdown: string, pages: string[]): Missing[] {
  const blocks = splitParagraphs(markdown)
  const bags = blocks.map((b) => tokens(b))
  /** 连着的三个词 → 在哪几段（取第一处） */
  const where = new Map<string, number>()
  const flat = bags.flatMap((list, i) => list.map((t) => ({ t, i })))
  for (let k = 0; k + 2 < flat.length; k++) {
    const key = `${flat[k].t} ${flat[k + 1].t} ${flat[k + 2].t}`
    if (!where.has(key)) where.set(key, flat[k + 2].i)
  }
  const sets = bags.map((b) => new Set(b))
  const noise = running(pages)
  const out: Missing[] = []
  let anchor = -1
  for (const [index, page] of pages.entries()) {
    if ((page.match(/\.{5,}|(?:\. ){4,}/g)?.length ?? 0) >= 3) continue // 目录
    const kept = page.split('\n').filter((l) => !noise.has(letters(l))).join('\n')
    const list = tokens(joined(kept))
    const found = new Array<boolean>(list.length).fill(false)
    const at = new Array<number>(list.length).fill(-1)
    for (let k = 0; k + 2 < list.length; k++) {
      const hit = where.get(`${list[k]} ${list[k + 1]} ${list[k + 2]}`)
      if (hit !== undefined) for (const x of [k, k + 1, k + 2]) (found[x] = true), (at[x] = hit)
    }
    for (let k = 0; k < list.length; ) {
      if (found[k]) { anchor = at[k++]; continue }
      // 中间零星对上一两个词的，算同一段
      let end = k
      for (let gap = 0, x = k; x < list.length && gap <= 2; x++) if (found[x]) gap++; else (gap = 0), (end = x)
      const piece = list.slice(k, end + 1)
      k = end + 1
      const cjk = piece.filter((t) => HAN.test(t)).length
      const long = piece.filter((t) => t.length >= 4 && /^\p{L}+$/u.test(t)).length
      if (cjk > piece.length / 2 ? piece.length < MIN_CJK : piece.length < MIN || long < 4) continue
      const text = piece.join(cjk > piece.length / 2 ? '' : ' ')
      if (CONTACT.test(text)) continue
      // 顺序不同但内容都在某一段里（多行的表格单元格常这样）
      const want = [...new Set(piece)]
      if (sets.some((s) => want.filter((t) => s.has(t)).length >= want.length * 0.85)) continue
      out.push({ page: index + 1, text: text.slice(0, 240), after: anchor })
      if (out.length >= MAX) return out
    }
  }
  return out
}

export const describeMissing = (list: Missing[]): string[] => list.map((m) => `第 ${m.page} 页：${m.text.slice(0, 160)}`)
