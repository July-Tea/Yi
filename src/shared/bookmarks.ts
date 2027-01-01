/**
 * 书签：预览页里「我要回到这里」的段落。存在文档文件夹的 bookmarks.json 里，不写进稿子。
 * 记的是原文那一段和前后各一小段文字，找回的办法和批注一样；段号在原文和译文里是同一个，两边看到的是同一个书签。
 */
import { anchorOf, haystack, locateMark, type Mark } from './marks'

export type Bookmark = Pick<Mark, 'quote' | 'prefix' | 'suffix' | 'pos'> & {
  id: string
  /** 改过的名字；没有就用段落开头 */
  name?: string
}

/** 磁盘上读回来的：不合格的条目丢掉。 */
export function readBookmarks(raw: unknown): Bookmark[] {
  if (!Array.isArray(raw)) return []
  return raw.flatMap((b): Bookmark[] => (typeof b?.id !== 'string' || typeof b.quote !== 'string' || !b.quote ? [] : [{
    id: b.id, quote: b.quote, prefix: String(b.prefix ?? ''), suffix: String(b.suffix ?? ''), pos: Number.isFinite(b.pos) ? b.pos : 0,
    ...(typeof b.name === 'string' && b.name && { name: b.name })
  }]))
}

/** 一份稿子的各段：记书签、找书签都对着它。 */
export function bookmarkPage(blocks: string[]) {
  const starts: number[] = []
  let at = 0
  for (const block of blocks) { starts.push(at); at += block.length + 2 }
  const text = blocks.join('\n\n')
  const hay = haystack(text)
  return {
    anchor: (row: number) => anchorOf(text, starts[row], starts[row] + blocks[row].length),
    /** 书签现在在第几段；找不到为 null */
    row(mark: Bookmark): number | null {
      const hit = locateMark(hay, mark)
      if (!hit) return null
      let row = 0
      while (row + 1 < starts.length && starts[row + 1] <= hit.start) row++
      return row
    }
  }
}
