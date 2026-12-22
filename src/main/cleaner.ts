/** AI Markdown 清洗：分块、上下文衔接、断点缓存。从原 Python MarkdownCleaner 移植。 */
import { CONTENT_PROMPT } from './prompt'
import { finalizeLayout, organizeMarkdown } from './markup'
import { Llm, LlmError, configured, type ModelConf } from './llm'
import { feedbackFor, verify, type Verdict } from './verify'
import { logger, ms } from './log'
import { splitParagraphs } from '@shared/paragraphs'
import { describe } from './unresolved'
import type { ReviewQuestion } from '@shared/types'
import { ChunkBudget, estimateTokens, isTable, planEnd, splitUnits, type Halves } from './chunking'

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
  /** 每块预计输出的起始目标（token），之后随校验结果自动调整 */
  targetTokens?: number
  /** 用户偏好（已拼好的提示词片段），追加在整理提示词后 */
  preferences?: string
  /** 原 PDF 与 Agent 模型：怎么都校验不过的块，看着原页重做一次 */
  original?: Original
  /** 图表残留的行（旁边已有那张图）：可删可留，不按丢内容算 */
  residue?: ReadonlySet<string>
  /** 正在看哪一页（看完为空）、已修好几处 */
  onRescue?: (page: number | undefined, fixed: number) => void
  cacheDir?: string
  signal?: AbortSignal
  onProgress?: (current: number, total: number) => void
}

export interface Original {
  agent: ModelConf
  /** 这段内容在哪几页，找不准返回空 */
  find(text: string): Promise<number[]>
  image(page: number): Promise<string>
  text(page: number): Promise<string>
}

/** 清洗过程的统计，只含计数，写入日志与 review.json。 */
export interface CleanStats {
  chunks: number
  repaired: number
  fallback: number
  split: number
  /** 对照原页后修好的块数 */
  rescued: number
}

export const TARGET_TOKENS = 2000
/** 校验没过时，比这长的块拆小重做，比这短的带着反馈重做 */
const SPLIT_ABOVE = 1000
const MAX_DEPTH = 8
/** 一篇最多对照原页重做几块；丢了整段的更要紧，名额放宽 */
const RESCUES = 12
const RESCUES_LOST = 24

/** 上下文只供参考：过长的块（多半是大表格）只留靠近当前块的那一截。 */
const CONTEXT_CHARS = 3000
const tail = (b: string) => (b.length > CONTEXT_CHARS ? b.slice(-CONTEXT_CHARS) : b)
const head = (b: string) => (b.length > CONTEXT_CHARS ? b.slice(0, CONTEXT_CHARS) : b)
const severity = (v: Verdict) => v.lost.length * 100 + v.issues.length

export class MarkdownCleaner {
  private worker: Llm
  readonly stats: CleanStats = { chunks: 0, repaired: 0, fallback: 0, split: 0, rescued: 0 }
  /** 到最后也没能确认的地方 */
  readonly unresolved: ReviewQuestion[] = []
  private agent?: Llm
  private rescues = 0
  private seesImages = true

  private budget: ChunkBudget

  constructor(private opt: CleanerOptions) {
    this.budget = new ChunkBudget(opt.targetTokens ?? TARGET_TOKENS)
    const shared = { cacheDir: opt.cacheDir, signal: opt.signal }
    this.worker = new Llm(opt.worker, shared)
    if (opt.original && configured(opt.original.agent)) this.agent = new Llm(opt.original.agent, shared)
  }

