/**
 * 复核 Agent 的裁判：纯函数，不调用模型。
 *  - gate：改动能不能收。Agent 可以挪位置、删重复、从原始提取稿补回内容，但不能丢正文、不能编内容；
 *  - formatProblems：离用户要的样子还差什么（单个引用块、脚注成对、没有联系方式……）。
 * 两者的结果既给 Agent 的 check 工具看，也决定最后是否退回改前版本。
 */
import { splitParagraphs } from '@shared/paragraphs'
import { layoutBody, layoutProblems } from '@shared/table-layout'
import { groupsOf, markerOf } from '@shared/columns'
import { directoryRanges, stripDirectory, tokens, verify } from '../verify'

const imagesOf = (md: string) => [...md.matchAll(/!\[[^\]]*\]\(([^)\s]+)\)/g)].map((m) => m[1])
const isContact = (p: string) => /corresponding author|e-?mail address|correspondence (?:to|should)|通讯作者|通讯地址/i.test(p) && tokens(p).length < 60
const excerpt = (p: string) => (p.length > 160 ? p.slice(0, 160) + '…' : p).replace(/\n/g, ' ')

/**
 * before：改之前；after：改之后；raw：原始提取稿（允许从中找回内容）；
 * witness：PDF 文字层和表格抄录。照原页改对的字词、数字要在这里查得到，不能当成编出来的。
 * 返回空数组表示可以接受。
 */
export function gate(before: string, after: string, raw: string, witness = ''): string[] {
  // 目录、图目录、表目录是版面产物，删不删都不算丢内容
  before = stripDirectory(before)
  after = stripDirectory(after)
  raw = stripDirectory(raw)
  const problems: string[] = []
  const paras = splitParagraphs(after).map((p) => new Set(tokens(p)))
  // 相邻三段一组：段落被拆开或合并都能对上。
  const windows = paras.map((_, i) => new Set([...paras[i], ...(paras[i + 1] ?? []), ...(paras[i + 2] ?? [])]))
  const lost = splitParagraphs(before).filter((p) => {
    if (isContact(p) || p.startsWith('!')) return false
    const t = tokens(p)
    if (t.length < 12) return false
    return !windows.some((w) => t.filter((x) => w.has(x)).length / t.length >= 0.7)
  })
  if (lost.length) problems.push(`丢了 ${lost.length} 段正文：${lost.slice(0, 3).map(excerpt).join(' ｜ ')}`)

  const known = new Set([...tokens(before), ...tokens(raw), ...tokens(witness)])
  const beforeSet = new Set(tokens(before))
  const afterTokens = tokens(after)
  const afterSet = new Set(afterTokens)
  const gone = [...beforeSet].filter((t) => !afterSet.has(t)).length
  if (gone > Math.max(12, beforeSet.size * 0.03)) problems.push(`有 ${gone} 个词从文中消失`)

  // 中文是元信息标签（作者、单位……），不算编造。
  const invented = [...afterSet].filter((t) => !known.has(t) && !/\p{Script=Han}/u.test(t))
  const numbers = invented.filter((t) => /^\d+$/.test(t) && t.length > 1)
  if (numbers.length) problems.push(`出现原文没有的数字：${numbers.slice(0, 5).join('、')}`)
  if (invented.length > Math.max(8, afterSet.size * 0.02)) problems.push(`出现 ${invented.length} 个原文没有的词：${invented.slice(0, 8).join(' ')}`)
  if (afterTokens.length > tokens(before).length * 1.25 + 30) problems.push('篇幅明显变长，可能有重复内容')

  const kept = new Set(imagesOf(after))
  const dropped = imagesOf(before).filter((u) => !kept.has(u))
  if (dropped.length) problems.push(`图片被删掉：${dropped.slice(0, 5).join(' ')}`)
  const table = verify(before, after).issues.find((i) => i.kind === 'table')
  if (table) problems.push(table.detail)
  return problems
}

/**
 * 只改一小块时的护栏，比整篇的严：这一块里原有的词，除非别处还有、或原页上本来就没有，一个都不该没了。
 * elsewhere 是稿子其余部分。
 */
export function localGate(before: string, after: string, { raw = '', witness = '', elsewhere = '' }: { raw?: string; witness?: string; elsewhere?: string } = {}): string[] {
  const [a, b, page] = [new Set(tokens(before)), new Set(tokens(after)), new Set(tokens(witness))]
  const others = new Set(tokens(elsewhere))
  const solid = [...b].join(' ')
  const lost = [...a].filter((t) => !b.has(t) && !others.has(t) && (!page.size || page.has(t)) && !solid.includes(t))
  const known = new Set([...a, ...page, ...others, ...tokens(raw)])
  const parts = [...known].join(' ')
  const added = [...b].filter((t) => !known.has(t) && !parts.includes(t) && !/\p{Script=Han}/u.test(t))
  const numbers = added.filter((t) => /\d/.test(t))
  const out: string[] = []
  if (lost.length > Math.max(2, a.size * 0.02)) out.push(`少了原页上有的内容：${lost.slice(0, 10).join(' ')}`)
  if (numbers.length) out.push(`出现原页和原稿都没有的数字：${numbers.slice(0, 8).join('、')}`)
  if (added.length - numbers.length > Math.max(3, b.size * 0.02)) out.push(`出现原页和原稿都没有的词：${added.slice(0, 8).join(' ')}`)
  return out
}

