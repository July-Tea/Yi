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

/** 带公式、表格与本地图片（yi-asset 协议）的 Markdown 渲染。 */
export function Markdown({ docId, children, className, fragment }: { docId: string; children: string; className?: string; fragment?: boolean }) {
  // 语言决定西文字体和标点的取法：汉字占一定比例就按中文排
  const lang = (children.match(/[\u3400-\u9fff]/g)?.length ?? 0) > children.length * 0.08 ? 'zh-CN' : 'en'
  return (
    <div lang={lang} className={cn('reading prose prose-neutral dark:prose-invert max-w-none', fragment && isFootnoteBlock(children) && 'footnote-def', className)}>
      <ReactMarkdown
        remarkPlugins={[remarkGfm, remarkMath, remarkBreaks]}
        remarkRehypeOptions={{ footnoteLabel: '注释', footnoteLabelProperties: {} }}
        rehypePlugins={[rehypeRaw, [rehypeSanitize, schema], rehypeLines, rehypeKatex]}
        urlTransform={(url, key) =>
          key === 'src' && isRelative(url)
            ? `yi-asset://doc/${encodeURIComponent(docId)}/${url.split('/').map(encodeURIComponent).join('/')}`
            : url
        }
      >
        {fragment ? renderableFragment(children) : children}
      </ReactMarkdown>
    </div>
  )
}
