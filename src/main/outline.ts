/**
 * 标题层级复核：把全文标题大纲（只有标题，不含正文）交给模型，让它判断层级是否一致并给出修正。
 * 代码只做护栏：只能改层级，文字只允许去掉强调符号，不能增删改字。
 */
import { Llm, parseJson } from './llm'

const SYSTEM = `你是学术文档排版审校。下面是一篇论文 Markdown 的标题大纲，每行格式：序号<TAB>当前级别(1-6)<TAB>标题下正文字数<TAB>标题文字。
检查层级是否合理一致：文章标题通常为 1 级；正文章节（如 1. Introduction）同为一级；带编号的子节（如 2.1）应比其父节深一级，同类标题级别必须一致；标题文字里不该有斜体或粗体符号。
论文开头常有封面页和扉页，导致 Abstract、Keywords 等标题重复出现。凡正文字数为 0、且文中别处有同名标题的重复空标题，必须逐个删除（不要漏掉）：{"i":序号,"delete":true}。
只输出需要修改的项，JSON：{"fixes":[{"i":序号,"level":新级别,"text":"去掉强调符号后的标题文字"}]}。不需要修改就输出 {"fixes":[]}。不得改动标题的文字内容。`

interface Heading {
  line: number
  /** 到下一个标题之前的正文字符数 */
  body: number
  /** 下一个标题的级别（没有则为 0） */
  nextLevel: number
  level: number
  text: string
}

const strip = (s: string) => s.replace(/[*_\s]+/g, '').toLowerCase()

function headingsOf(lines: string[]): Heading[] {
  const out: Heading[] = []
  let fence = false
  lines.forEach((l, line) => {
    if (/^\s*(?:```|~~~)/.test(l)) fence = !fence
    const m = !fence && /^(#{1,6})[ \t]+(.+?)\s*$/.exec(l)
    if (m) out.push({ line, level: m[1].length, text: m[2], body: 0, nextLevel: 0 })
  })
  out.forEach((h, i) => {
    const end = out[i + 1]?.line ?? lines.length
    h.body = lines.slice(h.line + 1, end).join('').trim().length
    h.nextLevel = out[i + 1]?.level ?? 0
  })
  return out
}

export async function reviewOutline(llm: Llm, markdown: string): Promise<{ markdown: string; fixed: number }> {
  const lines = markdown.split('\n')
  const heads = headingsOf(lines)
  if (heads.length < 3) return { markdown, fixed: 0 }
  const user = heads.map((h, i) => `${i}\t${h.level}\t${h.body}\t${h.text}`).join('\n')
  let fixes: { i?: unknown; level?: unknown; text?: unknown; delete?: unknown }[]
  try {
    fixes = parseJson<{ fixes?: typeof fixes }>(await llm.chat({ system: SYSTEM, user, maxTokens: 4000, tag: 'outline' })).fixes ?? []
  } catch {
    return { markdown, fixed: 0 }
  }
  let fixed = 0
  const removed = new Set<number>()
  for (const f of Array.isArray(fixes) ? fixes : []) {
    const h = typeof f.i === 'number' ? heads[f.i] : undefined
    if (h && f.delete === true) {
      // 护栏：只删正文为空、文中别处有同名标题、且不是上级标题（后面紧跟的不是更深层级）的重复标题。
      const twin = heads.some((o) => o !== h && strip(o.text) === strip(h.text))
      if (h.body === 0 && twin && h.nextLevel <= h.level) {
        removed.add(h.line)
        fixed++
      }
      continue
    }
    if (!h || typeof f.level !== 'number' || !Number.isInteger(f.level) || f.level < 1 || f.level > 6) continue
    const text = typeof f.text === 'string' && f.text.trim() && strip(f.text) === strip(h.text) ? f.text.trim() : h.text
    if (f.level === h.level && text === h.text) continue
    lines[h.line] = '#'.repeat(f.level) + ' ' + text
    fixed++
  }
  return { markdown: lines.filter((_, i) => !removed.has(i)).join('\n').replace(/\n{3,}/g, '\n\n'), fixed }
}
