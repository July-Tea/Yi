import { createContext, Fragment, memo, useContext, useMemo, type ReactElement, type ReactNode } from 'react'
import { jsx, jsxs } from 'react/jsx-runtime'
import { defaultUrlTransform } from 'react-markdown'
import { unified } from 'unified'
import remarkParse from 'remark-parse'
import remarkRehype from 'remark-rehype'
import { toJsxRuntime } from 'hast-util-to-jsx-runtime'
import remarkGfm from 'remark-gfm'
import remarkMath from 'remark-math'
import remarkBreaks from 'remark-breaks'
import rehypeKatex from 'rehype-katex'
import rehypeRaw from 'rehype-raw'
import rehypeSanitize, { defaultSchema, type Options as Schema } from 'rehype-sanitize'
import { toParse5 } from 'hast-util-to-parse5'
import { serializeOuter } from 'parse5'
import type { Element as HastElement, Root } from 'hast'
import type { Root as MarkdownRoot } from 'mdast'
import { isFootnoteBlock, renderableFragment } from '@shared/footnotes'
import { cn } from '@/lib/utils'
import { assetUrl, useAssetVersion } from '@/lib/asset-version'

const isRelative = (u: string) => !/^[a-z][a-z0-9+.-]*:/i.test(u) && !u.startsWith('//') && !u.startsWith('#')
const SVG_IMAGE = 'data:image/svg+xml;charset=utf-8,'
const SVG_BLANK = '<!--yi-svg-preview-blank-->'

// CommonMark 遇到空行会结束 HTML 块。先保护 SVG 内的空行，解析 Markdown 后再还原。
function protectSvgBlankLines(text: string): string {
  return text.replace(/<svg(?:\s|>)[\s\S]*?<\/svg\s*>/gi, (svg) =>
    svg.replace(/(?<=\n)[ \t]*(?=\r?\n)/g, (spaces) => spaces + SVG_BLANK)
  )
}

// 允许文档里的行内 HTML（sup、br、表格、img 等），但过滤脚本与事件属性；保留 remark-math 产生的 class 供 KaTeX 使用。
const schema: Schema = {
  ...defaultSchema,
  tagNames: [...(defaultSchema.tagNames ?? []), 'caption', 'colgroup', 'col'],
  protocols: { ...defaultSchema.protocols, src: [...(defaultSchema.protocols?.src ?? []), 'data'] },
  strip: [...(defaultSchema.strip ?? []), 'style'],
  // 脚注的 id 已由解析器加过前缀，这里再加一次会让角标跳转失效
  clobber: ['name'],
  attributes: {
    ...defaultSchema.attributes,
    code: [['className', /^language-./, 'math-inline', 'math-display']],
    sup: [...(defaultSchema.attributes?.sup ?? []), 'dataFootnote'],
    '*': [...(defaultSchema.attributes?.['*'] ?? []), 'align']
  }
}

/** 给块级元素标上源码行号，供编辑页「点击左侧，右侧跳转」使用。 */
function rehypeLines() {
  return (tree: Root) => {
    const walk = (node: Root | Root['children'][number]) => {
      if (node.type === 'element' && node.position) node.properties.dataLine = node.position.start.line
      if ('children' in node) node.children.forEach(walk)
    }
    walk(tree)
  }
}

/** 浏览器以静态图片模式渲染 SVG，图内样式留在图片里。 */
function rehypeSvgImages() {
  return (tree: Root) => {
    const visit = (parent: Root | Extract<Root['children'][number], { type: 'element' }>) => {
      parent.children = parent.children.map((node) => {
        if (node.type !== 'element') return node
        if (node.tagName !== 'svg') {
          visit(node)
          return node
        }
        const svg = serializeOuter(toParse5({ ...node, properties: { ...node.properties, xmlns: 'http://www.w3.org/2000/svg' } }))
        const title = node.children.find((child) => child.type === 'element' && child.tagName === 'title')
        const titleText = title?.type === 'element' ? title.children.map((child) => child.type === 'text' ? child.value : '').join('') : ''
        return {
          type: 'element', tagName: 'img', children: [], position: node.position,
          properties: { src: SVG_IMAGE + encodeURIComponent(svg), alt: String(node.properties.ariaLabel || titleText || 'SVG 图'), decoding: 'async' }
        }
      })
    }
    visit(tree)
  }
}

