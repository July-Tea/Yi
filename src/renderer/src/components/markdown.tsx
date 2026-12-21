import { memo, useMemo } from 'react'
import ReactMarkdown, { defaultUrlTransform } from 'react-markdown'
import remarkGfm from 'remark-gfm'
import remarkMath from 'remark-math'
import remarkBreaks from 'remark-breaks'
import rehypeKatex from 'rehype-katex'
import rehypeRaw from 'rehype-raw'
import rehypeSanitize, { defaultSchema } from 'rehype-sanitize'
import { toParse5 } from 'hast-util-to-parse5'
import { serializeOuter } from 'parse5'
import type { Root } from 'hast'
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
const schema = {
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
          properties: { src: SVG_IMAGE + encodeURIComponent(svg), alt: String(node.properties.ariaLabel || titleText || 'SVG 图') }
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
const remarkPlugins = [remarkGfm, remarkMath, remarkBreaks, remarkHtmlPreviews]
const remarkRehypeOptions = { footnoteLabel: '注释', footnoteLabelProperties: {} }
const rehypePlugins = [rehypeRaw, rehypeSvgImages, [rehypeSanitize, schema], rehypeLines, rehypeKatex] as NonNullable<React.ComponentProps<typeof ReactMarkdown>['rehypePlugins']>

/** 带公式、表格与本地图片（yi-asset 协议）的 Markdown 渲染。内容没变就不重新解析：长文档里别处的状态变化（保存、翻译进度、缩放）不会再牵动每一段。 */
export const Markdown = memo(function Markdown({ docId, children, className, fragment, sidebar }: { docId: string; children: string; className?: string; fragment?: boolean; sidebar?: boolean }) {
  // 语言决定西文字体和标点的取法：汉字占一定比例就按中文排
  const lang = useMemo(() => ((children.match(/[\u3400-\u9fff]/g)?.length ?? 0) > children.length * 0.08 ? 'zh-CN' : 'en'), [children])
  // 图片被 Agent 改过后版本号变，地址随之变化，图才会重新加载
  const version = useAssetVersion(docId)
  const urlTransform = useMemo(
    () => (url: string, key: string, node: { tagName: string }) => {
      if (key === 'src' && node.tagName === 'img' && url.startsWith(SVG_IMAGE)) return url
      return key === 'src' && url && isRelative(url) ? assetUrl(docId, url) : defaultUrlTransform(url)
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [docId, version]
  )
  return (
    <div lang={lang} className={cn('reading prose prose-neutral dark:prose-invert max-w-none', sidebar && 'sidebar-markdown', fragment && isFootnoteBlock(children) && 'footnote-def', className)}>
      <ReactMarkdown remarkPlugins={remarkPlugins} remarkRehypeOptions={remarkRehypeOptions} rehypePlugins={rehypePlugins} urlTransform={urlTransform}>
        {protectSvgBlankLines(fragment ? renderableFragment(children) : children)}
      </ReactMarkdown>
    </div>
  )
})
