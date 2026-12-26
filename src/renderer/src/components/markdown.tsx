import { createContext, Fragment, memo, useContext, useMemo, type ReactElement, type ReactNode } from 'react'
import { jsx, jsxs } from 'react/jsx-runtime'
import { defaultUrlTransform } from 'react-markdown'
import { toJsxRuntime } from 'hast-util-to-jsx-runtime'
import type { Element as HastElement, Root } from 'hast'
import { isFootnoteBlock, renderableFragment } from '@shared/footnotes'
import { parseTree, SVG_IMAGE } from '@/lib/markdown-tree'
import { isWidgetPath } from '@shared/widget'
import { Widget } from '@/components/widget'
import { MarkdownCite } from '@/components/markdown-cite'
import { isPlace, saidAll } from '@shared/cite'
import { cn } from '@/lib/utils'
import { assetUrl, assetVersion, useAssetVersion } from '@/lib/asset-version'

const isRelative = (u: string) => !/^[a-z][a-z0-9+.-]*:/i.test(u) && !u.startsWith('//') && !u.startsWith('#')
// 页签会卸载正文。缓存同步 Markdown 渲染器的结果，切回时直接复用。
// 同时限制条目数和源码体积，避免长时间阅读后无限积累。
const rendered = new Map<string, { element: ReactElement; size: number }>()
let cachedSize = 0
const MAX_CACHE_SIZE = 3_000_000
const MAX_CACHE_ENTRIES = 4_000

