/**
 * 找疑似断段：没有收尾的段落，和开头像接着上文的段落。不调用模型，也不改稿子，只给「修改」Agent 当线索。
 * 自动缝合（stitch.ts）只接规则能确定的；这里把剩下的列出来，由 Agent 对照原页判断。
 */
import { markerOf } from '@shared/columns'
import { splitParagraphs } from '@shared/paragraphs'
import { isFloat, isProse } from './stitch'

export interface Break {
  /** 断口在第几行（从 1 数起，和 read 的 offset 一致） */
  line: number
  /** cut：前半段没收尾，后面有一段像是接着它的；open：没收尾，看不出接哪；orphan：开头像接着上文，前面却已经收尾 */
  kind: 'cut' | 'open' | 'orphan'
  /** 有把握：断在逗号、连字符、虚词上，或后一段以小写开头 */
  strong: boolean
  /** 断口前的几个字；orphan 是那一段的开头。都是稿子原文 */
  text: string
  /** 像是接着它的那一段：第几行、开头几个字 */
  next?: { line: number; text: string }
}

const REFERENCES = /^#{1,6}\s*(?:\d+\.?\s*)?(?:references?|bibliography|works cited|literature cited|参考文献|参考资料)/i
const HEADING = /^#{1,6}\s/
const FORMULA = /^(?:\$\$|\\\[)/
const CJK = /[\u3400-\u9fff]/
/** 段尾的脚注号、加粗、斜体、引号和括号不算，看它们前面是什么 */
const bare = (s: string) => s.trimEnd().replace(/(?:\[\^[^\]\s]+\]|<sup>[^<]*<\/sup>|[*_”’"'」』）)\]\s])+$/u, '')
const FINISHED = /[.!?。！？…:：]$/
const DANGLING = /(?:[,，、;；\-‐–—(（]|(?:^|\s)(?:the|an?|of|in|on|at|to|for|from|with|by|and|or|but|nor|that|which|who|whose|as|than|if|is|are|was|were|be|been|has|have|had|this|these|those|their|its|our|between|into|not|both|either|such|may|can|will|would|should))$/i
const CONTINUES = /^(?:\p{Ll}|[,;)\]，、；）])/u
/** 公式后面的「where x is …」本来就是小写开头 */
const AFTER_FORMULA = /^(?:where|with|and|for|in which|when|if|such that|which|so that|or|then|subject to)\b/i
const NOT_TEXT = /^(?:\S+@\S+|https?:\/\/\S+|doi\b.*|(?:\*\*|_)*(?:key\s?words?|jel|authors?|correspondence|received|accepted|关键词)\b.*)$/i

const clip = (s: string, n: number, fromEnd = false) => { const t = s.trim(); return t.length <= n ? t : fromEnd ? t.slice(-n) : t.slice(0, n) }

/** 每一段从第几行开始 */
function lineNumbers(markdown: string, blocks: string[]): number[] {
  const text = markdown.replace(/\r\n/g, '\n')
  let at = 0
  let line = 1
  return blocks.map((block) => {
    const start = text.indexOf(block, at)
    if (start < 0) return line
    for (let i = at; i < start; i++) if (text[i] === '\n') line++
    at = start
    return line
  })
}

export function findBreaks(markdown: string): Break[] {
  const blocks = splitParagraphs(markdown)
  const lines = lineNumbers(markdown, blocks)
  // 标题、作者、单位都没有句号：第二个标题之前，只看够长的正文
  const headings = blocks.flatMap((b, i) => (HEADING.test(b) ? [i] : []))
  const front = headings[1] ?? 0
  const refs = blocks.findIndex((b) => REFERENCES.test(b))
  const refsEnd = refs < 0 ? -1 : headings.find((i) => i > refs) ?? blocks.length
  const skip = (i: number) => refs >= 0 && i > refs && i < refsEnd
  const prose = (i: number) => i < blocks.length && !skip(i) && isProse(blocks[i]) && !FORMULA.test(blocks[i]) && !NOT_TEXT.test(blocks[i])
  /** 图、表、题注、并排标记都可能隔在一句话中间 */
  const between = (i: number) => isFloat(blocks[i]) || !!markerOf(blocks[i])
  const out: Break[] = []
  const joined = new Set<number>()

  for (let i = 0; i < blocks.length; i++) {
    if (!prose(i)) continue
    const block = blocks[i]
    if (i < front && block.length < 200) continue
    if (!joined.has(i) && CONTINUES.test(block.trimStart())) {
      let before = i - 1
      while (before >= 0 && between(before)) before--
      const formula = before >= 0 && FORMULA.test(blocks[before])
      if (!(formula && AFTER_FORMULA.test(block)) && before >= 0) out.push({ line: lines[i], kind: 'orphan', strong: !formula, text: clip(block, 80) })
    }
    const end = bare(block)
    if (FINISHED.test(end) || end.length < (CJK.test(block) ? 15 : 30)) continue
    const dangling = DANGLING.test(end)
    let j = i + 1
    while (j < blocks.length && between(j) && j - i <= 12) j++
    // 公式、列表、代码前的引导语常常没有标点
    if (j < blocks.length && !HEADING.test(blocks[j]) && !isProse(blocks[j])) continue
    const continues = prose(j) && CONTINUES.test(blocks[j].trimStart())
    // 段尾是括号或引号的，多半只是漏了句号：后面接得上才算
    const closed = /[)）\]”’"」』]$/.test(block.trimEnd().replace(/(?:\[\^[^\]\s]+\]|<sup>[^<]*<\/sup>|[*_])+$/, ''))
    if (closed && !continues) continue
    if (prose(j) && (continues || dangling)) {
      joined.add(j)
      out.push({ line: lines[i] + block.split('\n').length - 1, kind: 'cut', strong: true, text: clip(block, 80, true), next: { line: lines[j], text: clip(blocks[j], 60) } })
    } else out.push({ line: lines[i] + block.split('\n').length - 1, kind: 'open', strong: dangling, text: clip(block, 80, true) })
  }
  return out
}