/** 文首：第一个正文标题之前。 */
export function frontOf(md: string): string {
  const m = /^#{1,3}[ \t]+(?:\d+(?:\.\d+)*[.)]?[ \t]*|[IVX]+[.)][ \t]*)?(?:Introduction|引言|Background|Literature Review|Theory|Overview)\b/im.exec(md)
  return m ? md.slice(0, m.index) : md.slice(0, 4000)
}

export function quoteRuns(md: string): number {
  let runs = 0
  let inside = false
  for (const l of md.split('\n')) {
    if (/^\s*>/.test(l)) {
      if (!inside) runs++
      inside = true
    } else if (l.trim()) inside = false
  }
  return runs
}

/** 全篇的格式要求与缺失内容（对照原始提取稿）。 */
/** 题注开头：编号后紧跟标点、加粗收尾或换行，以此和正文里的「Table 1 shows …」区分开。 */
const CAPTION = /^(?:\*\*|__)?\s*(?:Supplementary\s+|Appendix\s+)?(?:Figure|Fig\.|Table|Box|Algorithm|Scheme|Exhibit|图|表)\s*(?:[A-Z]\.?)?(?:\d+[a-z]?|[IVX]+\b)\s*(?:[.:：．]|\*\*|__|\n|$)/i
const NOTE = /^[*_]*(?:Notes?|Source|注)[*_]*\s*[.:：]/i
const unquote = (block: string) => block.replace(/^>[ \t]?/gm, '')
const isFloatQuote = (block: string) => block.startsWith('>') && (CAPTION.test(unquote(block)) || NOTE.test(unquote(block)))

/** 公式里有一个 \text{…} 超过这个长度（一整句话，不是 underbrace 下的短标签），就当成「把说明文字也塞进了公式」 */
const PROSE_IN_MATH = 40

/** 公式里最长的一个 \text{…} 的内容长度（花括号配对）。 */
function textLength(math: string): number {
  let longest = 0
  for (let i = math.indexOf('\\text{'); i >= 0; i = math.indexOf('\\text{', i + 6)) {
    let depth = 1
    let j = i + 6
    while (depth && j < math.length) depth += (math[j] === '{' ? 1 : 0) - (math[j] === '}' ? 1 : 0), j++
    longest = Math.max(longest, j - i - 7)
  }
  return longest
}

/**
 * 提取时常把「公式 + 后面的说明文字」整个包进一个 $…$（说明文字放在 \text{…} 里）。
 * 行内公式不能换行，一条就能把页面撑得能横向滚动。返回有问题的公式所在行号与开头。
 */
export function proseInMath(md: string): Array<{ line: number; head: string }> {
  const found: Array<{ line: number; head: string }> = []
  for (const m of md.matchAll(/\$\$([\s\S]*?)\$\$|(?<![\\$])\$(?!\$)([^\n$]+?)(?<!\\)\$/g)) {
    const body = m[1] ?? m[2]
    if (textLength(body) < PROSE_IN_MATH) continue
    found.push({ line: md.slice(0, m.index).split('\n').length, head: excerpt(body.replace(/\s+/g, ' ')).slice(0, 50) })
  }
  return found
}

