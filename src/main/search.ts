/** 全局查找：逐篇读磁盘上的稿子和译文。文件没变就沿用上次分好的段，不另建索引。 */
import { readFile, stat } from 'node:fs/promises'
import type { FoundDoc, LibraryQuery } from '@shared/library-search'
import { MAX_PLACES, matcher, searchable, searchBlocks } from '@shared/library-search'
import { splitParagraphs } from '@shared/paragraphs'
import { docPath } from './library'
import { buildRows, pairFiles, type PairRecord } from './pairing'

/** 一篇分好的段；译文与原文同一套段号，没有译文或原样保留的段为 null */
interface Parsed { stamp: string; source: string[]; translated: (string | null)[] }
let cache = new Map<string, Parsed>()
let latest = 0

const stampOf = (path: string) => stat(path).then((s) => `${s.mtimeMs}:${s.size}`, () => '-')

async function load(id: string, file: string): Promise<Parsed | null> {
  const paths = await Promise.all([docPath(id, file), docPath(id, pairFiles(file).record)])
  const stamp = (await Promise.all(paths.map(stampOf))).join('/')
  const known = cache.get(id + '/' + file)
  if (known?.stamp === stamp) return known
  const [text, saved] = await Promise.all(paths.map((p) => readFile(p, 'utf8').catch(() => null)))
  if (text === null) return null
  let record: PairRecord | null = null
  try { record = saved ? JSON.parse(saved) : null } catch { /* 记录损坏：只查原文 */ }
  return {
    stamp,
    source: splitParagraphs(text),
    translated: record?.entries ? buildRows(text, record, false).map((r) => (r.verbatim ? null : r.translation)) : []
  }
}

/** 又来了新的查询时，旧的查到一半就停，返回 null。 */
export async function searchLibrary(docs: { id: string; file: string }[], query: LibraryQuery): Promise<FoundDoc[] | null> {
  const turn = ++latest
  if (!searchable(query.query)) return []
  const find = matcher(query)
  const out: FoundDoc[] = []
  for (const { id, file } of docs) {
    const doc = await load(id, file)
    if (doc) cache.set(id + '/' + file, doc)
    if (turn !== latest) return null
    if (!doc) continue
    const places = [...searchBlocks(doc.source, 'source', find), ...searchBlocks(doc.translated, 'translated', find)]
    if (!places.length) continue
    // 同一段的原文和译文挨在一起
    places.sort((a, b) => a.row - b.row || (a.side === 'source' ? -1 : 1))
    out.push({ id, count: places.reduce((n, p) => n + p.count, 0), total: places.length, places: places.slice(0, MAX_PLACES) })
  }
  // 删掉的文档不留在内存里
  const alive = new Set(docs.map((d) => d.id + '/' + d.file))
  cache = new Map([...cache].filter(([key]) => alive.has(key)))
  return out
}
