/** 悬停预览用的索引：脚注、参考文献条目、图和表。全部从当前显示的 Markdown 段落里认，认不出就不给预览。 */

import { captionOf } from './captions'
import { sidesIn } from './columns'

export type Work = { author: string; year: string; entry: string }

export type RefIndex = {
  /** 脚注：标记 → 内容 */
  notes: Map<string, string>
  /** 用旧写法（<sup>1</sup> …）定义的脚注标记：正文里的裸上标只对它们生效 */
  legacy: Set<string>
  /** 参考文献：编号 → 条目 */
  refs: Map<number, string>
  /** 参考文献：第一作者 + 年份（作者–年份式引用） */
  works: Work[]
  /** 图表：'fig1' / 'tab2' → 图（表）连同题注 */
  figures: Map<string, string>
}

const NOTE = /^(?:\[\^([^\]\s]+)\][:：]|<sup>(\d{1,3})<\/sup>(?=[ \t]))[ \t]*/
const REFERENCES = /^#{1,6}\s*(?:\d+\.?\s*)?(?:references?|bibliography|works cited|literature cited|参考文献|参考资料)/i
const ENTRY = /^\s*(?:[-*+]\s+)?(?:\\?\[(\d{1,4})\\?\]|<sup>(\d{1,4})<\/sup>|(\d{1,4})[.)](?=\s))\s*(.*)$/
/* 题注：块首（允许引用符、加粗）的编号，后面必须是分隔符或换行——「Table 1 displays …」是正文 */
const CAPTION = /^[ \t]*(?:>[ \t]*|#{1,6}[ \t]*|<[^>\n]+>[ \t]*|\*{1,3}|_{1,2})*(Figure|FIGURE|Fig\.?|FIG\.?|Table|TABLE|Algorithm|ALGORITHM|Box|BOX|Scheme|SCHEME|Exhibit|EXHIBIT|附图|附表|图|表|算法)[ \t]*((?:[A-Z][.-]?)?\d{1,3}[a-z]?)(?![\d.]\d)(?:[ \t]*(?:[.:：|、。．—–]|\*\*|__)|[ \t]*(?=\n|$)|(?<=[图表][ \t]*\d{1,3}[a-z]?)[ \t]+(?=[^\n]{0,60}(?:\n|$)))/
const IMAGE_LINE = /^[ \t]*(?:>[ \t]*)?(?:!\[[^\]]*\]\([^)]*\)|<img\b[^>]*>|<\/?(?:p|div|figure|center)\b[^>]*>)[ \t]*$/i
const IMAGE = /^(?:\s*(?:!\[[^\]]*\]\([^)]*\)|<img\b[^>]*>|<\/?(?:p|div|figure|center)\b[^>]*>))+\s*$/i
const TABLE = /(?:^|\n)[ \t]*(?:<table\b|\|[^\n]*\n[ \t]*\|?[ \t]*:?-{2,})/i
const YEAR = /(?<!\d)(?:19|20)\d{2}[a-z]?(?!\d)/

const KEYS: [RegExp, string][] = [[/^(?:t|表)/i, 'tab'], [/^附表/, 'xtab'], [/^附图/, 'xfig'], [/^(?:alg|算法)/i, 'alg'], [/^box/i, 'box'], [/^sch/i, 'sch'], [/^exh/i, 'exh']]
export const figureKey = (label: string, number: string) => (KEYS.find(([rx]) => rx.test(label))?.[1] ?? 'fig') + number.replace(/[.-]/g, '').toLowerCase()