/** 单独成段的一个链接，指着 widgets/ 下的文件：就地显示成组件 */
function widgetIn(node: Root['children'][number], docId: string): Root['children'][number] {
  if (node.type !== 'element' || node.tagName !== 'p' || node.children.length !== 1) return node
  const [a] = node.children
  if (a.type !== 'element' || a.tagName !== 'a' || typeof a.properties.href !== 'string') return node
  let path = a.properties.href.replace(/^\.\//, '')
  try { path = decodeURIComponent(path) } catch { /* 照原样 */ }
  if (!isWidgetPath(path)) return node
  const title = a.children.map((c) => (c.type === 'text' ? c.value : '')).join('')
  return { ...node, tagName: 'yi-widget', properties: { doc: docId, path, title, ...(node.properties.dataLine !== undefined && { dataLine: node.properties.dataLine }) }, children: [] }
}

const wordsOf = (n: Root | Root['children'][number]): string => (n.type === 'text' ? n.value : 'children' in n && !(n.type === 'element' && n.tagName === 'yi-cite') ? n.children.map(wordsOf).join('') : '')
/** 指着原话的链接：规则和 shared/cite.ts 的 citesIn 一样，在笔记里显示成小出处 */
function citeInto(parent: HastElement, quoted: boolean) {
  parent.children.forEach((a, i) => {
    if (a.type !== 'element' || a.tagName !== 'a' || typeof a.properties.href !== 'string' || !/^#(?:quote$|mark-)/.test(a.properties.href)) return
    const { href, title } = a.properties as { href: string; title?: string }
    const label = wordsOf(a)
    const before = parent.children.slice(0, i).map(wordsOf).join('')
    const last = !parent.children.slice(i + 1).map(wordsOf).join('').trim()
    const kind = quoted && before.trim() && last && (title || isPlace(label)) ? 'quote' : title || (href !== '#quote' && (label === '原文' || /^p\.\d+$/.test(label))) || (href === '#quote' && !isPlace(label) && saidAll(before)) ? 'chip' : null
    if (!kind) return
    const old = kind === 'chip' && !title && href === '#quote'
    parent.children[i] = { ...a, tagName: 'yi-cite', properties: { kind, href, title, quote: title ?? (kind === 'quote' ? before.trim() : old ? label : ''), label: old ? '原文' : label } }
  })
}

function toTree(text: string, docId: string, parsed?: Root): Root {
  const tree = parsed ?? parseTree(text)
  const cites = text.includes('](#') || !!parsed
  const resolveUrls = (node: Root | Root['children'][number], parent?: Root | Root['children'][number]) => {
    if (node.type === 'element') {
      if (cites && /^(?:p|td|th|li|figcaption)$/.test(node.tagName)) citeInto(node, node.tagName === 'p' && parent?.type === 'element' && parent.tagName === 'blockquote')
      if (typeof node.properties.href === 'string') node.properties.href = defaultUrlTransform(node.properties.href)
      const src = node.properties.src
      if (typeof src === 'string' && !(node.tagName === 'img' && src.startsWith(SVG_IMAGE))) {
        node.properties.src = src && isRelative(src) ? assetUrl(docId, src) : defaultUrlTransform(src)
      }
    }
    if ('children' in node) { node.children = node.children.map((n) => widgetIn(n, docId)) as typeof node.children; node.children.forEach((n) => resolveUrls(n, node)) }
  }
  resolveUrls(tree)
  return tree
}
const toElement = (tree: Root, components?: object): ReactElement =>
  toJsxRuntime(tree, { Fragment, jsx, jsxs, passKeys: true, ignoreInvalidStyle: true, components: { 'yi-widget': Widget, 'yi-cite': MarkdownCite, ...components } as object })

/** 表格里第 n 格换成输入框，其余照常渲染。输入框从上下文里取，打字时不用重新渲染整张表。 */
const SlotContent = createContext<ReactNode>(null)
const Slot = () => useContext(SlotContent)
function renderWithSlot(text: string, docId: string, cell: number): ReactElement {
  const tree = toTree(text, docId)
  const walk = (node: Root | Root['children'][number]) => {
    if (node.type === 'element' && node.properties.dataCell === cell) {
      node.children = [{ type: 'element', tagName: 'yi-slot', properties: {}, children: [] } as HastElement]
      return
    }
    if ('children' in node) node.children.forEach(walk)
  }
  walk(tree)
  return toElement(tree, { 'yi-slot': Slot })
}

/** 整篇的渲染结果另放：一条就很大，混在上面会把逐段的缓存挤光。 */
const BIG = 30_000
const pages = new Map<string, ReactElement>()
const keepPage = (key: string, element: ReactElement) => {
  pages.delete(key)
  pages.set(key, element)
  if (pages.size > 3) pages.delete(pages.keys().next().value!)
}
/** 整篇按顶层元素逐个转换，好在空闲时分几次做完。给了 source 就按内容认段：上面增删几段，没变的段落原样留在页面上，不重画、不闪 */
function* pageParts(tree: Root, source?: string): Generator<undefined, ReactElement> {
  const parts: ReactNode[] = []
  const times = new Map<string, number>()
  const keyOf = (child: Root['children'][number]) => {
    const [from, to] = [child.position?.start.offset, child.position?.end.offset]
    if (source === undefined || from === undefined || to === undefined) return parts.length
    const said = source.slice(from, to)
    const nth = times.get(said) ?? 0
    times.set(said, nth + 1)
    return nth + '\0' + said
  }
  for (const child of tree.children) {
    parts.push(child.type === 'text' ? child.value : jsx(Fragment, { children: toElement({ type: 'root', children: [child] }) }, keyOf(child)))
    yield
  }
  return jsxs(Fragment, { children: parts })
}
const cacheKey = (docId: string, version: number, text: string, live = false) => docId + '\0' + version + (live ? 'live' : '') + '\0' + text

let worker: Worker | null = null
let job = 0
/** 趁空闲把整篇预先排好，切到预览时直接用。新的一次会顶掉没做完的上一次；返回取消。 */
export function warmPage(text: string, docId: string, ready?: () => void, live = false): () => void {
  const id = ++job
  const key = cacheKey(docId, assetVersion(docId), text, live)
  if (key.length < BIG || pages.has(key)) { ready?.(); return () => {} }
  worker ??= new Worker(new URL('../lib/markdown-worker.ts', import.meta.url), { type: 'module' })
  worker.onerror = () => ready?.() // 预热失败不要紧：切过去时照常同步渲染
  worker.onmessage = (e: MessageEvent<{ id: number; tree: Root }>) => {
    if (e.data.id !== job) return
    const mine = e.data.id
    const parts = pageParts(toTree('', docId, e.data.tree), live ? text : undefined)
    const run = (idle: IdleDeadline) => {
      if (mine !== job) return
      let step = parts.next()
      while (!step.done && idle.timeRemaining() > 3) step = parts.next()
      if (step.done) { keepPage(key, step.value); ready?.() }
      else requestIdleCallback(run)
    }
    requestIdleCallback(run)
  }
  worker.postMessage({ id, text })
  return () => { if (job === id) job++ }
}

function renderPage(key: string, text: string, docId: string, live: boolean) {
  let element = pages.get(key)
  if (!element) {
    const parts = pageParts(toTree(text, docId), live ? text : undefined)
    let step = parts.next()
    while (!step.done) step = parts.next()
    element = step.value
  }
  keepPage(key, element)
  return element
}

function renderMarkdown(text: string, docId: string, version: number, live = false) {
  const key = cacheKey(docId, version, text, live)
  if (live || key.length >= BIG) return renderPage(key, text, docId, live)
  const entry = rendered.get(key)
  if (entry) {
    rendered.delete(key)
    rendered.set(key, entry)
    return entry.element
  }
  const element = toElement(toTree(text, docId))
  if (key.length <= MAX_CACHE_SIZE) {
    rendered.set(key, { element, size: key.length })
    cachedSize += key.length
    while (rendered.size > MAX_CACHE_ENTRIES || cachedSize > MAX_CACHE_SIZE) {
      const oldest = rendered.keys().next().value!
      cachedSize -= rendered.get(oldest)!.size
      rendered.delete(oldest)
    }
  }
  return element
}

/** 语言决定西文字体和标点的取法：汉字占一定比例就按中文排 */
export const readingLang = (text: string) => ((text.match(/[\u3400-\u9fff]/g)?.length ?? 0) > text.length * 0.08 ? 'zh-CN' : 'en')

/** 带公式、表格与本地图片（yi-asset 协议）的 Markdown 渲染。内容没变就不重新解析：长文档里别处的状态变化（保存、翻译进度、缩放）不会再牵动每一段。 */
export const Markdown = memo(function Markdown({ docId, children, className, fragment, sidebar, cell, live }: { docId: string; children: string; className?: string; fragment?: boolean; /** 内容会不断换：没变的段落留着不重画 */ live?: boolean; sidebar?: boolean; cell?: { index: number; editor: ReactNode } }) {
  const lang = useMemo(() => readingLang(children), [children])
  // 图片被 Agent 改过后版本号变，地址随之变化，图才会重新加载
  const version = useAssetVersion(docId)
  const text = fragment ? renderableFragment(children) : children
  const slot = cell?.index
  const body = useMemo(() => (slot === undefined ? renderMarkdown(text, docId, version, live) : renderWithSlot(text, docId, slot)), [text, docId, version, slot, live])
  return (
    <div lang={lang} className={cn('reading prose prose-neutral dark:prose-invert max-w-none', sidebar && 'sidebar-markdown', fragment && isFootnoteBlock(children) && 'footnote-def', className)}>
      {cell ? <SlotContent.Provider value={cell.editor}>{body}</SlotContent.Provider> : body}
    </div>
  )
})
