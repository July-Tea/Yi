/** 全局查找的匹配与摘句（纯函数，主进程与界面共用）。 */
import { compile, type Hit, type SearchOptions } from './search'

export type Side = 'source' | 'translated' | 'note' | 'comment'
/** 命中的一段。parts 是去掉标记后的摘句：普通文字与命中文字交替，奇数项是命中的。 */
export interface FoundPlace { side: Side; row: number; count: number; parts: string[]; /** 命中在评论里时是哪条批注 */ mark?: string }
export interface FoundDoc {
  id: string
  /** 命中多少处 */
  count: number
  /** 命中多少段；places 最多给 MAX_PLACES 段 */
  total: number
  places: FoundPlace[]
}
export interface LibraryQuery { query: string; caseSensitive: boolean; wholeWord: boolean }

export const MAX_PLACES = 100

const options = (q: LibraryQuery): SearchOptions => ({ caseSensitive: q.caseSensitive, wholeWord: q.wholeWord, regex: false })
export const matcher = (q: LibraryQuery) => compile(q.query, options(q)).find

/** 单个字母、数字到处都是，不值得翻全文；单个汉字可以。 */
export const searchable = (query: string) => query.length > 1 || /[^\x00-\x7f]/.test(query)

/** 读者看不见的部分：HTML 标签、图片和链接的地址（连同笔记出处带着的原话）。 */
const HIDDEN = /<\/?[a-z][^>]*>|\]\((?:"[^"\n]*"|[^)"\n])*\)/gi

/** 一段里的命中，不算标签名和地址里的。 */
export function hitsIn(block: string, find: (text: string) => Hit[]): Hit[] {
  const hits = find(block)
  if (!hits.length) return hits
  const hidden = [...block.matchAll(HIDDEN)].map((m) => [m.index, m.index + m[0].length])
  return hidden.length ? hits.filter((h) => !hidden.some(([from, to]) => h.start < to && h.end > from)) : hits
}

const OPEN = '\ue000'
const CLOSE = '\ue001'
const LEAD = 22
const LENGTH = 180

/** 从第一处命中前一点开始摘一句，去掉 Markdown 标记。 */
export function excerpt(block: string, hits: Hit[]): string[] {
  let marked = ''
  let at = 0
  for (const h of hits) {
    marked += block.slice(at, h.start) + OPEN + block.slice(h.start, h.end) + CLOSE
    at = h.end
    if (h.start - hits[0].start > LENGTH * 4) break // 只摘一句，后面的用不上
  }
  marked += block.slice(at, at + LENGTH * 4)
  const plain = marked
    .replace(/!?\[([^\]]*)\]\((?:"[^"\n]*"|[^)"\n])*\)/g, '$1')
    .replace(/<\/?[a-z][^>]*>/gi, ' ')
    .replace(/^\s*(?:#{1,6}\s+|>\s?|[-*+]\s+(?=\S))/gm, '')
    .replace(/^[\s|:-]+$/gm, ' ').replace(/\*\*|__|`|\$\$?/g, '').replace(/\|/g, ' ')
    .replace(/\s+/g, ' ').trim()
  const first = Math.max(0, plain.indexOf(OPEN))
  let from = Math.max(0, first - LEAD)
  // 不从半个英文单词开始
  if (from && /[\w-]/.test(plain[from - 1]) && /[\w-]/.test(plain[from])) {
    const space = plain.indexOf(' ', from)
    from = space >= 0 && space < first ? space + 1 : first
  }
  let text = plain.slice(from, from + LENGTH)
  if (text.lastIndexOf(OPEN) > text.lastIndexOf(CLOSE)) text += CLOSE
  const parts = text.split(/[\ue000\ue001]/)
  if (from) parts[0] = '…' + parts[0].trimStart()
  return parts
}

/** 一批段落（下标即段号）里命中的段。 */
export function searchBlocks(blocks: (string | null)[], side: Side, find: (text: string) => Hit[]): FoundPlace[] {
  let listed = 0
  return blocks.flatMap((block, row) => {
    const hits = block ? hitsIn(block, find) : []
    // 超出 MAX_PLACES 的不会列出来，只计数
    return hits.length ? [{ side, row, count: hits.length, parts: listed++ < MAX_PLACES ? excerpt(block!, hits) : [] }] : []
  })
}

/** 稿子在搜索之后又改过时，找离原来那一段最近的命中；没有为 -1。 */
export function nearestRow(blocks: (string | null)[], row: number, find: (text: string) => Hit[]): number {
  const ok = (i: number) => !!blocks[i] && hitsIn(blocks[i]!, find).length > 0
  for (let d = 0; d < blocks.length + row; d++) {
    if (ok(row - d)) return row - d
    if (ok(row + d)) return row + d
  }
  return -1
}
