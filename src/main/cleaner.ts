/** AI Markdown 清洗：分块、上下文衔接、断点缓存。从原 Python MarkdownCleaner 移植。 */
import { CONTENT_PROMPT } from './prompt'
import { finalizeLayout, organizeMarkdown } from './markup'
import { Llm, LlmError, configured, type ModelConf } from './llm'
import { feedbackFor, verify, type Verdict } from './verify'
import { logger, ms } from './log'
import { splitParagraphs } from '@shared/paragraphs'

export { splitParagraphs }

const log = logger('cleaner')

const FIGURE_IMG = /^!\[[^\]]*\]\([^\n]+\)$/

/** 让模型在同一次请求里看到图片、重复 OCR 与图注。 */
export function groupFigures(blocks: string[]): string[] {
  const grouped: string[] = []
  let index = 0
  while (index < blocks.length) {
    let end = index + 1
    if (FIGURE_IMG.test(blocks[index].trim())) {
      for (let cursor = index + 1; cursor < Math.min(index + 40, blocks.length); cursor++) {
        if (/^(?:\*\*|#{1,6}\s*)?(?:Figure|Fig\.|图)\s*\d/i.test(blocks[cursor])) {
          end = cursor + 1
          break
        }
        if (/^#/.test(blocks[cursor])) break
      }
    } else if (/^(?:\*\*)?Table\s+\d+[.:]/i.test(blocks[index])) {
      let cursor = index + 1
      while (cursor < blocks.length && /^(?:\||<table\b|(?:\*\*)?Table\s+\d+[.:]|Note[:.]|Source[:.])/i.test(blocks[cursor]))
        cursor++
      end = cursor
    }
    const floating = end > index + 1
    const previous = grouped.length ? grouped[grouped.length - 1] : ''
    const interrupted =
      floating &&
      previous &&
      (previous.includes(' ') || previous === 'As' || previous === 'as') &&
      !/^(?:#|!\[|\||<table|\$\$)/.test(previous) &&
      !/[.!?:。！？：][\s*_]*$/.test(previous)
    let parts = blocks.slice(index, end)
    if (interrupted) {
      parts = [grouped.pop()!, ...parts]
      if (end < blocks.length && !/^(?:#|!\[|\||<table|\$\$)/.test(blocks[end])) {
        parts.push(blocks[end])
        end++
      }
    }
    grouped.push(parts.join('\n\n'))
    index = end
  }
  return grouped
}

export interface CleanerOptions {
  worker: ModelConf
  /** 更强的模型：小模型两次都过不了校验时接手。未配置则只用 worker。 */
  supervisor?: ModelConf
  chunkParagraphs: number
  cacheDir?: string
  signal?: AbortSignal
  onProgress?: (current: number, total: number) => void
}

/** 清洗过程的统计，只含计数，写入日志与 review.json。 */
export interface CleanStats {
  chunks: number
  repaired: number
  escalated: number
  fallback: number
  split: number
}

const outputCost = (value: string) => [...value].reduce((sum, ch) => sum + (ch.charCodeAt(0) < 128 ? 0.5 : 2), 0)
const severity = (v: Verdict) => v.lost.length * 100 + v.issues.length

export class MarkdownCleaner {
  private worker: Llm
  private supervisor?: Llm
  readonly stats: CleanStats = { chunks: 0, repaired: 0, escalated: 0, fallback: 0, split: 0 }

  constructor(private opt: CleanerOptions) {
    const shared = { cacheDir: opt.cacheDir, signal: opt.signal }
    this.worker = new Llm(opt.worker, shared)
    if (opt.supervisor && configured(opt.supervisor)) this.supervisor = new Llm(opt.supervisor, shared)
  }

  /**
   * 清洗一个块并自行复核：校验不过就带着“缺了什么”重做；仍不过交给主管模型；
   * 都不行就保留原文，绝不静默丢内容。输出被截断时把块对半拆开重来。
   */
  private async cleanBlock(payloadFor: (chunk: string, feedback?: string) => string, paragraphs: string[], depth = 0): Promise<string> {
    const { signal } = this.opt
    const original = paragraphs.join('\n\n')
    signal?.throwIfAborted()
    const candidates: { text: string; verdict: Verdict }[] = []
    const tryModel = async (llm: Llm, feedback?: string) => {
      const text = await llm.chat({ system: CONTENT_PROMPT, user: payloadFor(original, feedback), tag: feedback ? 'clean-retry' : 'clean' })
      const verdict = verify(original, text)
      candidates.push({ text, verdict })
      return verdict
    }
    try {
      let verdict = await tryModel(this.worker)
      if (verdict.ok) return candidates[0].text
      log.warn(`块校验未通过：${verdict.issues.map((i) => i.kind + ' ' + i.detail).join('；')}`)
      verdict = await tryModel(this.worker, feedbackFor(verdict))
      if (verdict.ok) {
        this.stats.repaired++
        return candidates[candidates.length - 1].text
      }
      if (this.supervisor) {
        verdict = await tryModel(this.supervisor, feedbackFor(verdict))
        if (verdict.ok) {
          this.stats.escalated++
          return candidates[candidates.length - 1].text
        }
      }
    } catch (e) {
      // 输出被截断 / 空回复 / 网关超时：这一块对模型来说太重。拆成两半重做；拆不动就保留这块原文，整篇继续。
      if (!candidates.length && e instanceof LlmError && (e.kind === 'length' || e.kind === 'empty' || e.kind === 'timeout')) {
        if (paragraphs.length > 1 && depth < 3) {
          this.stats.split++
          const mid = Math.ceil(paragraphs.length / 2)
          log.warn(`模型没能完成这一块（${e.kind}），把 ${paragraphs.length} 段拆成两半重做`)
          const first = await this.cleanBlock(payloadFor, paragraphs.slice(0, mid), depth + 1)
          const second = await this.cleanBlock(payloadFor, paragraphs.slice(mid), depth + 1)
          return first + '\n\n' + second
        }
        this.stats.fallback++
        log.warn(`模型没能完成这一块（${e.kind}），无法再拆，保留该块原文`)
        return organizeMarkdown(original).trimEnd()
      }
      if (!(e instanceof LlmError) || !candidates.length) throw e
      log.warn(`重试时模型调用失败，改用已有的最佳结果: ${e.message}`)
    }
    // 所有尝试都没通过：选最接近的；比原文还差（丢了整段）就直接保留原文。
    const best = candidates.reduce((a, b) => (severity(b.verdict) < severity(a.verdict) ? b : a))
    if (best.verdict.lost.length) {
      this.stats.fallback++
      log.warn(`块多次清洗仍丢内容，保留该块原文（${paragraphs.length} 段）`)
      return organizeMarkdown(original).trimEnd()
    }
    this.stats.repaired++
    return best.text
  }

  async organize(raw: string, writePartial?: (text: string) => Promise<void>): Promise<string> {
    const { chunkParagraphs } = this.opt
    if (chunkParagraphs < 1) throw new Error('每块段落数必须至少为 1')
    let paragraphs = groupFigures(splitParagraphs(raw))
    log.info(`开始清洗：原文 ${raw.length} 字符，分得 ${paragraphs.length} 个结构块，每块上限 ${chunkParagraphs} 段，模型 ${this.opt.worker.model}${this.supervisor ? ' / 主管 ' + this.opt.supervisor!.model : ''}`)

    // 无标签摘要与首页页脚需与标题一起编辑，而不是成为不可改的上文。
    let frontEnd = 0
    if (paragraphs.length && /^#\s+/.test(paragraphs[0])) {
      paragraphs.slice(1, 25).forEach((block, i) => {
        if (/(?:^|\n)(?:Email|E-mail|邮箱)\s*[:：]|mailto:|^Received\s*:|^©|^This is an Open Access article/i.test(block))
          frontEnd = i + 2
      })
      if (frontEnd) {
        const end = Math.min(frontEnd + 1, paragraphs.length)
        paragraphs = [paragraphs.slice(0, end).join('\n\n'), ...paragraphs.slice(end)]
      }
    }
    if (paragraphs.slice(0, 12).some((b) => /^#{1,6}\s+(?:Abstract|摘要)\s*$/i.test(b))) {
      let correspondenceEnd: number | null = null
      paragraphs.slice(0, 25).forEach((block, i) => {
        if (/(?:^|\n)(?:Email|E-mail|邮箱)\s*[:：]|mailto:/i.test(block)) correspondenceEnd = i + 1
      })
      if (correspondenceEnd !== null) {
        let end: number = correspondenceEnd
        if (end < paragraphs.length && paragraphs[end].startsWith('![')) end = Math.min(end + 2, paragraphs.length)
        paragraphs = [paragraphs.slice(0, end).join('\n\n'), ...paragraphs.slice(end)]
      }
    }

    const chunks: string[] = []
    let context = ''
    let rawContext = ''
    let pending = ''
    let sectionPath: string[] = []
    const metadataContext = paragraphs
      .slice(0, 30)
      .filter((b) => /DOI\s*:|mailto:|corresponding author|affiliation|<sup>[a-z]<\/sup>|通讯作者|邮箱/i.test(b))
      .join('\n\n')
      .slice(0, 6000)

    let start = 0
    while (start < paragraphs.length) {
      this.opt.signal?.throwIfAborted()
      this.opt.onProgress?.(start, paragraphs.length)
      let end = start
      let cost = outputCost(pending)
      while (end < Math.min(start + chunkParagraphs, paragraphs.length)) {
        const next = outputCost(paragraphs[end]) + 2
        if (end > start && cost + next > 6000) break // 保守的输出长度估计，非 tokenizer
        cost += next
        end++
      }
      let combined = context
      if (rawContext)
        combined = 'CLEANED PREVIOUS TAIL:\n' + context + '\n\nSOURCE PREVIOUS TAIL:\n' + rawContext
      if (sectionPath.length)
        combined =
          'SECTION PATH (established heading hierarchy; do not output):\n' + sectionPath.join('\n') + '\n\n' + combined
      if (metadataContext && start === 0)
        combined =
          'DOCUMENT METADATA SOURCE (reference only; output each value only where it belongs):\n' +
          metadataContext +
          '\n\n' +
          combined

      const units = [...(pending ? [pending] : []), ...paragraphs.slice(start, end)]
      const preview = paragraphs.slice(end, end + 2).join('\n\n')
      const payloadFor = (chunk: string, feedback?: string) =>
        'CONTEXT (do not output):\n' +
        (combined || '(none)') +
        '\n\nNEXT (preview only; do not output):\n' +
        preview +
        '\n\nCURRENT CHUNK (output this only):\n' +
        chunk +
        (feedback ? '\n\nVERIFIER FEEDBACK (not part of the document):\n' + feedback : '')
      log.debug(`块 ${start + 1}-${end}/${paragraphs.length}，pending=${pending.length}字符，上下文=${combined.length}字符`)
      this.stats.chunks++
      const cleaned = await this.cleanBlock(payloadFor, units)

      const blocks = splitParagraphs(cleaned)
      pending = end < paragraphs.length && blocks.length ? blocks.pop()! : ''
      chunks.push(...blocks)
      for (const block of blocks) {
        const heading = /^(#{1,6})\s+[^\n]+$/.exec(block)
        if (heading) {
          const level = heading[1].length
          sectionPath = sectionPath.filter((h) => h.split(' ', 1)[0].length < level)
          sectionPath.push(block)
        }
      }
      await writePartial?.(chunks.concat(pending ? [pending] : []).join('\n\n') + '\n')
      context = chunks.slice(-2).join('\n\n')
      rawContext = paragraphs.slice(Math.max(start, end - 2), end).join('\n\n')
      start = end
    }
    this.opt.onProgress?.(paragraphs.length, paragraphs.length)
    log.info(`清洗完成：输出 ${chunks.length} 个块（${JSON.stringify(this.stats)}），开始定稿排版`)
    return finalizeLayout(raw, chunks.join('\n\n'))
  }
}
