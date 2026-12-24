/**
 * 题注和附注：文字就是普通段落，是什么、怎么对齐写在紧跟其后的一行注释里：
 *
 *   **Table 1.** Descriptive statistics
 *   <!-- caption: align=center -->
 *
 *   *Note.* Standard errors in parentheses.
 *   <!-- note -->
 *
 * 对齐由模型照原页写，不写就是靠左。不认识这行注释的软件照常显示一段文字。
 * 没写注释的（以前的稿子，多半是 > 引用，也有普通段落）按开头的编号认；认错了写 <!-- caption: off -->，就当它是正文。
 */
export type Align = 'left' | 'center' | 'right'
export interface Caption { kind: 'caption' | 'note'; align: Align; /** 稿子里写明了，不是按开头认的 */ written: boolean }

const COMMENT = /\n[ \t]*<!--[ \t]*(caption|note)[ \t]*(?::[ \t]*([^\n]*?))?[ \t]*-->[ \t]*$/i
/** 单独一行注释：前面空了一行，不知道说的是哪一段 */
export const isLooseMark = (block: string): boolean => /^\s*<!--/.test(block) && COMMENT.test('\n' + block.trim())
export const stripCaption = (block: string): string => (block.includes('<!--') ? block.replace(COMMENT, '') : block)

const NAMES = ['Figure', 'Fig\\.?', 'Table', 'Box', 'Algorithm', 'Scheme', 'Exhibit', 'Listing', 'Chart', 'Map', 'Plate', 'Video', 'Movie']
const NUMBER = '(?:(?:[A-Z]{1,2}[.-]?)?\\d{1,3}(?:[.-]\\d{1,3})*[a-z]?|[IVX]+)(?![A-Za-z\\d])'
const LABEL = new RegExp(`^(?:(?:Supplementary|Supplemental|Appendix|Online Appendix|Extended Data)\\s+)?(?:(${NAMES.map((n) => `${n}|${n.toUpperCase()}`).join('|')})\\s*${NUMBER}|(附图|附表|图|表|算法|专栏)\\s*(?:${NUMBER}|[一二三四五六七八九十]+))`)
/** 编号后面跟着这些才是题注，「Table 1 shows …」「Table 1–3」是正文 */
const BREAK = /^[ \t]*(?:[.:：．|、。]|[—–](?!\s*[\dA-Z]?\d)|-\s|\n|$)/
const NOTE = /^(?:Notes?|NOTES?|(?:Data )?Sources?|SOURCES?|注|资料来源|数据来源)\s*[*_]*\s*[:：.．]/
const QUOTED_NOTE = /^(?:(?:说明|附注|注释|来源)\s*[*_]*\s*[:：.．]|p\s*[<＜])/i

/** 不看注释，只凭开头的字认。 */
function guess(block: string): Caption['kind'] | null {
  const quoted = /^\s*>/.test(block)
  const text = (quoted ? block.replace(/^[ \t]*>[ \t]?/gm, '') : block).trim()
  if (!/^[*_\\†‡]*\s*[A-Zp注说附来资数图表算专]/.test(text) || text.includes('![')) return null
  const bare = text.replace(/^[*_\\†‡\s]+/, '')
  if (NOTE.test(bare) || (quoted && QUOTED_NOTE.test(bare))) return 'note'
  const label = LABEL.exec(bare)
  if (!label) return null
  const rest = bare.slice(label[0].length)
  if (quoted || BREAK.test(rest)) return 'caption'
  const closed = /^([*_]+)\s*/.exec(rest)
  if (closed) return /^\p{Ll}/u.test(rest.slice(closed[0].length)) ? null : 'caption'
  // 编号和标题之间只空一格的：标题是短短一行，不成句
  if (!/^\s+\S/.test(rest) || rest.includes('\n') || /[.!?。！？;；,，]$/.test(rest)) return null
  if (label[2]) return rest.length <= 60 && !/^\s+(?:显示|展示|呈现|表明|说明|给出|报告|列出|是|为|中|可)/.test(rest) ? 'caption' : null
  return rest.length <= 120 && /^\s+[\p{Lu}\d]/u.test(rest) ? 'caption' : null
}

export function captionOf(block: string): Caption | null {
  const m = block.includes('<!--') ? COMMENT.exec(block) : null
  if (!m) { const kind = guess(block); return kind && { kind, align: 'left', written: false } }
  const body = m[2] ?? ''
  if (/^off\b/i.test(body)) return null
  const align = /\balign\s*=\s*(left|center|right)\b/i.exec(body)?.[1].toLowerCase() as Align | undefined
  return { kind: m[1].toLowerCase() as Caption['kind'], align: align ?? 'left', written: true }
}

/** 标成题注或附注；null 是正文：开头像题注的写明 off，免得又被认出来。 */
export function setCaption(block: string, to: { kind: Caption['kind']; align?: Align } | null): string {
  const bare = stripCaption(block).trimEnd()
  if (!to) return guess(bare) ? `${bare}\n<!-- caption: off -->` : bare
  return `${bare}\n<!-- ${to.kind}${to.align && to.align !== 'left' ? `: align=${to.align}` : ''} -->`
}
/** 注释跟着原文走：译文、合并后的段落用它。 */
export const copyCaption = (from: string, to: string): string => stripCaption(to) + (from.includes('<!--') ? COMMENT.exec(from)?.[0].trimEnd() ?? '' : '')

const TABLE_LABEL = /^(?:(?:Supplementary|Supplemental|Appendix|Online Appendix|Extended Data)\s+)?(?:Table|附?表)/i
/** 题注说的是表还是图；没有编号、或 Box、Exhibit 这类两可的为 null */
export const captionFor = (block: string): 'table' | 'figure' | null => {
  const text = block.replace(/^[>*_#\s]+/, '')
  return TABLE_LABEL.test(text) ? 'table' : /^(?:(?:Supplementary|Supplemental|Appendix|Online Appendix|Extended Data)\s+)?(?:Fig|附?图)/i.test(text) ? 'figure' : null
}
