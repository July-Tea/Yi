/**
 * 断段缝合：双栏论文里，一个段落常被图、表、图注或换栏切成两半。
 * 这里只处理规则能确定的情形：前半段没有收尾、后半段以小写字母（或续写标点）开头，
 * 且两者之间只隔着图/表/图注。合并后，被隔开的图表紧跟在合并后的段落之后，顺序不变。
 */
import { captionOf } from '@shared/captions'
import { splitParagraphs } from '@shared/paragraphs'

const IMAGE = /^!\[[^\]]*\]\([^)]*\)(?:\s*!\[[^\]]*\]\([^)]*\))*$/
const CAPTION = /^(?:>\s*)?(?:\*\*)?(?:Figure|Fig\.|Table|图|表)\s*\d+/i
const TABLE = /^(?:\||<table\b)/i
const NOTE = /^(?:>\s*)?(?:\*\*)?(?:Note|Source|Notes)[:.]/i

export const isFloat = (b: string) => IMAGE.test(b.trim()) || CAPTION.test(b) || TABLE.test(b) || NOTE.test(b) || !!captionOf(b)
/** 普通正文段：不是标题、列表、引用、公式、代码、表格、图 */
export const isProse = (b: string) => !/^(?:#|>|[-*+]\s|\d+\.\s|\$\$|```|~~~|!\[|\||<)/.test(b) && !isFloat(b)
const ENDS = /[.!?。！？;；:：…)"”’\]*_]\s*$/
const CONT_START = /^[a-z]|^[,;)\]]|^[）、，；]/

export function canJoin(first: string, second: string): boolean {
  if (!isProse(first) || !isProse(second)) return false
  if (first.length < 30) return false
  if (ENDS.test(first)) return false
  return CONT_START.test(second.trimStart())
}

const join = (a: string, b: string) => (/[-‐]$/.test(a) && /^[a-z]/.test(b) ? a.slice(0, -1) + b : a.trimEnd() + ' ' + b.trimStart())

export interface StitchResult {
  markdown: string
  merged: number
}

export function stitch(markdown: string): StitchResult {
  const blocks = splitParagraphs(markdown)
  let merged = 0
  for (let i = 0; i < blocks.length; i++) {
    if (!isProse(blocks[i]) || ENDS.test(blocks[i]) || blocks[i].length < 30) continue
    // 向后跳过紧邻的图表块，找下一段正文。
    let j = i + 1
    while (j < blocks.length && isFloat(blocks[j]) && j - i <= 12) j++
    if (j >= blocks.length || !canJoin(blocks[i], blocks[j])) continue
    blocks[i] = join(blocks[i], blocks[j])
    blocks.splice(j, 1)
    merged++
    i-- // 合并后的段落可能仍未收尾（再被切一次），继续检查它
  }
  return { markdown: blocks.join('\n\n') + '\n', merged }
}
