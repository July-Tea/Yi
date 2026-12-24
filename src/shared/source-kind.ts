import { isFootnoteBlock } from './footnotes'
import { captionOf } from './captions'
import { stripSize } from './columns'

/** 一段源码在阅读版式里该按什么排：标题、注释、列表、引用、普通文字照渲染后的样子；表格、公式、代码、整段 HTML 是 raw，用等宽。 */
export type SourceKind = 'h1' | 'h2' | 'h3' | 'h4' | 'note' | 'list' | 'quote' | 'caption' | 'text' | 'raw'

const DELIMITER = /^[ \t]*\|?[ \t]*:?-+:?[ \t]*(?:\|[ \t]*:?-+:?[ \t]*)+\|?[ \t]*$/m
/** 这些标签只是夹在句子里，段落仍是文字 */
const INLINE_HTML = /^<\/?(?:a|abbr|b|br|cite|code|del|em|i|ins|kbd|mark|q|s|small|span|strong|sub|sup|u)\b/i
const IMAGES_ONLY = /^(?:!\[[^\]]*\]\([^)]*\)\s*)+$/

export function sourceKind(block: string): SourceKind {
  const text = block.trimStart()
  const heading = /^(#{1,6})[ \t]/.exec(text)
  if (heading && !text.trimEnd().includes('\n')) return heading[1].length > 4 ? 'text' : (`h${heading[1].length}` as SourceKind)
  if (isFootnoteBlock(text)) return 'note'
  if (/^(?:```|~~~|\$\$|\\\[|\|)/.test(text) || DELIMITER.test(text) || IMAGES_ONLY.test(stripSize(text))) return 'raw'
  if (/^<[!/a-z]/i.test(text) && !INLINE_HTML.test(text) && !/^<(?:https?:|mailto:)/i.test(text)) return 'raw'
  if (captionOf(block)) return 'caption'
  if (/^(?:[-*+]|\d{1,9}[.)])[ \t]/.test(text)) return 'list'
  if (text.startsWith('>')) return 'quote'
  return 'text'
}
