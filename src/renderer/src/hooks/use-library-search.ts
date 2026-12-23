/** 侧边栏的查找：标题与作者当场比对，正文和译文由主进程翻。两边一起换上，树不会先塌掉再长回来。 */
import { useEffect, useMemo, useRef, useState } from 'react'
import { toast } from 'sonner'
import { matcher, searchable, type FoundDoc, type LibraryQuery } from '@shared/library-search'
import type { DocRecord } from '@shared/types'

const KEY = 'yi.search'
const DELAY = 40
type Options = Pick<LibraryQuery, 'caseSensitive' | 'wholeWord'>
const saved = (): Options => {
  const none = { caseSensitive: false, wholeWord: false }
  try { return { ...none, ...JSON.parse(localStorage.getItem(KEY) ?? '{}') } } catch { return none }
}

export interface LibrarySearch extends LibraryQuery { found: Map<string, FoundDoc>; matches(doc: DocRecord): boolean }

/** 能打开阅读的才翻正文 */
const readable = (d: DocRecord) => (d.stage === 'ready' || d.stage === 'imported') && !!d.primary

export function useLibrarySearch(docs: DocRecord[]) {
  const [query, setQuery] = useState('')
  const [options, setOptions] = useState(saved)
  const [composing, setComposing] = useState(false)
  const [again, setAgain] = useState(0)
  const [result, setResult] = useState<LibrarySearch | null>(null)
  useEffect(() => localStorage.setItem(KEY, JSON.stringify(options)), [options])

  const list = useRef(docs)
  list.current = docs
  const version = useMemo(() => docs.filter(readable).map((d) => `${d.id}:${d.updated}:${d.translated}`).sort().join('|'), [docs])
  const term = query.trim()
  const targets = () => list.current.filter(readable).map((d) => ({ id: d.id, file: d.primary! }))
  useEffect(() => {
    if (!term) { setResult(null); return }
    if (composing) return // 拼音还没上屏
    let stale = false
    const timer = window.setTimeout(async () => {
      const q = { query: term, ...options }
      const find = matcher(q)
      let found: FoundDoc[] | null = []
      if (searchable(term)) {
        try {
          found = await window.yi.search.library(targets(), q)
        } catch { toast.error('正文没有查成，只列出标题匹配的文档', { id: KEY }) }
      }
      if (stale || !found) return
      const map = new Map(found.map((f) => [f.id, f]))
      setResult({ ...q, found: map, matches: (d) => map.has(d.id) || [d.title, ...(d.paper?.authors ?? []), d.paper?.year, d.paper?.venue, d.paper?.doi].some((v) => v != null && find(String(v)).length > 0) })
    }, DELAY)
    return () => { stale = true; window.clearTimeout(timer) }
  }, [term, options, composing, version, again])

  return {
    query, setQuery, setComposing, options, result,
    toggle: (name: keyof Options) => setOptions((o) => ({ ...o, [name]: !o[name] })),
    /** 点进搜索框时先把正文读好 */
    warm: () => void window.yi.search.warm(targets()).catch(() => {}),
    /** 稿子可能改过，按同样的词再查一遍 */
    refresh: () => setAgain((n) => n + 1)
  }
}
