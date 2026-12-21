import { memo, useMemo } from 'react'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import remarkMath from 'remark-math'
import remarkBreaks from 'remark-breaks'
import rehypeKatex from 'rehype-katex'
import rehypeRaw from 'rehype-raw'
import rehypeSanitize, { defaultSchema } from 'rehype-sanitize'
import type { Root } from 'hast'
import { isFootnoteBlock, renderableFragment } from '@shared/footnotes'
import { cn } from '@/lib/utils'
import { assetUrl, useAssetVersion } from '@/lib/asset-version'

const isRelative = (u: string) => !/^[a-z][a-z0-9+.-]*:/i.test(u) && !u.startsWith('//') && !u.startsWith('#')

// 允许文档里的行内 HTML（sup、br、表格、img 等），但过滤脚本与事件属性；保留 remark-math 产生的 class 供 KaTeX 使用。
const schema = {
  ...defaultSchema,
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

const remarkPlugins = [remarkGfm, remarkMath, remarkBreaks]
const remarkRehypeOptions = { footnoteLabel: '注释', footnoteLabelProperties: {} }
const rehypePlugins = [rehypeRaw, [rehypeSanitize, schema], rehypeLines, rehypeKatex] as NonNullable<React.ComponentProps<typeof ReactMarkdown>['rehypePlugins']>

/** 带公式、表格与本地图片（yi-asset 协议）的 Markdown 渲染。内容没变就不重新解析：长文档里别处的状态变化（保存、翻译进度、缩放）不会再牵动每一段。 */
export const Markdown = memo(function Markdown({ docId, children, className, fragment }: { docId: string; children: string; className?: string; fragment?: boolean }) {
  // 语言决定西文字体和标点的取法：汉字占一定比例就按中文排
  const lang = useMemo(() => ((children.match(/[\u3400-\u9fff]/g)?.length ?? 0) > children.length * 0.08 ? 'zh-CN' : 'en'), [children])
  // 图片被 Agent 改过后版本号变，地址随之变化，图才会重新加载
  const version = useAssetVersion(docId)
  const urlTransform = useMemo(
    () => (url: string, key: string) => (key === 'src' && isRelative(url) ? assetUrl(docId, url) : url),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [docId, version]
  )
  return (
    <div lang={lang} className={cn('reading prose prose-neutral dark:prose-invert max-w-none', fragment && isFootnoteBlock(children) && 'footnote-def', className)}>
      <ReactMarkdown remarkPlugins={remarkPlugins} remarkRehypeOptions={remarkRehypeOptions} rehypePlugins={rehypePlugins} urlTransform={urlTransform}>
        {fragment ? renderableFragment(children) : children}
      </ReactMarkdown>
    </div>
  )
})
