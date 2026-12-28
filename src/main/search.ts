/** 全局查找：逐篇读磁盘上的稿子、译文、笔记和批注评论。文件没变就沿用上次分好的段，不另建索引。 */
import { readFile, stat } from 'node:fs/promises'
import type { FoundDoc, LibraryQuery } from '@shared/library-search'
import { MAX_PLACES, matcher, searchable, searchBlocks } from '@shared/library-search'
import { stripCaption } from '@shared/captions'
import { markerOf, stripSize } from '@shared/columns'
import { splitParagraphs } from '@shared/paragraphs'
import { noteBlocks } from '@shared/note-blocks'
import { readMarks } from '@shared/marks'
import { docPath, NOTES_FILE } from './library'
import { buildRows, pairFiles, type PairRecord } from './pairing'

/** 一篇分好的段；译文与原文同一套段号，没有译文或原样保留的段为 null */
interface Parsed { stamp: string; source: string[]; translated: (string | null)[]; notes: string[]; comments: { mark: string; text: string }[] }
let cache = new Map<string, Parsed>()
let latest = 0
/** 上一次查完的结果，供接着打字时缩小范围 */
let last: { list: string; query: LibraryQuery; at: number; hit: Set<string> } | null = null

const stampOf = (path: string) => stat(path).then((s) => `${s.mtimeMs}:${s.size}`, () => '-')

async function load(id: string, file: string): Promise<Parsed | null> {
  const paths = await Promise.all([file, pairFiles(file).record, NOTES_FILE, 'annotations.json'].map((name) => docPath(id, name)))
  const stamp = (await Promise.all(paths.map(stampOf))).join('/')
  const known = cache.get(id + '/' + file)
  if (known?.stamp === stamp) return known
  const [text, saved, notes, marks] = await Promise.all(paths.map((p) => readFile(p, 'utf8').catch(() => null)))
  if (text === null) return null
  let record: PairRecord | null = null
  try { record = saved ? JSON.parse(saved) : null } catch { /* 记录损坏：只查原文 */ }
  let comments: Parsed['comments'] = []
  try { comments = marks ? readMarks(JSON.parse(marks)).flatMap((m) => m.comments.map((c) => ({ mark: m.id, text: c.text }))) : [] } catch { /* 批注损坏：不查评论 */ }
  return {
    stamp,
    notes: notes ? noteBlocks(notes).map((b) => notes.slice(b.from, b.to)) : [],
    comments,
    source: splitParagraphs(text).map((b) => (markerOf(b) ? '' : stripCaption(stripSize(b)))),
    translated: record?.entries ? buildRows(text, record, false).map((r) => (r.verbatim ? null : r.translation && stripCaption(r.translation))) : []
  }
}

type Target = { id: string; file: string }
/** 几篇一起读，按原来的顺序逐篇交出去；go 返回假就不再读新的。 */
function loadAll(docs: Target[], go: () => boolean): Promise<Parsed | null>[] {
  const lanes = Array.from({ length: 12 }, () => Promise.resolve<unknown>(null))
  return docs.map(({ id, file }, i) => {
    const job = lanes[i % lanes.length].then(async () => {
      if (!go()) return null
      const doc = await load(id, file)
      if (doc) cache.set(id + '/' + file, doc)
      return doc
    })
    lanes[i % lanes.length] = job.catch(() => null)
    return job
  })
}

/** 刚点进搜索框就先读好，等打完字直接查。 */
export async function warmSearch(docs: Target[]): Promise<void> {
  const turn = latest
  await Promise.allSettled(loadAll(docs, () => turn === latest))
}

/** 又来了新的查询时，旧的查到一半就停，返回 null。 */
export async function searchLibrary(docs: { id: string; file: string }[], query: LibraryQuery): Promise<FoundDoc[] | null> {
  const turn = ++latest
  if (!searchable(query.query)) return []
  const find = matcher(query)
  const out: FoundDoc[] = []
  // 接着往后打字：命中只会变少，只翻上一次命中的几篇。隔久了或换了选项就从头查，免得漏掉刚改过的
  const list = docs.map((d) => d.id + '/' + d.file).join('|')
  const narrower = last && last.list === list && Date.now() - last.at < 4000 && !query.wholeWord && !last.query.wholeWord &&
    last.query.caseSensitive === query.caseSensitive && query.query.length > last.query.query.length && query.query.startsWith(last.query.query)
  const hit = narrower ? last!.hit : null
  const all = docs
  if (hit) docs = docs.filter((d) => hit.has(d.id))
  const loading = loadAll(docs, () => turn === latest)
  loading.forEach((job) => job.catch(() => null)) // 中途停下时，没等到的失败不算未处理
  for (const [i, { id }] of docs.entries()) {
    const doc = await loading[i]
    if (turn !== latest) return null
    if (!doc) continue
    const body = [...searchBlocks(doc.source, 'source', find), ...searchBlocks(doc.translated, 'translated', find)]
    // 同一段的原文和译文挨在一起
    body.sort((a, b) => a.row - b.row || (a.side === 'source' ? -1 : 1))
    // 自己写的排在论文前面
    const places = [
      ...searchBlocks(doc.notes, 'note', find),
      ...searchBlocks(doc.comments.map((c) => c.text), 'comment', find).map((p) => ({ ...p, mark: doc.comments[p.row].mark })),
      ...body
    ]
    if (!places.length) continue
    out.push({ id, count: places.reduce((n, p) => n + p.count, 0), total: places.length, places: places.slice(0, MAX_PLACES) })
  }
  // 删掉的文档不留在内存里
  const alive = new Set(all.map((d) => d.id + '/' + d.file))
  cache = new Map([...cache].filter(([key]) => alive.has(key)))
  last = { list, query, at: narrower ? last!.at : Date.now(), hit: new Set(out.map((d) => d.id)) }
  return out
}
