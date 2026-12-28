/** 笔记里的引用在界面这边：每条原话在稿子哪一段、哪一节、第几页。稿子变了重新认，页码问主进程要。 */
import { useEffect, useSyncExternalStore } from 'react'
import { citeDoc, inShown, placeLabel, placeWords, sourceOf, wholeOf, type CiteDoc, type CiteLink, type CiteSpot } from '@shared/cite'
import type { Mark } from '@shared/marks'
import { loaded, loadMarks, markOf } from '@/lib/marks'

type Near = Partial<Pick<Mark, 'prefix' | 'suffix' | 'pos'>>
interface Paper { source: string; translated: string; /** 预览现在显示译文 */ inTranslation: boolean; docs?: CiteDoc[]; spots: Map<string, Found | null> }
interface Found { spot: CiteSpot; /** 问页码用的原文 */ ask: string[] }
const papers = new Map<string, Paper>()
/** 页码：文档 → 原文里的话 → 第几页；undefined 是还在问 */
const pages = new Map<string, Map<string, number | null | undefined>>()
const listeners = new Set<() => void>()
let version = 0
const notify = () => { version++; listeners.forEach((l) => l()) }
loaded.add(notify)
export const onCites = (l: () => void) => { listeners.add(l); return () => void listeners.delete(l) }
export const useCites = () => useSyncExternalStore(onCites, () => version)

/** 稿子现在的样子。连着打字时隔一会儿才重新认一遍 */
export function useCiteSource(id: string, source: string | null, translated: string, inTranslation: boolean) {
  useEffect(() => {
    if (source === null) return
    const put = () => {
      const was = papers.get(id)
      if (was?.source === source && was.translated === translated && was.inTranslation === inTranslation) return
      papers.set(id, { source, translated, inTranslation, spots: new Map() })
      if (papers.size > 3) papers.delete(papers.keys().next().value!)
      notify()
    }
    if (!papers.has(id) || papers.get(id)!.inTranslation !== inTranslation) return put()
    const timer = window.setTimeout(put, 500)
    return () => window.clearTimeout(timer)
  }, [id, source, translated, inTranslation])
}

function find(id: string, quote: string, near?: Near): Found | null {
  const paper = papers.get(id)
  if (!paper) return null
  const key = quote + '\0' + (near?.pos ?? '')
  const had = paper.spots.get(key)
  if (had !== undefined) return had
  // 眼前的语言放在前面：卡片上的字、出处里的章节名都照它
  paper.docs ??= (paper.inTranslation ? [paper.translated, paper.source] : [paper.source, paper.translated]).filter(Boolean).map(citeDoc)
  const [shown, other] = paper.docs
  const spot = shown ? inShown(shown, other ?? null, quote, near) : null
  let found: Found | null = null
  if (spot) {
    // 页码拿两种语言的同一处去问：PDF 里只有原文
    found = { spot, ask: [wholeOf(spot.sentences), (other && sourceOf(shown, other, spot)) || ''].filter(Boolean) }
  }
  paper.spots.set(key, found)
  return found
}

let asking = new Map<string, Set<string>>()
function pageOf(id: string, texts: string[]): number | null | undefined {
  let mine = pages.get(id)
  if (!mine) pages.set(id, (mine = new Map()))
  const fresh = texts.filter((t) => !mine.has(t))
  if (fresh.length) {
    if (!asking.size) queueMicrotask(() => {
      const jobs = asking
      asking = new Map()
      for (const [doc, set] of jobs) {
        const list = [...set]
        void window.yi.notes.pages(doc, list).catch(() => list.map(() => null)).then((got) => { list.forEach((t, i) => pages.get(doc)!.set(t, got[i])); notify() })
      }
    })
    if (!asking.has(id)) asking.set(id, new Set())
    for (const t of fresh) { mine.set(t, undefined); asking.get(id)!.add(t) }
  }
  const known = texts.map((t) => mine.get(t))
  return known.find((n) => n) ?? (known.includes(undefined) ? undefined : null)
}

export interface CiteInfo {
  quote: string
  spot: CiteSpot | null
  /** 小出处上的字 */
  label: string
  /** 稿子里没有这句话 */
  lost: boolean
  /** 「3.2.1 缩放点积注意力，第 4 页」 */
  where: string
}
/** 这条引用现在怎么显示。页码还没问到时先用已有的，问到了会通知 */
export function citeInfo(id: string, cite: Pick<CiteLink, 'quote' | 'href' | 'label'>): CiteInfo {
  const mark = cite.href.startsWith('#mark-') ? markOf(id, cite.href.slice(6)) : undefined
  if (cite.href.startsWith('#mark-') && !mark) loadMarks(id)
  const quote = cite.quote ?? mark?.quote ?? ''
  const found = quote ? find(id, quote, mark) : null
  const page = found && pageOf(id, found.ask)
  const label = cite.label === '原文' && found ? placeLabel(page, found.spot.section) : cite.label
  return { quote, spot: found?.spot ?? null, label, lost: !!quote && !found && papers.has(id), where: found ? placeWords(page, found.spot.section) : /^p\.\d+$/.test(cite.label) ? `第 ${cite.label.slice(2)} 页` : '' }
}

/** 划中的那几个字：整句是什么、出处写什么 */
export function citePicked(id: string, anchor: Pick<Mark, 'quote' | 'prefix' | 'suffix' | 'pos'>): { whole: string | null; label: string } {
  const found = find(id, anchor.quote, anchor)
  if (!found) return { whole: null, label: '原文' }
  return { whole: found.spot.partial ? wholeOf(found.spot.sentences) : null, label: placeLabel(pageOf(id, found.ask), found.spot.section) }
}

/** 卡片打开时先把各句的页码问好，改范围的那一刻就有 */
export const askPages = (id: string, texts: string[]) => texts.forEach((t) => pageOf(id, [t]))
/** 换成这几句以后出处写什么；整段的页码还没问到，就用头一句的，再不行照旧 */
export function labelFor(id: string, quote: string, first: string, was: string): string {
  const found = find(id, quote)
  if (!found) return was
  const page = pageOf(id, found.ask) ?? pageOf(id, [first])
  return page ? `p.${page}` : pageOf(id, found.ask) === undefined || /^p\./.test(was) ? was : placeLabel(null, found.spot.section)
}
