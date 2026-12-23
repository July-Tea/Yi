/**
 * 确定性校验器：不调用模型，对比「清洗前」与「清洗后」的文本，判断有没有丢内容、凭空补内容或重复输出。
 * Agent 的修复回路以它为裁判；它也是单元测试可以直接覆盖的部分。
 *
 * 校验的是「词」而不是排版：Markdown 标记、链接目标、上标脚注、图片都先剥掉，
 * 所以合法的版式整理（合并断段、表格重排、清除抽取噪声）不会被误判。
 */

import { isImage, markerOf } from '@shared/columns'

export type IssueKind = 'lost' | 'coverage' | 'numbers' | 'added' | 'duplicated' | 'table' | 'image' | 'footnote'

export interface Issue {
  kind: IssueKind
  detail: string
}

export interface Verdict {
  ok: boolean
  issues: Issue[]
  /** 原文中疑似被丢掉的段落（用于给模型的修复反馈；不写入日志） */
  lost: string[]
  /** 带图注的图片里，在输出中缺失的图片链接（用于给模型的修复反馈） */
  images?: string[]
  /** 原文脚注角标（如 5）在输出中缺少 [^5] 角标或 [^5]: 注释 */
  footnotes?: string[]
}

/** 目录类标题：Contents、List of Tables/Figures、目录、图目录、表目录……（行首可带 # 或加粗） */
const DIRECTORY_TITLE = /^(?:(#{1,6})[ \t]+)?[*_]*(?:table of contents|contents|list of (?:tables|figures|illustrations|plates)|目\s*录|(?:图|表|图表|插图)\s*目\s*录)[*_]*[ \t]*$/i

/**
 * 去掉目录、图目录、表目录整段（标题和条目）。这些是版面产物，不是论文内容：
 * 复核时删掉它们是对的，校验也不该因此报「丢了正文」。
 * 到同级或更高的标题为止；条目不会写成长段，遇到长段正文也停（防止吞掉真正的内容）。
 */
export function directoryRanges(md: string): Array<{ from: number; to: number; title: string }> {
  const lines = md.split('\n')
  const found: Array<{ from: number; to: number; title: string }> = []
  let level: number | null = null // 正在跳过：标题级别（无 # 时为 7，遇到任何标题都结束）
  let start = 0
  const close = (end: number) => { found.push({ from: start, to: end, title: lines[start].replace(/^#+\s*/, '').trim() }); level = null }
  lines.forEach((line, i) => {
    const title = DIRECTORY_TITLE.exec(line)
    if (title) {
      if (level !== null) close(i)
      start = i
      level = title[1] ? title[1].length : 7
      return
    }
    if (level === null) return
    const h = /^(#{1,6})[ \t]/.exec(line)
    if (h ? h[1].length <= level : line.length > 200) close(i)
  })
  if (level !== null) close(lines.length)
  return found
}

export function stripDirectory(md: string): string {
  const ranges = directoryRanges(md)
  if (!ranges.length) return md
  const lines = md.split('\n')
  return lines.filter((_, i) => !ranges.some((r) => i >= r.from && i < r.to)).join('\n')
}

/** 去掉不属于「正文词」的标记，保留词本身。 */
export function plainText(md: string): string {
  return md
    .replace(/-\n(?=\p{Ll})/gu, '') // 行尾连字符断词
    .replace(/<sup\b[^>]*>[\s\S]*?<\/sup\s*>/gi, ' ') // 上标脚注 / 作者单位序号
    .replace(/<a\b[^>]*>\s*<\/a\s*>/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ') // 注释（表格的版式）
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ') // 图片
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1') // 链接只留文字
    .replace(/\(\s*#block-[^)]*\)/g, ' ')
    .replace(/<\/?(?:table|thead|tbody|tr|td|th|br|b|i|em|strong|span|p|div)\b[^>]*>/gi, ' ')
    .replace(/<https?:[^>]*>/g, ' ')
    .replace(/https?:\/\/[^\s)>\]]+/g, ' ') // 网址与邮箱的写法（自动链接、纯文本、mailto）本来就会被整理，不比较
    .replace(/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g, ' ')
}

const WORD = /[\p{Script=Han}]|(?:(?![\p{Script=Han}])[\p{L}\p{N}])+/gu
const isCjk = (t: string) => /^\p{Script=Han}$/u.test(t)

/** 取词：单个汉字各算一词；拉丁词转小写；长度为 1 的拉丁字符（公式下标等）忽略。 */
export function tokens(md: string): string[] {
  return (plainText(md).toLowerCase().match(WORD) ?? []).filter((t) => isCjk(t) || t.length > 1)
}

function counts(list: string[]): Map<string, number> {
  const m = new Map<string, number>()
  for (const t of list) m.set(t, (m.get(t) ?? 0) + 1)
  return m
}

const SENTENCE_END = /[.!?。！？;；:：)"”\]]\s*$/
const IS_PIPE_SEP = /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/

function tableRows(md: string): number {
  const pipes = md.split('\n').filter((l) => l.trimStart().startsWith('|') && !IS_PIPE_SEP.test(l)).length
  const html = (md.match(/<tr\b/gi) ?? []).length
  return Math.max(pipes, html)
}

export interface VerifyOptions {
  /** 覆盖率低于该值的原文段落视为被丢（默认 0.55） */
  paragraphFloor?: number
  /** 全局缺词比例上限（默认 0.04） */
  missingRatio?: number
  /** 图表残留的行：删掉、留着都对，不算丢内容，留着也不算新增 */
  optional?: ReadonlySet<string>
  /** 原页文字层里的内容：对照原页补回来的词不算凭空新增 */
  known?: string
}

/** 从原页截回来的图：没有别的地方留着它的内容，一张都不能丢。 */
export const SHOT_IMAGE = /!\[[^\]]*\]\((assets\/chart-p\d+-\d+\.png)\)/g

export function verify(source: string, cleaned: string, opt: VerifyOptions = {}): Verdict {
  const issues: Issue[] = []
  const lost: string[] = []
  source = stripDirectory(source)
  cleaned = stripDirectory(cleaned)
  const full = source
  if (opt.optional?.size) source = source.split('\n').filter((l) => !opt.optional!.has(l.trim())).join('\n')
  const src = tokens(source)
  const out = tokens(cleaned)
  const srcCount = counts(src)
  const outCount = counts(out)
  const outSet = new Set(out)
  const allowed = new Set([...(full === source ? [] : tokens(full)), ...(opt.known ? tokens(opt.known) : [])])
  const fullLength = full === source ? src.length : tokens(full).length

  // 1) 逐段：原文里「像句子」的段落，大部分词都不在输出里 → 被丢。
  const floor = opt.paragraphFloor ?? 0.55
  for (const para of source.split(/\n[ \t]*\n/)) {
    const trimmed = para.trim()
    if (!trimmed || isImage(trimmed) || markerOf(trimmed) || trimmed.startsWith('|') || /^<table/i.test(trimmed)) continue
    // 通讯作者、邮箱这类联系方式按规则本来就要删除，不算丢内容。
    if (/corresponding author|e-?mail address|correspondence (?:to|should)|通讯作者|通讯地址/i.test(trimmed) && tokens(trimmed).length < 60) continue
    const toks = tokens(trimmed)
    if (toks.length < 12) continue
    if (!SENTENCE_END.test(trimmed) && toks.length < 25) continue // 图内 OCR 碎片之类，不算正文
    const present = toks.filter((t) => outSet.has(t)).length / toks.length
    if (present < floor) lost.push(trimmed.length > 600 ? trimmed.slice(0, 600) + '…' : trimmed)
  }
  if (lost.length) issues.push({ kind: 'lost', detail: `${lost.length} 个原文段落几乎不在输出中` })

  // 2) 全局：缺词（带重数，只统计非数字词）。
  const isNum = (t: string) => /^\d+$/.test(t)
  let missing = 0
  let total = 0
  let numMissing = 0
  let numTotal = 0
  for (const [t, n] of srcCount) {
    const gap = Math.max(0, n - (outCount.get(t) ?? 0))
    if (isNum(t)) {
      if (t.length < 2) continue
      numTotal += n
      numMissing += gap
    } else {
      total += n
      missing += gap
    }
  }
  const ratio = total ? missing / total : 0
  if (ratio > (opt.missingRatio ?? 0.04) && missing >= 8) issues.push({ kind: 'coverage', detail: `缺词 ${missing}/${total}（${(ratio * 100).toFixed(1)}%）` })
  if (numMissing >= 3 && numMissing / Math.max(1, numTotal) > 0.06) issues.push({ kind: 'numbers', detail: `缺数字 ${numMissing}/${numTotal}` })

  // 3) 输出里出现原文没有的词（补写、解释、幻觉）；汉字标签（单位、邮箱…）不计。
  const latinOut = out.filter((t) => !isCjk(t))
  const added = latinOut.filter((t) => !srcCount.has(t) && !allowed.has(t)).length
  if (added >= 10 && added / Math.max(1, latinOut.length) > 0.06) issues.push({ kind: 'added', detail: `新增 ${added} 个原文没有的词` })

  // 4) 输出明显比原文长：多半把上文又输出了一遍。
  if (src.length >= 30 && out.length > fullLength * 1.35 + 20) issues.push({ kind: 'duplicated', detail: `输出词数 ${out.length} 远多于原文 ${src.length}` })

  // 5) 表格行数。
  const sr = tableRows(source)
  const orows = tableRows(cleaned)
  if (sr >= 3 && orows < sr * 0.75) issues.push({ kind: 'table', detail: `表格行数 ${sr} → ${orows}` })

  // 6) 带图注的图片不能丢：图注（Figure N / 图 N）前后 4 个段落内的图片，必须还在输出里。
  const blocks = source.split(/\n[ \t]*\n/).map((b) => b.trim())
  const imgOf = (b: string) => [...b.matchAll(/!\[[^\]]*\]\(([^)\s]+)\)/g)].map((m) => m[1])
  const isCaption = (b: string) => /^(?:>\s*)?(?:\*\*|#{1,6}\s*)?\s*(?:Figure|Fig\.?|图)\s*\d/i.test(b)
  const wanted = new Set<string>([...source.matchAll(SHOT_IMAGE)].map((m) => m[1]))
  blocks.forEach((b, i) => {
    if (!isCaption(b)) return
    for (let j = Math.max(0, i - 4); j <= Math.min(blocks.length - 1, i + 4); j++) imgOf(blocks[j]).forEach((u) => wanted.add(u))
  })
  // 正文里紧挨着一行短说明文字（无句末标点、12 词以内）的图片，也是带说明的插图；文首前 6 段的 logo、图标不算。
  const shortCaption = (b: string) => !!b && !b.startsWith('!') && !/[.!?。]$/.test(b) && b.split(/\s+/).length <= 12
  blocks.forEach((b, i) => {
    if (i < 6 || !isImage(b)) return
    if (shortCaption(blocks[i + 1] ?? '') || shortCaption(blocks[i - 1] ?? '')) imgOf(b).forEach((u) => wanted.add(u))
  })
  const images = [...wanted].filter((u) => !cleaned.includes(u))
  if (images.length) issues.push({ kind: 'image', detail: `${images.length} 张带图注的图片在输出中缺失` })

  // 7) 脚注：原文里「角标 + 页底注释」成对出现的编号，输出必须写成 [^N] 与 [^N]:，一个都不能少。
  const bodies = new Set([...source.matchAll(/^<sup>(\d{1,2})<\/sup>[ \t]+\S/gm)].map((m) => m[1]))
  const footnotes = [...bodies].filter((n) => new RegExp('[^\\n]\\S<sup>' + n + '</sup>').test(source) && !(cleaned.includes('[^' + n + ']') && cleaned.includes('[^' + n + ']:')))
  if (footnotes.length) issues.push({ kind: 'footnote', detail: `脚注 ${footnotes.join('、')} 缺少 [^N] 角标或 [^N]: 注释` })

  return { ok: issues.length === 0, issues, lost, images, footnotes }
}

/** 给模型看的修复反馈（含原文片段，只发给模型，不进日志）。 */
export function feedbackFor(verdict: Verdict): string {
  const lines = ['你上一次的输出没有通过完整性校验：']
  for (const i of verdict.issues) lines.push(`- ${i.detail}`)
  if (verdict.lost.length) {
    lines.push('下列原文段落在你的输出里缺失或严重残缺，请完整保留（可以调整位置和格式，但不能省略任何文字）：')
    verdict.lost.slice(0, 6).forEach((p, i) => lines.push(`[${i + 1}] ${p}`))
  }
  if (verdict.images?.length) {
    lines.push('下列图片在你的输出里缺失，它们是带图注的正文插图，必须原样保留（紧邻对应的图注）：')
    verdict.images.slice(0, 6).forEach((u) => lines.push(`![](${u})`))
  }
  if (verdict.footnotes?.length)
    lines.push(`脚注 ${verdict.footnotes.join('、')}：正文角标写成 [^N]，页底注释写成单独一段 [^N]: 注释内容，编号不变、文字完整。`)
  lines.push('请重新输出 CURRENT CHUNK 的完整清洗结果，不要省略、不要概括、不要重复 CONTEXT。')
  return lines.join('\n')
}
