/**
 * 正文里的脚注角标、引用编号、「图 3 / Table 2」停一下就弹出对应内容。
 * 只做命中判断，不改正文的 DOM（引用和图表编号按指针下的文字认），所以选区、查找都不受影响。
 */
import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import { motion } from 'motion/react'
import { stripSize, withoutMarkers } from '@shared/columns'
import { buildIndex, citationNumbers, figureKey, findCitations, type RefIndex } from '@shared/references'
import { Markdown } from '@/components/markdown'
import { jumpTo } from '@/lib/flash'
import { cn } from '@/lib/utils'

const OPEN_MS = 150
const CLOSE_MS = 220
const HIGHLIGHT = 'yi-ref'
const MENTION = /(?:\[(\d{1,4}(?:\s*[,，–—-]\s*\d{1,4})*)\]|(Figures?|Figs?\.|Tables?|Algorithms?|Box(?:es)?|Schemes?|Exhibits?|附图|附表|图|表|算法)\s?((?:[A-Z][.-]?)?\d{1,3}[a-z]?))/g

type Card = { markdown: string }
type Hit = { key: string; card: Card; rect: DOMRect; range?: Range }

const cache = new WeakMap<string[], RefIndex>()
const indexOf = (blocks: string[]) => cache.get(blocks) ?? cache.set(blocks, buildIndex(withoutMarkers(blocks).map(stripSize))).get(blocks)!

const noteCard = (index: RefIndex, label: string): Card | null => {
  const body = index.notes.get(label.toLowerCase())
  return body ? { markdown: body } : null
}
const refsCard = (index: RefIndex, numbers: number[]): Card | null => {
  const found = numbers.flatMap((n) => (index.refs.has(n) ? [`**[${n}]** ${index.refs.get(n)}`] : []))
  return found.length ? { markdown: found.join('\n\n') } : null
}

const BLOCK = 'p, li, td, th, figcaption, h1, h2, h3, h4, dd'

/** 文字块拼成一整串（跳过公式），并能把串内位置换回 DOM。 */
function flatten(block: Element) {
  const walker = document.createTreeWalker(block, NodeFilter.SHOW_TEXT, { acceptNode: (n) => (n.parentElement?.closest('.katex') ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT) })
  const nodes: { node: Text; start: number }[] = []
  let text = ''
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    nodes.push({ node: n as Text, start: text.length })
    text += (n as Text).data
  }
  const range = (from: number, to: number) => {
    const at = (pos: number, end: boolean) => nodes.reduce((hit, n) => ((end ? n.start < pos : n.start <= pos) ? n : hit), nodes[0])
    const a = at(from, false)
    const b = at(to, true)
    const r = document.createRange()
    r.setStart(a.node, from - a.start)
    r.setEnd(b.node, to - b.start)
    return r
  }
  return { nodes, text, range }
}

/** 指针下是什么。 */
function detect(x: number, y: number, el: Element, blocks: (el: Element) => string[], references: string[]): Hit | null {
  if (!el.closest('.reading') || el.closest('.katex, pre, code')) return null
  const index = () => indexOf(blocks(el))
  // 参考文献一律查原文：译文里的条目常被改了标点甚至翻译掉
  const refs = () => indexOf(references)
  const make = (key: string, card: Card | null, rect: DOMRect, extra?: Partial<Hit>): Hit | null => (card ? { key, card, rect, ...extra } : null)

  const anchor = el.closest<HTMLAnchorElement>('a[data-footnote-ref]')
  if (anchor) {
    const label = decodeURIComponent(anchor.getAttribute('href')?.split('fn-').pop() ?? '')
    return make(`n${label}`, noteCard(index(), label), anchor.getBoundingClientRect())
  }
  if (el.closest('a')) return null

  const sup = el.closest('sup')
  if (sup) {
    const label = sup.getAttribute('data-footnote')
    if (label) return make(`n${label}`, noteCard(index(), label), sup.getBoundingClientRect())
    // 裸上标：注释段开头的编号、单位的乘方都不算
    const before = document.createRange()
    before.setStartBefore(sup.closest(BLOCK) ?? sup)
    before.setEndBefore(sup)
    const lead = before.toString()
    if (!lead.trim() || /(^|[\d\s/·])(?:[kcmμn]?m|s)$|\d$/.test(lead)) return null
    const text = sup.textContent?.trim().replace(/^\[|\]$/g, '') ?? ''
    if (index().legacy.has(text.toLowerCase())) return make(`n${text}`, noteCard(index(), text), sup.getBoundingClientRect())
    return make(`r${text}`, refsCard(refs(), citationNumbers(text)), sup.getBoundingClientRect())
  }

  const at = document.caretRangeFromPoint(x, y)
  const node = at?.startContainer
  const block = node?.parentElement?.closest(BLOCK)
  if (!node || node.nodeType !== Node.TEXT_NODE || !block || !el.contains(node)) return null
  const flat = flatten(block)
  const here = flat.nodes.find((n) => n.node === node)
  if (!here) return null
  const offset = here.start + at.startOffset
  /** 指针确实压在这几个字上时给出高亮范围和位置。 */
  const under = (from: number, to: number) => {
    if (offset < from || offset > to) return null
    const range = flat.range(from, to)
    const rect = [...range.getClientRects()].find((r) => x >= r.left && x <= r.right && y >= r.top && y <= r.bottom)
    return rect ? { range, rect } : null
  }

  for (const m of flat.text.matchAll(MENTION)) {
    const found = under(m.index, m.index + m[0].length)
    // 条目和题注自己开头的编号不必预览自己
    if (!found || !flat.text.slice(0, m.index).trim()) continue
    if (m[1]) return make(`r${m[1]}`, refsCard(refs(), citationNumbers(m[1])), found.rect, { range: found.range })
    const key = figureKey(m[2], m[3])
    const markdown = index().figures.get(key)
    return make(key, markdown ? { markdown } : null, found.rect, { range: found.range })
  }

  // 作者–年份：参考文献列表里的条目自己不弹
  for (const c of findCitations(flat.text, refs().works)) {
    const found = under(c.start, c.end)
    if (!found || (c.start === 0 && c.entries.some((e) => e.startsWith(flat.text.slice(0, 12))))) continue
    return make(`w${c.start}:${c.entries[0].slice(0, 24)}`, { markdown: c.entries.join('\n\n') }, found.rect, { range: found.range })
  }
  return null
}

