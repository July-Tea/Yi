import { useContext, type ReactNode } from 'react'
import type { CiteKind } from '@shared/cite'
import { CiteHome } from '@/lib/cite-home'
import { citeInfo, useCites } from '@/lib/cites'

/** 排好的块里的出处 */
export function MarkdownCite({ kind, quote, label, href, title, children }: { kind: CiteKind; quote: string; label: string; href: string; title?: string; children?: ReactNode }) {
  const doc = useContext(CiteHome)
  useCites()
  if (!doc) return <a href={href} title={title}>{children}</a>
  const info = citeInfo(doc, { quote: quote || null, label, href })
  return <span className={kind === 'chip' ? 'yi-cite' : 'yi-cite-from'} data-cite={kind} data-href={href} data-quote={quote} data-label={label} data-lost={kind === 'chip' && info.lost ? '' : undefined}>{kind === 'chip' ? info.label : info.where || '原文'}</span>
}