// 把 HTML 和 SVG 围栏交给同一套 HTML 解析和清理规则。
function remarkHtmlPreviews() {
  return (tree: MarkdownRoot) => {
    function restore(node: MarkdownRoot | MarkdownRoot['children'][number]) {
      if ('value' in node && typeof node.value === 'string') node.value = node.value.replaceAll(SVG_BLANK, '')
      if ('children' in node) node.children.forEach((child) => restore(child as MarkdownRoot['children'][number]))
    }
    restore(tree)
    tree.children = tree.children.map((node) => {
      if (node.type !== 'code') return node
      const lang = node.lang ?? ''
      const svg = /^svg$/i.test(lang) && /^<svg(?:\s|>)/i.test(node.value.trim())
      return /^html?$/i.test(lang) || svg ? { type: 'html', value: node.value, position: node.position } : node
    })
  }
}
const parser = unified().use(remarkParse).use(remarkGfm).use(remarkMath).use(remarkBreaks)
  .use(remarkHtmlPreviews).use(remarkRehype, { allowDangerousHtml: true, footnoteLabel: '注释', footnoteLabelProperties: {} })

// 纯 Markdown 生成的树不必绕经 HTML 解析器。两条路径都经过同一套安全过滤。
const plain = parser().use(rehypeSanitize, schema).use(rehypeLines).use(rehypeKatex).freeze()
const rich = parser().use(rehypeRaw).use(rehypeSvgImages).use(rehypeSanitize, schema).use(rehypeLines).use(rehypeKatex).freeze()

// 页签会卸载正文。缓存同步 Markdown 渲染器的结果，切回时直接复用。
// 同时限制条目数和源码体积，避免长时间阅读后无限积累。
const rendered = new Map<string, { element: ReactElement; size: number }>()
let cachedSize = 0
const MAX_CACHE_SIZE = 3_000_000
const MAX_CACHE_ENTRIES = 4_000

function toTree(text: string, docId: string): Root {
  const hasHtml = text.includes('<') || /^[ \t]*(?:`{3,}|~{3,})[ \t]*html?\b/im.test(text)
  const processor = hasHtml ? rich : plain
  const tree = processor.runSync(processor.parse(hasHtml ? protectSvgBlankLines(text) : text))
  const resolveUrls = (node: Root | Root['children'][number]) => {
    if (node.type === 'element') {
      if (typeof node.properties.href === 'string') node.properties.href = defaultUrlTransform(node.properties.href)
      const src = node.properties.src
      if (typeof src === 'string' && !(node.tagName === 'img' && src.startsWith(SVG_IMAGE))) {
        node.properties.src = src && isRelative(src) ? assetUrl(docId, src) : defaultUrlTransform(src)
      }
    }
    if ('children' in node) node.children.forEach(resolveUrls)
  }
  resolveUrls(tree)
  return tree
}
const toElement = (tree: Root, components?: object): ReactElement =>
  toJsxRuntime(tree, { Fragment, jsx, jsxs, passKeys: true, ignoreInvalidStyle: true, components })

/** 表格里第 n 格换成输入框，其余照常渲染。输入框从上下文里取，打字时不用重新渲染整张表。 */
const SlotContent = createContext<ReactNode>(null)
const Slot = () => useContext(SlotContent)
function renderWithSlot(text: string, docId: string, cell: number): ReactElement {
  const tree = toTree(text, docId)
  let n = 0
  const walk = (node: Root | Root['children'][number]) => {
    if (node.type === 'element' && (node.tagName === 'td' || node.tagName === 'th') && n++ === cell) {
      node.children = [{ type: 'element', tagName: 'yi-slot', properties: {}, children: [] } as HastElement]
      return
    }
    if ('children' in node) node.children.forEach(walk)
  }
  walk(tree)
  return toElement(tree, { 'yi-slot': Slot })
}

function renderMarkdown(text: string, docId: string, version: number) {
  const key = docId + '\0' + version + '\0' + text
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
export const Markdown = memo(function Markdown({ docId, children, className, fragment, sidebar, cell }: { docId: string; children: string; className?: string; fragment?: boolean; sidebar?: boolean; cell?: { index: number; editor: ReactNode } }) {
  const lang = useMemo(() => readingLang(children), [children])
  // 图片被 Agent 改过后版本号变，地址随之变化，图才会重新加载
  const version = useAssetVersion(docId)
  const text = fragment ? renderableFragment(children) : children
  const slot = cell?.index
  const body = useMemo(() => (slot === undefined ? renderMarkdown(text, docId, version) : renderWithSlot(text, docId, slot)), [text, docId, version, slot])
  return (
    <div lang={lang} className={cn('reading prose prose-neutral dark:prose-invert max-w-none', sidebar && 'sidebar-markdown', fragment && isFootnoteBlock(children) && 'footnote-def', className)}>
      {cell ? <SlotContent.Provider value={cell.editor}>{body}</SlotContent.Provider> : body}
    </div>
  )
})
