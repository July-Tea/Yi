/** AI 的回答：对话、就地问 AI、评论回复、笔记页里的回答都用它。出处收成小页码，和笔记里的一样。 */
import { useMemo } from 'react'
import { withoutOpenCite } from '@shared/cite'
import { Markdown } from '@/components/markdown'
import { CiteHome } from '@/lib/cite-home'

/** 只指着一页的链接也写成 p.3，样子由 CSS 管 */
const pages = (text: string) => (text.includes('(#page-') ? text.replace(/\[[^\]\n]*\]\(#page-(\d+)(?:[ \t]+"[^"\n]*")?\)/g, '[p.$1](#page-$1 "第 $1 页")') : text)

export function Answer({ docId, children, live, className, sidebar = true }: { docId: string; children: string; /** 还在往外写 */ live?: boolean; className?: string; sidebar?: boolean }) {
  const text = useMemo(() => pages(live ? withoutOpenCite(children) : children), [children, live])
  return <CiteHome.Provider value={docId}><Markdown docId={docId} sidebar={sidebar} className={className}>{text}</Markdown></CiteHome.Provider>
}