  /** 让 Agent 模型看着原页重做一块。没有更好的结果就返回 null；这一步出任何问题都不影响整篇。 */
  private async rescue(original: string, payloadFor: (chunk: string, feedback?: string) => string, before?: Verdict): Promise<{ text: string; verdict: Verdict } | null> {
    const { original: pdf, signal } = this.opt
    if (!this.agent || !pdf || this.rescues >= (!before || before.lost.length ? RESCUES_LOST : RESCUES)) return null
    try {
      const pages = await pdf.find(original)
      if (!pages.length) return null
      this.rescues++
      this.opt.onRescue?.(pages[0], this.stats.rescued)
      const layer = (await Promise.all(pages.map((n) => pdf.text(n)))).join('\n\n')
      const ask = async (withImages: boolean) => {
        const images = withImages ? await Promise.all(pages.map((n) => pdf.image(n))) : undefined
        const help = withImages
          ? '附图是这一块所在的 PDF 原页。文字、数字、表格的行列和阅读顺序以原页为准，提取时弄乱或弄丢的照原页恢复；看不清的保持 CURRENT CHUNK 的写法，不要猜。'
          : 'ORIGINAL PAGE TEXT 是这一块所在 PDF 原页的文字（没有排版，只供核对内容）：\n' + layer + '\n\n提取时弄乱或弄丢的内容以它为准恢复。'
        return this.agent!.chat({
          system: CONTENT_PROMPT + (this.opt.preferences ?? ''), images, tag: 'clean-rescue',
          user: payloadFor(original, (before ? feedbackFor(before) + '\n' : '') + help + '\n原页上还有前后文，只输出 CURRENT CHUNK 对应的部分。')
        })
      }
      let text: string
      try {
        text = await ask(this.seesImages)
      } catch (e) {
        const status = (e as { status?: number }).status ?? 0
        if (signal?.aborted || !this.seesImages || ![400, 404, 413, 415, 422].includes(status)) throw e
        log.warn(`Agent 模型不接受图片（status=${status}），改用原页文字对照`)
        this.seesImages = false
        text = await ask(false)
      }
      const verdict = verify(original, text, { optional: this.opt.residue, known: layer })
      log.info(`对照原页重做（${pages.length} 页）：${verdict.ok ? '通过' : verdict.issues.map((i) => i.kind + ' ' + i.detail).join('；')}`)
      return verdict.ok || (before && !verdict.lost.length && severity(verdict) < severity(before)) ? { text, verdict } : null
    } catch (e) {
      if (signal?.aborted) throw e
      if (!(e instanceof LlmError)) this.agent = undefined // 密钥、网络之类的问题，后面的块也别再试
      log.warn(`对照原页重做没有成功（${e instanceof LlmError ? e.kind : 'status=' + ((e as { status?: number }).status ?? '-')}）`)
      return null
    } finally {
      this.opt.onRescue?.(undefined, this.stats.rescued)
    }
  }

  private note(source: string, final: string, verdict: Verdict) {
    const q = describe(source, final, verdict)
    if (q && !this.unresolved.some((x) => x.where === q.where)) this.unresolved.push(q)
  }

  /**
   * 清洗一个块并自行复核。预计太长的先拆开；校验不过时，长块拆小重做，短块带着“缺了什么”重做；
   * 还不行就让 Agent 模型看着原页重做，仍不行才保留原文并记下来，绝不静默丢内容。输出被截断、超时也拆开重来。
   * checked：拼回去以后上一层还会再校验一次，小出入交给上一层处理。
   */
  private async cleanBlock(payloadFor: (chunk: string, feedback?: string) => string, units: string[], depth = 0, afterFail = false, checked = false): Promise<string> {
    const { signal } = this.opt
    const original = units.join('\n\n')
    const size = estimateTokens(original)
    signal?.throwIfAborted()
    const halves = depth < MAX_DEPTH ? splitUnits(units) : null
    const known = this.unresolved.length
    const inHalves = async ({ parts, join }: Halves, failed: boolean, again = checked) => {
      this.stats.split++
      const first = await this.cleanBlock(payloadFor, parts[0], depth + 1, failed, again)
      return join(first, await this.cleanBlock(payloadFor, parts[1], depth + 1, failed, again))
    }
    if (size > this.budget.limit && halves) return inHalves(halves, afterFail)

    const candidates: { text: string; verdict: Verdict }[] = []
    const tryModel = async (feedback?: string) => {
      const text = await this.worker.chat({ system: CONTENT_PROMPT + (this.opt.preferences ?? ''), user: payloadFor(original, feedback), tag: feedback ? 'clean-retry' : 'clean' })
      this.budget.observe(size, this.worker.outputTokens)
      const verdict = verify(original, text, { optional: this.opt.residue })
      candidates.push({ text, verdict })
      return verdict
    }
    try {
      let verdict = await tryModel()
      if (verdict.ok) {
        if (!afterFail) this.budget.passed()
        return candidates[0].text
      }
      // 表格没过校验与块大小无关（实测各种大小都差不多），不因此缩小后面的块
      if (!afterFail && !units.some((u) => splitParagraphs(u).some(isTable))) this.budget.failed()
      log.warn(`块校验未通过：${verdict.issues.map((i) => i.kind + ' ' + i.detail).join('；')}`)
      // 同样大小原样重做，多半得到同样的结果；只拆一次，免得误报时越拆越碎。
      if (halves && !afterFail && size > SPLIT_ABOVE) {
        const text = await inHalves(halves, true, true)
        candidates.push({ text, verdict: verify(original, text, { optional: this.opt.residue }) })
        verdict = candidates[1].verdict
      } else if (!afterFail || verdict.lost.length) verdict = await tryModel(feedbackFor(verdict)) // 拆过仍有小出入的，不再重做
      if (verdict.ok) {
        this.stats.repaired++
        return candidates[candidates.length - 1].text
      }
    } catch (e) {
      // 输出被截断 / 空回复 / 网关超时：这一块对模型来说太重。拆成两半重做；拆不动就保留这块原文，整篇继续。
      if (!candidates.length && e instanceof LlmError && (e.kind === 'length' || e.kind === 'empty' || e.kind === 'timeout')) {
        this.budget.failed()
        if (halves) {
          log.warn(`模型没能完成这一块（${e.kind}，预计 ${Math.round(size)} token），拆成两半重做`)
          return inHalves(halves, true)
        }
        const redone = await this.rescue(original, payloadFor)
        if (redone) {
          this.stats.rescued++
          this.opt.onRescue?.(undefined, this.stats.rescued)
          return redone.text
        }
        this.stats.fallback++
        log.warn(`模型没能完成这一块（${e.kind}），无法再拆，保留该块原文`)
        const kept = organizeMarkdown(original).trimEnd()
        this.note(original, kept, { ok: false, issues: [{ kind: 'lost', detail: '' }], lost: [original] })
        return kept
      }
      if (!(e instanceof LlmError) || !candidates.length) throw e
      log.warn(`重试时模型调用失败，改用已有的最佳结果: ${e.message}`)
    }
    // 所有尝试都没通过：选最接近的（一样好取后一次）；比原文还差（丢了整段）就直接保留原文。
    let best = candidates.reduce((a, b) => (severity(b.verdict) <= severity(a.verdict) ? b : a))
    if (!checked || best.verdict.lost.length) {
      const redone = await this.rescue(original, payloadFor, best.verdict)
      if (redone) best = redone
      if (redone?.verdict.ok) {
        this.unresolved.length = known // 整块都换成新的了，拆开时记下的不再作数
        this.stats.rescued++
        this.opt.onRescue?.(undefined, this.stats.rescued)
        return redone.text
      }
    }
    if (best.verdict.lost.length) {
      this.stats.fallback++
      log.warn(`块多次清洗仍丢内容，保留该块原文（${units.length} 段）`)
      const kept = organizeMarkdown(original).trimEnd()
      this.unresolved.length = known
      this.note(original, kept, best.verdict)
      return kept
    }
    this.stats.repaired++
    if (!checked) this.note(original, best.text, best.verdict)
    return best.text
  }