export function formatProblems(md: string, raw: string): string[] {
  const problems: string[] = []
  // 题注的引用块不算文首引用块
  const front = splitParagraphs(frontOf(md)).filter((b) => !isFloatQuote(b)).join('\n\n')
  if (!/^#[ \t]+\S/.test(md.trimStart())) problems.push('文档没有以一级标题（论文标题）开头')
  if (quoteRuns(front) > 1) problems.push(`文首有 ${quoteRuns(front)} 个引用块，只能有 1 个`)
  const headings = (rx: RegExp) => md.split('\n').filter((l) => rx.test(l)).length
  if (headings(/^#{1,6}[ \t]+(?:Abstract|摘要)\s*$/i) > 1) problems.push('摘要出现多次，只保留一份')
  if (headings(/^#{1,6}[ \t]+(?:Keywords?|关键词)\s*$/i) > 1) problems.push('关键词出现多次，只保留一份')
  const directories = directoryRanges(md)
  if (directories.length) problems.push(`还有目录类内容，连标题和条目整段删除：${directories.map((d) => `第 ${d.from + 1}–${d.to} 行「${d.title}」`).join('、')}`)
  const blocks = splitParagraphs(md)
  const paired = new Set(groupsOf(blocks).flatMap((g) => Array.from({ length: g.close - g.open + 1 }, (_, k) => g.open + k)))
  const stray = blocks.filter((b, i) => markerOf(b) && !paired.has(i)).length
  if (stray) problems.push(`有 ${stray} 个并排标记没有配成套（columns 开头、column 分栏、/columns 结尾）：补齐，或把多余的删掉`)
  const prose = proseInMath(md)
  if (prose.length) problems.push(`有 ${prose.length} 处公式里夹着说明文字（\\text{…} 过长，行内公式不能换行，会撑宽页面）：把说明文字拆到公式外，写成「$公式$: 说明文字」，说明文字里的符号单独用 $…$。位置：${prose.slice(0, 5).map((x) => `第 ${x.line} 行「${x.head}…」`).join('、')}`)
  const contacts = splitParagraphs(md).filter(isContact).length + front.split('\n').filter((l) => /[\w.+-]+@[\w-]+\.\w+/.test(l)).length
  if (contacts) problems.push(`还有 ${contacts} 处通讯作者/邮箱信息，应删除`)

  const defs = new Set([...md.matchAll(/^\[\^([^\]\s]+)\]:/gm)].map((m) => m[1]))
  const refs = new Set([...md.matchAll(/\[\^([^\]\s]+)\](?!:)/g)].map((m) => m[1]))
  const unmatched = [...[...refs].filter((n) => !defs.has(n)), ...[...defs].filter((n) => !refs.has(n))]
  if (unmatched.length) problems.push(`脚注 ${unmatched.join('、')} 的角标和注释没有配对`)
  const loose = md.split('\n').filter((l) => /^<sup>\d{1,3}<\/sup>[ \t]+\S/.test(l)).length
  if (loose) problems.push(`还有 ${loose} 段页底注释没写成 [^n] 脚注`)

  const bare = splitParagraphs(md).filter((b) => CAPTION.test(b))
  if (bare.length) problems.push(`有 ${bare.length} 处图表题注没用 > 引用格式：${bare.slice(0, 3).map(excerpt).join(' ｜ ')}`)

  const source = verify(raw, md)
  if (source.images?.length) problems.push(`原稿里这些插图缺失：${source.images.map((u) => `![](${u})`).join(' ')}`)
  if (source.lost.length) problems.push(`原稿里这些段落在文中找不到：${source.lost.slice(0, 3).map(excerpt).join(' ｜ ')}`)
  return problems
}

/**
 * 表格版式写错的地方。只用来提醒，不算进 formatProblems：那里的问题会让整份复核作废，
 * 而版式写错最多是那一处合并不显示。
 */
export function tableProblems(md: string): string[] {
  const blocks = splitParagraphs(md)
  return blocks.flatMap((block, i) => {
    if (layoutBody(block) !== null) return [`有一条表格版式注释没有紧跟在表格后面：${excerpt(block)}（中间不能空行）`]
    const list = layoutProblems(block)
    if (!list.length) return []
    const caption = [blocks[i - 1], blocks[i + 1]].find((b) => b && CAPTION.test(unquote(b)))
    return [`表格「${excerpt(caption ? unquote(caption) : block.split('\n')[0]).slice(0, 60)}」：${list.join('；')}`]
  })
}
/** check 工具的回话：先说能不能过，再提醒表格版式和程序比对出的疑点。后两样不影响通过。 */
export function checkReply(problems: string[], md: string, reminders: string[] = []): string {
  const tables = tableProblems(md)
  const head = problems.length ? `未通过：\n- ${problems.join('\n- ')}` : '通过'
  return [
    head,
    ...(tables.length ? [`另外，这些表格的版式写错了，显示时会被忽略，请对照原页改好再 check 一次：\n- ${tables.join('\n- ')}`] : []),
    ...(reminders.length ? [`程序比对后还有这些疑点，不一定都是错的。逐条看原页定：是错就改，不是就不动：\n- ${reminders.join('\n- ')}`] : [])
  ].join('\n\n')
}

/** 过不过由 Agent 自己定时，check 只把程序看到的疑点列给它。 */
export function adviceReply(problems: string[], md: string): string {
  const list = [...problems, ...tableProblems(md)]
  return list.length ? `程序看到这些疑点，仅供参考，可能是误报。逐条看原页定：是错就改，不是就不管。过不过由你自己判断：\n- ${list.join('\n- ')}` : '程序没看到疑点。过不过由你自己判断。'
}

/** 按标题把全文切成几份交给并行的 Agent；各份拼起来与原文逐字相同。 */
export function splitParts(md: string, target = 14000): string[] {
  const units = md.split(/(?<=\n\n)(?=#{1,3}[ \t])/)
  const parts: string[] = []
  let current = ''
  const push = (unit: string) => {
    if (current && current.length + unit.length > target) {
      parts.push(current)
      current = ''
    }
    current += unit
  }
  for (const u of units) {
    // 单个章节过长时按段落继续切。
    if (u.length > target * 1.5) u.split(/(?<=\n\n)/).forEach(push)
    else push(u)
  }
  if (current) parts.push(current)
  return parts
}
