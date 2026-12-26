/** Markdown → 过滤过的语法树。不碰页面，主线程和后台线程（markdown-worker）共用。 */
import { unified } from 'unified'
import remarkParse from 'remark-parse'
import remarkRehype from 'remark-rehype'
import remarkGfm from 'remark-gfm'
import remarkMath from 'remark-math'
import remarkBreaks from 'remark-breaks'
import rehypeRaw from 'rehype-raw'
import rehypeSanitize, { defaultSchema, type Options as Schema } from 'rehype-sanitize'
import { toParse5 } from 'hast-util-to-parse5'
import { serializeOuter } from 'parse5'
import type { Root } from 'hast'
import type { Root as MarkdownRoot } from 'mdast'
import { halfColons } from '@shared/footnotes'
import { stripLayout } from '@shared/table-layout'
import { rehypeMath } from '@/lib/math-cache'
import { markCaptions, rehypeCaptions } from '@/lib/captions'
import { rehypeColumns, remarkColumns } from '@/lib/columns'
import { rehypeTables, remarkTableLayout } from '@/lib/tables'

export const SVG_IMAGE = 'data:image/svg+xml;charset=utf-8,'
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
    table: [...(defaultSchema.attributes?.table ?? []), 'dataLayout'],
    div: [...(defaultSchema.attributes?.div ?? []), 'dataColumns', 'dataColumn'],
    img: [...(defaultSchema.attributes?.img ?? []), 'dataWidth', 'dataSide'],
    '*': [...(defaultSchema.attributes?.['*'] ?? []), 'align', 'dataCaption', 'dataNear', 'dataAlign']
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
  .use(remarkTableLayout).use(remarkColumns).use(remarkHtmlPreviews).use(remarkRehype, { allowDangerousHtml: true, footnoteLabel: '注释', footnoteLabelProperties: {} })

// 纯 Markdown 生成的树不必绕经 HTML 解析器。两条路径都经过同一套安全过滤。
const plain = parser().use(rehypeSanitize, schema).use(rehypeLines).use(rehypeColumns).use(rehypeCaptions).use(rehypeTables).use(rehypeMath).freeze()
const rich = parser().use(rehypeRaw).use(rehypeSvgImages).use(rehypeSanitize, schema).use(rehypeLines).use(rehypeColumns).use(rehypeCaptions).use(rehypeTables).use(rehypeMath).freeze()

/** 并排、图片大小与题注的注释由 remarkColumns、markCaptions 收走，不必为它们绕经 HTML 解析器 */
const OWN = /<!--[ \t]*(?:columns:[\d. \t]*(?:valign=\w+[ \t]*)?|column|\/columns|image:[^\n<>]*?|(?:caption|note|text)(?:[ \t]*:[^\n<>]*?)?)[ \t]*-->/gi

/**
 * 单独成段的 $$…$$ 是独立公式。remark-math 只认 $$ 各占一行的写法，写在一行里的当成行内公式：不居中，带 \tag 编号的还会报错露出源码。
 * 换成和三行写法一样的节点，后面就走同一条路。
 */
function displayMath(node: MarkdownRoot | MarkdownRoot['children'][number], text: string) {
  if (!('children' in node)) return
  node.children = node.children.map((child) => {
    const only = child.type === 'paragraph' && child.children.length === 1 ? child.children[0] : undefined
    if (only?.type !== 'inlineMath' || !text.startsWith('$$', only.position?.start.offset)) { displayMath(child as MarkdownRoot['children'][number], text); return child }
    return {
      type: 'math', value: only.value, position: child.position,
      data: { hName: 'pre', hChildren: [{ type: 'element', tagName: 'code', properties: { className: ['language-math', 'math-display'] }, children: [{ type: 'text', value: only.value }] }] }
    }
  }) as typeof node.children
}

/**
 * 脚注显示稿子里写的号。解析器按「第几个出现」另排了一遍：前面有一条 [^*] 致谢，或中间缺了几号，后面就和编辑页、和 PDF 都对不上。
 */
function labelNotes(tree: Root, text: string) {
  const written = new Map([...text.matchAll(/\[\^([^\]\s]+)\]/g)].map((m) => [m[1].toLowerCase(), m[1].replace(/\\(?=[^\w\s])/g, '')]))
  const labelOf = (link: unknown, prefix: string) => {
    if (typeof link !== 'string' || !link.startsWith(prefix)) return undefined
    try { return written.get(decodeURIComponent(link.slice(prefix.length))) } catch { return undefined }
  }
  const walk = (node: Root | Root['children'][number]) => {
    if (!('children' in node)) return
    if (node.type === 'element') {
      if (node.tagName === 'a' && 'dataFootnoteRef' in node.properties) {
        const label = labelOf(node.properties.href, '#user-content-fn-')
        if (label) node.children = [{ type: 'text', value: label }]
        return
      }
      if (node.tagName === 'section' && 'dataFootnotes' in node.properties) {
        const list = node.children.find((n) => n.type === 'element' && n.tagName === 'ol')
        if (list?.type !== 'element') return
        let widest = 0
        for (const item of list.children) {
          if (item.type !== 'element') continue
          const label = labelOf(item.properties.id, 'user-content-fn-')
          if (!label) continue
          if (/^\d{1,6}$/.test(label)) item.properties.value = label
          else item.properties.style = `list-style-type: ${JSON.stringify(label + ' ')}`
          widest = Math.max(widest, label.length)
        }
        if (widest > 3) list.properties.style = `padding-inline-start: ${Math.min(widest, 16) + 2}ch` // 长的号也放得下
        return
      }
    }
    node.children.forEach(walk)
  }
  walk(tree)
}

export function parseTree(raw: string): Root {
  const text = halfColons(raw)
  const hasHtml = stripLayout(text).replace(OWN, '').includes('<') || /^[ \t]*(?:`{3,}|~{3,})[ \t]*html?\b/im.test(text)
  const processor = hasHtml ? rich : plain
  const source = hasHtml ? protectSvgBlankLines(text) : text
  const tree = processor.parse(source)
  if (source.includes('$$')) displayMath(tree, source)
  markCaptions(tree, source)
  const out = processor.runSync(tree)
  if (source.includes('[^')) labelNotes(out, source)
  return out
}