export function buildIndex(blocks: string[]): RefIndex {
  const index: RefIndex = { notes: new Map(), legacy: new Set(), refs: new Map(), works: [], figures: new Map() }
  const withAsset = new Set<string>()

  for (const block of blocks) {
    // 一个块里可能连着几条 [^N]:
    for (const part of block.trimStart().split(/\n(?=\[\^[^\]\s]+\][:：])/)) {
      const note = NOTE.exec(part)
      if (!note) continue
      const label = (note[1] ?? note[2]).toLowerCase()
      index.notes.set(label, part.slice(note[0].length))
      if (note[2]) index.legacy.add(label)
    }
  }

  // 参考文献：有「References」标题就只看它后面；没有就只认后半篇里 [n] 开头的行
  const heading = blocks.reduce((last, b, i) => (REFERENCES.test(b.trim()) ? i : last), -1)
  const from = heading >= 0 ? heading : Math.floor(blocks.length / 2)
  const entries: string[] = []
  let open: number | null = null
  for (const block of blocks.slice(from)) {
    if (NOTE.test(block.trimStart())) continue
    if (heading >= 0 && /^#{1,6}\s/.test(block) && !REFERENCES.test(block)) break // 到附录之类的下一节为止
    open = null
    block.split('\n').forEach((line, n) => {
      if (!line.trim() || REFERENCES.test(line)) return
      const entry = ENTRY.exec(line)
      if (entry && (heading >= 0 || /^\s*(?:[-*+]\s+)?\\?\[/.test(line))) {
        open = Number(entry[1] ?? entry[2] ?? entry[3])
        index.refs.set(open, entry[4])
      } else if (open !== null) index.refs.set(open, `${index.refs.get(open)} ${line.trim()}`)
      if (heading < 0) return
      // 无编号的条目：每段一条，或段内每个列表项、每个像开头的行一条
      const starts = n === 0 || /^\s*[-*+]\s/.test(line) || /^\\?\[|^\p{Lu}[^]{0,160}?(?:19|20)\d{2}/u.test(line)
      if (starts || !entries.length) entries.push(line.trim().replace(/^[-*+]\s+/, ''))
      else entries[entries.length - 1] += ` ${line.trim()}`
    })
  }
  for (const entry of entries) {
    const label = /^\\?\[([^\]\d][^\]]*?(?:19|20)\d{2}[a-z]?)\\?\]/.exec(entry)?.[1]
    const year = YEAR.exec(label ?? entry)?.[0]
    // 「——. 1996.」表示与上一条同一作者
    const author = /^[—–_-]{2,}/.test(entry)
      ? index.works.at(-1)?.author
      : (label ?? entry).replace(/\*/g, '').split(/,|\(|\[|\.\s|\s&\s|\sand\s|\set al\b|\s(?=(?:19|20)\d{2})/)[0]
        .replace(/(?:\s+\p{Lu}\.?){1,3}$/u, '').replace(/\.+$/, '').trim() // 「Lettmayr C.」「ONS.」只留姓
    if (year && author && author.length > 1 && author.length < 60 && /^\p{Lu}|^(?:van|von|de|del|da|di|le|la)\s/u.test(author)) index.works.push({ author, year, entry })
  }

  const sides = sidesIn(blocks)
  blocks.forEach((block, i) => {
    const lines = block.split('\n')
    const skip = lines.findIndex((l) => !IMAGE_LINE.test(l)) // 图和题注可能在同一块里
    const body = lines.slice(Math.max(0, skip)).join('\n')
    const caption = CAPTION.exec(body)
    if (!caption) return
    const key = figureKey(caption[1], caption[2])
    const table = /^x?tab/.test(key)
    const mixed = !/^x?(?:tab|fig)/.test(key) // Exhibit、Box、Algorithm 里可能是图，也可能是表、代码
    const starts = (b: string) => TABLE.test(b) && b.trimStart().search(TABLE) === 0
    const code = (b: string) => /^(?:```|~~~)/.test(b)
    const has = (b: string) => (mixed && (starts(b) || code(b))) || (table ? TABLE.test(b) : IMAGE.test(b) || /!\[[^\]]*\]\(|<img\b/i.test(b))
    let parts = [block]
    let found = has(block)
    let end = i
    if (!found) {
      // 图通常在题注上面，表通常在下面；编号独占一行的（**FIGURE 1**）内容一定在下面
      const alone = !body.split('\n')[0].slice(caption[0].length).replace(/[*_\s.]/g, '')
      const next = blocks[i + 1] ?? ''
      const below = sides[i] === 'above' || (sides[i] !== 'below' && (table || alone)) || (mixed && (starts(next) || code(next))) // 算法、文本框的题注下面紧跟着代码或表格，就是它的
      for (const step of below ? [1, -1] : [-1, 1]) {
        const near: string[] = []
        let j = i + step
        // 编号和图表之间可能隔着一行小标题
        if (step > 0 && blocks[j] !== undefined && !has(blocks[j]) && blocks[j].length < 200 && !CAPTION.test(blocks[j]) && blocks[j + 1] !== undefined && has(blocks[j + 1])) near.push(blocks[j++])
        const bare = (b: string) => (mixed && (starts(b) || code(b))) || (table ? starts(b) : IMAGE.test(b))
        while (blocks[j] !== undefined && bare(blocks[j])) {
          step < 0 ? near.unshift(blocks[j]) : near.push(blocks[j])
          j += step
          found = true
        }
        if (found) { parts = step < 0 ? [...near, block] : [block, ...near]; end = step < 0 ? i : j - 1; break }
      }
    }
    // 图表下面的附注一起带上
    if (found) while (blocks[end + 1] !== undefined && captionOf(blocks[end + 1])?.kind === 'note') parts.push(blocks[++end])
    // 同一个编号出现多处时，带着图表的那处才算数
    if (!index.figures.has(key) || (found && !withAsset.has(key))) {
      index.figures.set(key, parts.join('\n\n'))
      if (found) withAsset.add(key)
    }
  })
  return index
}

/** 作者与年份之间只允许这些东西：其他作者、等人、括号、同一作者的其他年份。 */
const BETWEEN = /^(?:['’]s)?(?:\s*(?:,|，|、|&|和|与|及)|\s+and\b|\s*et\.? al\.?|\s*等人?|\s*及其同事|\s+and colleagues|\s*\p{Lu}\.|\s*\p{Lu}[\p{L}'’-]+|\s*(?:van|von|de|der)\b|\s*[（(\[]|[\s,，]*(?:19|20)\d{2}[a-z]?)*[\s,，]*[（(\[]?\s*$/u

const sameYear = (listed: string, cited: string) => listed === cited || (listed.length === 4 && cited.startsWith(listed))

/** 一段文字里的作者–年份引用。只认参考文献里确实有的「第一作者 + 年份」。 */
export function findCitations(text: string, works: Work[]): { start: number; end: number; entries: string[] }[] {
  const out: { start: number; end: number; entries: string[] }[] = []
  if (!works.length) return out
  const authors = [...new Set(works.map((w) => w.author))]
  for (const m of text.matchAll(new RegExp(YEAR, 'g'))) {
    const floor = Math.max(0, m.index - 120)
    const lead = text.slice(floor, m.index)
    let best: { at: number; author: string } | null = null
    for (const author of authors) {
      if (!works.some((w) => w.author === author && sameYear(w.year, m[0]))) continue
      const at = lead.toLowerCase().lastIndexOf(author.toLowerCase()) // CEDEFOP 与 Cedefop 是同一个
      if (at >= 0 && /^\p{Ll}/u.test(lead[at]) && !/^\p{Ll}/u.test(author)) continue
      if (at < 0 || /\p{L}/u.test(lead[at - 1] ?? '') && /[A-Za-z]/.test(author[0]) && /[A-Za-z]/.test(lead[at - 1]) || !BETWEEN.test(lead.slice(at + author.length))) continue
      if (!best || at < best.at) best = { at, author } // 最靠前的才是第一作者
    }
    if (!best) continue
    let hits = works.filter((w) => w.author === best.author && w.year === m[0])
    if (!hits.length) hits = works.filter((w) => w.author === best.author && sameYear(w.year, m[0]))
    // 同一第一作者同年多篇：用引用里写出的合作者区分
    const others = lead.slice(best.at + best.author.length).match(/\p{Lu}[\p{L}'’-]{2,}/gu) ?? []
    const narrowed = hits.filter((w) => others.every((o) => w.entry.includes(o)))
    if (narrowed.length) hits = narrowed
    out.push({ start: floor + best.at, end: m.index + m[0].length, entries: hits.map((w) => w.entry) })
  }
  return out
}

/** 引用标记里的编号：'3, 5–7' → [3,5,6,7]。范围过大当作不是引用。 */
export function citationNumbers(body: string): number[] {
  const out: number[] = []
  for (const part of body.split(/[,，]/)) {
    const range = /^\s*(\d{1,4})\s*(?:[–—-]\s*(\d{1,4}))?\s*$/.exec(part)
    if (!range) return []
    const a = Number(range[1])
    const b = Number(range[2] ?? a)
    if (b < a || b - a > 30) return []
    for (let n = a; n <= b; n++) out.push(n)
  }
  return out
}