  async organize(raw: string, writePartial?: (text: string) => Promise<void>): Promise<string> {
    let paragraphs = groupFigures(splitParagraphs(raw))
    log.info(`开始清洗：原文 ${raw.length} 字符，分得 ${paragraphs.length} 个结构块，每块目标 ${Math.round(this.budget.target)} token，模型 ${this.opt.worker.model}`)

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

    // 旁边已经有原图的假表格：直接告诉模型，免得它拿不准是删是留
    const residueNote = (chunk: string) => {
      const n = splitParagraphs(chunk).filter((b) => isTable(b) && b.split('\n').every((l) => this.opt.residue?.has(l.trim()))).length
      return n ? `\n\nHINT (do not output):\nCURRENT CHUNK 里有 ${n} 个大半是空格子的“表格”，很可能是邻近图片里的坐标轴、图例文字被误抽成了表格。确认与邻近图片重复就整块删去；若是真正的数据表格则完整保留。` : ''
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

    const sizes = paragraphs.map((b) => estimateTokens(b))
    const isHeading = (i: number) => /^#{1,6}\s+[^\n]+$/.test(paragraphs[i])
    let start = 0
    while (start < paragraphs.length) {
      this.opt.signal?.throwIfAborted()
      this.opt.onProgress?.(start, paragraphs.length)
      const end = planEnd(sizes, isHeading, start, this.budget.target, estimateTokens(pending))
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
      const preview = paragraphs.slice(end, end + 2).map(head).join('\n\n')
      const payloadFor = (chunk: string, feedback?: string) =>
        'CONTEXT (do not output):\n' +
        (combined || '(none)') +
        '\n\nNEXT (preview only; do not output):\n' +
        preview +
        residueNote(chunk) +
        '\n\nCURRENT CHUNK (output this only):\n' +
        chunk +
        (feedback ? '\n\nVERIFIER FEEDBACK (not part of the document):\n' + feedback : '')
      log.debug(`块 ${start + 1}-${end}/${paragraphs.length}，目标=${Math.round(this.budget.target)}，预计=${Math.round(units.reduce((n, u) => n + estimateTokens(u), 0))}，pending=${pending.length}字符，上下文=${combined.length}字符`)
      this.stats.chunks++
      const cleaned = await this.cleanBlock(payloadFor, units)

      const blocks = splitParagraphs(cleaned)
      // 末段可能被分页切断，留到下一块一起定稿；大表格已经完整，不必再抄一遍
      const last = blocks.at(-1)
      pending = end < paragraphs.length && last && !(isTable(last) && estimateTokens(last) > 600) ? blocks.pop()! : ''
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
      context = chunks.slice(-2).map(tail).join('\n\n')
      rawContext = paragraphs.slice(Math.max(start, end - 2), end).map(tail).join('\n\n')
      start = end
    }
    this.opt.onProgress?.(paragraphs.length, paragraphs.length)
    log.info(`清洗完成：输出 ${chunks.length} 个块（${JSON.stringify(this.stats)}），开始定稿排版`)
    return finalizeLayout(raw, chunks.join('\n\n'))
  }
}