/** 比对用：去掉 Markdown 记号、编号和空白。 */
const plain = (s: string) => s.replace(/!\[[^\]]*\]\([^)]*\)/g, '').replace(/\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/<[^>]+>/g, '').replace(/^\s*(?:[-+]|\d+\.)\s|\[\d+\]|[*_`>#|\\↩\s]/gm, '')

/** 在当前页面里找到卡片内容的原处（取最后一处：脚注和条目都在文末）。 */
function findOrigin(root: HTMLElement, from: Element, markdown: string): Element | null {
  const column = from.closest('[data-col]')?.getAttribute('data-col')
  const last = (selector: string, match: (e: Element) => boolean) => {
    const found = Array.from(root.querySelectorAll(selector)).filter(match).reverse()
    return found.find((e) => !column || e.closest('[data-col]')?.getAttribute('data-col') === column) ?? found[0] ?? null
  }
  const image = markdown.match(/!\[[^\]]*\]\(<?([^)\s>]+)/)?.[1] ?? markdown.match(/<img[^>]+src="([^"]+)"/)?.[1]
  if (image) {
    const name = image.split('/').pop()!
    const found = last('.reading img', (e) => decodeURIComponent((e as HTMLImageElement).src).endsWith(decodeURIComponent(name)))
    if (found) return found
  }
  const probe = markdown.split('\n').map((l) => plain(l.split('$')[0])).find((l) => l.length > 6 && !/^[-:]+$/.test(l))?.slice(0, 32)
  return probe ? last('.reading :is(p, li, td, h1, h2, h3, h4)', (e) => plain(e.textContent ?? '').includes(probe)) : null
}

function Popup({ hit, docId, onEnter, onLeave }: { hit: Hit; docId: string; onEnter(): void; onLeave(): void }) {
  const box = useRef<HTMLDivElement>(null)
  const [place, setPlace] = useState<{ left: number; top: number } | null>(null)
  // 默认放在下面，放不下就翻到上面；左右不出窗口
  useLayoutEffect(() => {
    const el = box.current!
    const fit = () => {
      const { offsetWidth: w, offsetHeight: h } = el
      const below = hit.rect.bottom + 6
      setPlace({ left: Math.max(8, Math.min(hit.rect.left - 16, window.innerWidth - w - 8)), top: below + h <= window.innerHeight - 8 || hit.rect.top < h + 14 ? Math.min(below, window.innerHeight - h - 8) : hit.rect.top - h - 6 })
    }
    fit()
    const ro = new ResizeObserver(fit) // 图片加载完高度会变
    ro.observe(el)
    // 用原生事件：React 合成的 enter 会早于正文的原生 pointerleave，「保持打开」反被盖掉
    el.addEventListener('pointerenter', onEnter)
    el.addEventListener('pointerleave', onLeave)
    return () => { ro.disconnect(); el.removeEventListener('pointerenter', onEnter); el.removeEventListener('pointerleave', onLeave) }
  }, [hit])
  return (
    <motion.div
      ref={box} data-hover-card="" role="tooltip"
      initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={{ duration: 0.1 }}
      className={cn('bg-popover text-popover-foreground fixed z-50 flex max-h-[50vh] max-w-[calc(100vw-1rem)] flex-col rounded-xl border shadow-lg', /^(?![nrw])/.test(hit.key) ? 'w-[38rem]' : 'w-[26rem]')}
      style={place ?? { left: 0, top: 0, visibility: 'hidden' }}
    >
      <div data-lane="" className="min-h-0 overflow-auto px-3.5 py-3" data-card-body="">
        <Markdown docId={docId}>{hit.card.markdown}</Markdown>
      </div>
    </motion.div>
  )
}

export function HoverPreview({ root, docId, blocks, references }: { root: RefObject<HTMLDivElement | null>; docId: string; blocks(el: Element): string[]; references: string[] }) {
  const [shown, setShown] = useState<Hit | null>(null)
  const latest = useRef({ blocks, references })
  latest.current = { blocks, references }
  const timers = useRef<{ open?: number; close?: number; key?: string }>({})
  const api = useRef({ keep: () => window.clearTimeout(timers.current.close), leave: () => {}, hide: () => {} })

  useEffect(() => {
    const el = root.current
    if (!el) return
    const t = timers.current
    const unmark = () => { CSS.highlights.delete(HIGHLIGHT); el.style.cursor = '' }
    const hide = () => { window.clearTimeout(t.open); window.clearTimeout(t.close); t.key = undefined; unmark(); setShown(null) }
    const leave = () => {
      window.clearTimeout(t.open)
      window.clearTimeout(t.close)
      unmark()
      t.close = window.setTimeout(hide, CLOSE_MS)
    }
    api.current.leave = leave
    api.current.hide = hide
    // 指针事件比帧率密：每帧只做一次命中检测
    let queued: PointerEvent | null = null
    let frame = 0
    const move = (e: PointerEvent) => {
      queued = e
      frame ||= requestAnimationFrame(() => { frame = 0; if (queued) probe(queued); queued = null })
    }
    const probe = (e: PointerEvent) => {
      if (e.buttons) return
      const target = e.target as Element
      const hit = detect(e.clientX, e.clientY, target, latest.current.blocks, latest.current.references)
      if (!hit) { if (t.key !== undefined) { t.key = undefined; leave() } return }
      window.clearTimeout(t.close)
      el.style.cursor = target.closest('[data-block], .cursor-text') ? 'help' : 'pointer'
      if (hit.range) CSS.highlights.set(HIGHLIGHT, new Highlight(hit.range))
      const key = `${hit.key}@${Math.round(hit.rect.left)},${Math.round(hit.rect.top)}`
      if (t.key === key) return
      t.key = key
      window.clearTimeout(t.open)
      t.open = window.setTimeout(() => setShown(hit), OPEN_MS)
    }
    // 点角标、引用或图表编号：跳到原处并点亮
    const click = (e: MouseEvent) => {
      if (window.getSelection()?.isCollapsed === false) return
      const target = e.target as Element
      const go = (to: Element | null) => {
        if (!to) return
        e.preventDefault()
        e.stopPropagation() // 按段渲染的页面里，别同时进入段落编辑
        hide()
        jumpTo(to)
      }
      const column = target.closest('[data-col]')?.getAttribute('data-col')
      const sup = target.closest('sup[data-footnote]')
      if (sup) {
        return go([...el.querySelectorAll('.footnote-def')]
          .filter((n) => !column || n.closest('[data-col]')?.getAttribute('data-col') === column)
          .find((n) => n.querySelector('sup')?.textContent === sup.textContent) ?? null)
      }
      // 整篇渲染的脚注是页内链接（含注释末尾的返回箭头）
      const link = target.closest('.reading a[href^="#"]')
      if (link) {
        const id = decodeURIComponent(link.getAttribute('href')!.slice(1)).replace(/^user-content-/, '')
        const to = id ? el.querySelector(`[id$="${CSS.escape(id)}"]`) : null
        return go(to && (to.closest(BLOCK) ?? to))
      }
      // 可编辑的段落里，点文字是要编辑
      if (target.closest('a, [data-block], .cursor-text')) return
      const hit = detect(e.clientX, e.clientY, target, latest.current.blocks, latest.current.references)
      if (hit) go(findOrigin(el, target, hit.card.markdown))
    }
    const scroll = (e: Event) => { if (!(e.target as Element).closest?.('[data-hover-card]')) hide() }
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') hide() }
    el.addEventListener('pointermove', move)
    el.addEventListener('pointerleave', leave)
    el.addEventListener('pointerdown', hide)
    el.addEventListener('click', click, true)
    document.addEventListener('scroll', scroll, true)
    window.addEventListener('keydown', key)
    return () => {
      cancelAnimationFrame(frame)
      hide()
      el.removeEventListener('pointermove', move)
      el.removeEventListener('pointerleave', leave)
      el.removeEventListener('pointerdown', hide)
      el.removeEventListener('click', click, true)
      document.removeEventListener('scroll', scroll, true)
      window.removeEventListener('keydown', key)
    }
  }, [root])

  if (!shown) return null
  return createPortal(
    <Popup
      key={shown.key} hit={shown} docId={docId} onEnter={api.current.keep} onLeave={api.current.leave}
    />,
    document.body
  )
}
