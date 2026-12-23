/**
 * Markdown 抽取后处理：从原 Python extraction.py 逐函数移植，行为保持一致。
 * Python 的 (?m:...) 作用域标志在此统一改为整条正则的 m 标志（对应片段内不含受影响的锚点）。
 */
import { Parser } from 'htmlparser2'
import { basename } from 'node:path'
import { annotateTable, layoutComment, rowCells, type Merge } from '@shared/table-layout'

const NUL = '\x00'

/** Python str.splitlines(keepends=True) 的等价实现（内容已规范化为 \n）。 */
function linesKeep(text: string): string[] {
  return text.match(/[^\n]*\n|[^\n]+/g) ?? []
}
/** Python str.splitlines()。 */
function lines(text: string): string[] {
  const parts = text.split('\n')
  if (parts.length && parts[parts.length - 1] === '') parts.pop()
  return parts
}
const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
const IMAGE = /^!\[[^\]]*\]\(([^\n]+)\)$/
const CAPTION = /^(?:>\s*)?(?:\*\*)?(Figure|Fig\.|Table|图|表)\s*(\d+)[.．:：](?:\*\*)?\s*(?:\.\s*)?/i

function formatFloats(markdown: string): string {
  const blocks = markdown.split(/\n[ \t]*\n/)
  let index = 0
  while (index < blocks.length) {
    if (IMAGE.test(blocks[index].trim())) {
      let end: number | null = null
      for (let cursor = index + 1; cursor < Math.min(index + 40, blocks.length); cursor++) {
        if (/^#/.test(blocks[cursor])) break
        if (/^(?:>\s*)?(?:\*\*)?(?:Figure|Fig\.|图)\s*\d+[.．:：]/i.test(blocks[cursor])) {
          end = cursor
          break
        }
      }
      if (end !== null) {
        const kept = [blocks[index]]
        const seen = new Set([IMAGE.exec(blocks[index].trim())![1]])
        const earlier = new Set(
          [...blocks.slice(0, index).join('\n').matchAll(/!\[[^\]]*\]\(([^\n]+)\)/g)].map((m) => m[1])
        )
        for (const block of blocks.slice(index + 1, end)) {
          const match = IMAGE.exec(block.trim())
          if (match) {
            const target = match[1]
            if (!seen.has(target) && !earlier.has(target)) kept.push(block)
            seen.add(target)
          } else if (block.trimStart().startsWith('|') && /\|\s*~[-\d.]/.test(block)) {
            continue
          } else if (/^(?:Multi-panel chart:|Three density histograms|[xy]:|\([a-z]\))/i.test(block)) {
            continue
          } else if (block.length < 100 && !/[.!?。！？]$/.test(block)) {
            continue
          } else {
            kept.push(block)
          }
        }
        blocks.splice(index, end - index, ...kept)
      }
    }
    index++
  }
  index = 0
  while (index < blocks.length) {
    const start = index
    let end: number
    if (IMAGE.test(blocks[index].trim())) {
      end = index + 1
      while (end < blocks.length && !CAPTION.test(blocks[end])) {
        if (blocks[end].startsWith('#')) break
        end++
      }
      if (end >= blocks.length || !CAPTION.test(blocks[end])) {
        index++
        continue
      }
      end++
    } else if (/^(?:>\s*)?(?:\*\*)?(?:Table|表)\s*\d+[.．:：]/i.test(blocks[index])) {
      end = index + 1
      while (
        end < blocks.length &&
        /^(?:\||<table|(?:>\s*)?(?:(?:\*\*)?(?:Table|表)\s*\d+[.．:：]|\(Continued\)|Note[:.]|Source[:.]))/i.test(blocks[end])
      )
        end++
    } else {
      index++
      continue
    }
    while (end < blocks.length && /^(?:>\s*)?(?:Note|Source)[:.]/i.test(blocks[end])) end++
    const previous = start ? blocks[start - 1] : ''
    if (
      start &&
      end < blocks.length &&
      previous &&
      !/^(?:#|\||!\[|>|\x00)/.test(previous) &&
      !/[.!?:。！？：][*_]*$/.test(previous) &&
      /^[a-z]/.test(blocks[end])
    ) {
      const [moved] = blocks.splice(end, 1)
      blocks[start - 1] = previous.trimEnd() + ' ' + moved.trimStart()
    }
    index = end
  }
  return blocks
    .join('\n\n')
    .replace(
      /^(?:\*\*)?(Figure|Fig\.|Table|图|表)\s*(\d+)[.．:：](?:\*\*)?\s*(?:\.\s*)?/gm,
      (_m, kind: string, num: string) => '**' + kind + ' ' + num + '.** '
    )
}

/** 提取出来的两层表头：两行都留着，补上版式注释，显示时还原成原样。 */
const annotateTables = (markdown: string): string =>
  markdown.replace(/^\|[^\n]*\n\|[ :|\-]+\|[^\n]*\n(?:[ \t]*\|[^\n]*(?:\n|$))+/gm, (whole: string, at: number) => {
    if (/^[ \t]*<!--[ \t]*table:/.test(markdown.slice(at + whole.length, at + whole.length + 40))) return whole // 已经有了
    const tail = whole.endsWith('\n') ? '\n' : ''
    return annotateTable(whole.trimEnd()) + tail
  })

/**
 * 表格里窄列换行留下的两种痕迹：
 * 「Oper- ators」——合起来的词（或带连字符的词）在全文别处出现过才合，「High- minus」「pre- and」不动；
 * 一格的后半句单独成了一行——上一行同一列停在 and / of 这类词上才接回去。有版式注释的表不动行，免得坐标错位。
 */
function mendCells(markdown: string): string {
  if (!/^[ \t]*\|/m.test(markdown)) return markdown
  const broken = /(\p{L}*\p{Ll})- (\p{Ll}+)/gu
  let words: Set<string> | null = null
  const known = (w: string) => (words ??= new Set(markdown.toLowerCase().match(/\p{L}+(?:-\p{L}+)*/gu) ?? [])).has(w.toLowerCase())
  const out: string[] = []
  let row = 0 // 在表里的第几行；0 为不在表里
  const lines = markdown.split('\n')
  let noted = false
  lines.forEach((line, i) => {
    if (!line.trimStart().startsWith('|')) { row = 0; out.push(line); return }
    if (!row) { let e = i; while (lines[e]?.trimStart().startsWith('|')) e++; noted = /^[ \t]*<!--[ \t]*table:/.test(lines[e] ?? '') }
    row++
    line = line.replace(broken, (whole, a: string, b: string) => (known(a + b) ? a + b : known(a + '-' + b) ? a + '-' + b : whole))
    if (row > 3 && !noted) {
      const cells = rowCells(line)
      const at = cells.findIndex(Boolean)
      const before = rowCells(out[out.length - 1])
      if (at > 0 && cells.filter(Boolean).length === 1 && /^\p{L}/u.test(cells[at]) && /\s(?:and|or|of|the|for|to|in|with)$/.test(before[at] ?? '')) {
        before[at] += ' ' + cells[at]
        out[out.length - 1] = '| ' + before.join(' | ') + ' |'
        return
      }
    }
    out.push(line)
  })
  return out.join('\n')
}

type Cell = { value: string; rowspan: number; colspan: number; header: boolean }

/** HTML 表格 → Markdown 管道表格；合并单元格和多层表头写进表格后面的版式注释（shared/table-layout.ts）。 */
function renderTable(html: string): string {
  const rows: Cell[][] = []
  let row: Cell[] = []
  let parts: string[] | null = null
  let cell = { rowspan: 1, colspan: 1, header: false }
  const caption: string[] = []
  let inCaption = false
  const links: string[] = []

  const parser = new Parser(
    {
      onopentag(tag, attr) {
        if (tag === 'caption') inCaption = true
        else if (tag === 'tr') row = []
        else if (tag === 'td' || tag === 'th') {
          parts = []
          const span = (name: string) => {
            const n = parseInt(attr[name] || '1', 10)
            return Number.isNaN(n) ? 1 : Math.max(1, Math.min(1000, n))
          }
          cell = { rowspan: span('rowspan'), colspan: span('colspan'), header: tag === 'th' }
        } else if (parts !== null) {
          if (['br', 'p', 'div', 'li'].includes(tag)) parts.push(parts.length ? '; ' : '')
          else if (tag === 'b' || tag === 'strong') parts.push('**')
          else if (tag === 'i' || tag === 'em') parts.push('*')
          else if (tag === 'a') {
            parts.push('[')
            links.push(attr.href || '')
          } else if (tag === 'img') parts.push('![' + (attr.alt || '') + '](' + (attr.src || '') + ')')
          else if (tag === 'sup') parts.push('^{')
          else if (tag === 'sub') parts.push('_{')
        }
      },
      onclosetag(tag) {
        if (tag === 'caption') inCaption = false
        else if ((tag === 'td' || tag === 'th') && parts !== null) {
          const value = parts.join('').replace(/\s+/g, ' ').replace(/^[ ;]+|[ ;]+$/g, '')
          row.push({ value, ...cell })
          parts = null
        } else if (tag === 'tr' && row.length) {
          rows.push(row)
          row = []
        } else if (parts !== null) {
          if (tag === 'b' || tag === 'strong') parts.push('**')
          else if (tag === 'i' || tag === 'em') parts.push('*')
          else if (tag === 'a' && links.length) parts.push('](' + links.pop() + ')')
          else if (tag === 'sup' || tag === 'sub') parts.push('}')
        }
      },
      ontext(data) {
        if (inCaption) caption.push(data)
        else if (parts !== null) parts.push(data)
      }
    },
    { decodeEntities: true }
  )
  parser.write(html)
  parser.end()

  if (!rows.length) return caption.join('').trim()
  const grid = new Map<string, string>()
  const merges: Merge[] = []
  const key = (r: number, c: number) => r + ',' + c
  let headerCount = 0
  rows.forEach((cells, r) => {
    if (r === headerCount && cells.every((c) => c.header)) headerCount++
    let col = 0
    for (const { value, rowspan: tall, colspan, header } of cells) {
      const rowspan = Math.min(tall, rows.length - r) // 写得比表还高的，到最后一行为止
      while (Array.from({ length: colspan }, (_, o) => grid.has(key(r, col + o))).some(Boolean)) col++
      for (let dr = 0; dr < rowspan; dr++)
        for (let dc = 0; dc < colspan; dc++) grid.set(key(r + dr, col + dc), dr || dc ? '' : value)
      if (rowspan > 1 || colspan > 1) merges.push({ r, c: col, rows: rowspan, cols: colspan })
      col += colspan
    }
  })
  let width = 0
  let height = 0
  for (const k of grid.keys()) {
    const [r, c] = k.split(',').map(Number)
    width = Math.max(width, c + 1)
    height = Math.max(height, r + 1)
  }
  headerCount = headerCount || 1
  const fmt = (values: string[]) => '| ' + values.map((v) => v.replace(/(?<!\\)\|/g, '\\|')).join(' | ') + ' |'
  const line = (r: number) => fmt(Array.from({ length: width }, (_, c) => grid.get(key(r, c)) ?? ''))
  const out = [line(0), fmt(Array(width).fill('---'))]
  for (let r = 1; r < height; r++) out.push(line(r))
  const layout = layoutComment({ header: headerCount, merges })
  if (layout) out.push(layout)
  const cap = caption.join('').trim()
  return (cap ? cap + '\n\n' : '') + out.join('\n')
}

// 围栏代码块 | 行内代码（反向引用 \1 对应行内代码的反引号组）
const FENCE = '^[ \\t]*```[^\\n]*\\n[\\s\\S]*?^[ \\t]*```[^\\n]*$|^[ \\t]*~~~[^\\n]*\\n[\\s\\S]*?^[ \\t]*~~~[^\\n]*$'
const codePattern = () => new RegExp(FENCE + '|(`+)[^\\n]*?\\1', 'gm')

/** 清除抽取噪声并渲染 HTML 表格；保护代码与公式。 */
export function cleanExtractionMarkup(input: string): string {
  const protectedParts: string[] = []
  const stash = (m: string) => {
    protectedParts.push(m)
    return `${NUL}PROTECTED${protectedParts.length - 1}${NUL}`
  }
  let md = input.replace(codePattern(), stash)
  md = md.replace(
    /(?<![A-Za-z])([A-Za-z])<sup\b[^>]*>\s*([2-9])\s*<\/sup\s*>/gi,
    (_m, a: string, b: string) => '$' + a + '^{' + b + '}$'
  )
  md = md.replace(/<table\b[^>]*>.*?<\/table\s*>/gis, (whole) => {
    let value = whole.replace(/<a\b[^>]*\b(?:id|name)\s*=\s*[^>]+>\s*<\/a\s*>/gi, '')
    value = value.replace(/<sup\b[^>]*>\s*\d+(?:\s*[,–-]\s*\d+)*\s*<\/sup\s*>/gi, '')
    return '\n\n' + renderTable(value) + '\n\n'
  })
  md = md.replace(
    /\$\$[\s\S]*?\$\$|(?<!\\)\$(?!\$)[^\n]*?(?<!\\)\$|^[ \t]*\\\[[\s\S]*?\\\]|\\\([^\n]*?\\\)/gm,
    stash
  )
  md = md.replace(/<a\b[^>]*\b(?:id|name)\s*=\s*['"][^'"]*['"][^>]*>\s*<\/a\s*>/gi, '')
  md = md.replace(/<sup\b[^>]*>\s*\d+(?:\s*[,–-]\s*\d+)*\s*<\/sup\s*>/gi, '')
  md = md.replace(/\[((?:[^\n[\]]|\[[^\n[\]]*\])*?)\]\(\s*#(?:block-[^)]*)?\s*\)/g, (_m, g: string) =>
    /^\d+(?:\s*[,–-]\s*\d+)*$/.test(g) ? '[' + g + ']' : g
  )
  md = md.replace(/\(\s*#block-[^)]*\)/g, '')
  md = md.replace(/\[\\\[([^\n]*?)\\\]\]/g, '[$1]')
  md = md.replace(/(?<!\\)\\([[\]])/g, '$1')
  md = md.replace(/\[\[([\d, –-]+)\]\]/g, '[$1]')
  for (const [tag, mark] of [['b', '**'], ['strong', '**'], ['i', '*'], ['em', '*']] as const)
    md = md.replace(new RegExp('</?' + tag + '\\b[^>]*>', 'gi'), () => mark)
  md = md.replace(/<br\s*\/?>/gi, '; ')
  md = annotateTables(mendCells(formatFloats(md)))
  while (/\x00PROTECTED(\d+)\x00/.test(md)) {
    md = linesKeep(md)
      .map((line) => {
        const inTable = line.trimStart().startsWith('|')
        return line.replace(/\x00PROTECTED(\d+)\x00/g, (_m, i: string) => {
          const value = protectedParts[Number(i)]
          return inTable ? value.replace(/(?<!\\)\|/g, '\\|') : value
        })
      })
      .join('')
  }
  return md
}

/** 仅规范传输空白，不改动正文。 */
export function organizeMarkdown(source: string): string {
  const normalized = source.replace(/\r\n?/g, '\n')
  return (
    normalized
      .split('\n')
      .map((l) => l.trimEnd())
      .join('\n')
      .replace(/\n+$/, '') + '\n'
  )
}

/** 仅重写已知抽取图片目标到本地 assets 目录。 */
export function localizeImageLinks(markdown: string, names: string[]): string {
  for (const name of [...names].sort((a, b) => b.length - a.length)) {
    const target = 'assets/' + basename(name)
    const pattern = new RegExp('(!\\[[^\\]\\n]*\\]\\()' + escapeRe(name) + '(?=[\\s)])', 'g')
    markdown = markdown.replace(pattern, (_m, head: string) => head + target)
  }
  return markdown
}

export function normalizeFrontmatterHeadings(markdown: string): string {
  return markdown.replace(/^#{1,6}[ \t]+(Abstract|Keywords|摘要|关键词)[ \t]*$/gim, (_m, w: string) => '# ' + w)
}

const headingPattern = () => /^(#{1,6})[ \t]+([^\n]+)$/gm

/** 按原文标题层级与公式定界符统一排版。 */
export function finalizeLayout(source: string, cleanedInput: string): string {
  const code: string[] = []
  let cleaned = cleanedInput.replace(codePattern(), (m) => {
    code.push(m)
    return `${NUL}LAYOUTCODE${code.length - 1}${NUL}`
  })
  source = source.replace(codePattern(), '')
  const key = (v: string) => v.replace(/[*_` ]/g, '').toLowerCase()
  const sourceHeadings = [...source.matchAll(headingPattern())].map((m) => [m[1], m[2]] as const)
  const headings = new Map<string, number>()
  for (const [marks, title] of sourceHeadings) {
    const k = key(title)
    if (!headings.has(k)) headings.set(k, Math.max(1, marks.length - 1))
  }
  // 连续的斜体小节标题视为同级。
  let run: string[] = []
  for (const [, title] of [...sourceHeadings, ['', ''] as const]) {
    if (/^\*[^*]+\*$/.test(title.trim())) run.push(key(title))
    else {
      if (run.length) {
        const level = Math.max(...run.map((k) => headings.get(k)!))
        for (const k of run) headings.set(k, level)
      }
      run = []
    }
  }
  cleaned = cleaned.replace(headingPattern(), (_m, marks: string, title: string) => {
    const level = headings.get(key(title)) ?? marks.length
    return '#'.repeat(level) + ' ' + title
  })
  cleaned = normalizeFrontmatterHeadings(cleaned)
  cleaned = cleaned.replace(/\$\$(.*?)\$\$/gs, (_m, body: string) => '$$\n' + body.trim() + '\n$$')
  cleaned = cleaned.replace(/^(#{1,6}[ \t]+[^\n]+)\n(?=[^\n])/gm, '$1\n\n')
  cleaned = cleanExtractionMarkup(cleaned)
  cleaned = cleaned.replace(
    /(^# (?:Keywords|关键词)\s*\n\s*\n)[*_]*(?:Key\s*words|Keywords|关键词)[*_]*\s*[:：][*_]*\s*/gim,
    '$1'
  )
  // 出版页脚有明确标签：整块移动，绝不动正文。
  const blocks = cleaned.split('\n\n')
  if (blocks.length && /^#\s+/.test(blocks[0]) && /^# (?:Abstract|摘要)\s*$/im.test(cleaned)) {
    const front: string[] = []
    const remaining: string[] = []
    blocks.forEach((block, index) => {
      const ls = lines(block)
      if (
        index < 30 &&
        ls.length &&
        ls.every((l) => /^\s*(?:>\s*)?(?:Received\s*:|Revised\s*:|Accepted\s*:|©|This is an Open Access article)/i.test(l))
      )
        front.push(ls.map((l) => '> ' + l.replace(/^\s*>\s?/, '')).join('\n'))
      else remaining.push(block)
    })
    if (front.length) remaining.splice(1, 0, ...front)
    cleaned = remaining.join('\n\n')
  }
  cleaned = quoteFrontMetadata(cleaned)
  return cleaned.replace(/\x00LAYOUTCODE(\d+)\x00/g, (_m, i: string) => code[Number(i)])
}

/** 论文标题与首个章节之间的元信息逐行加 > 引用。 */
export function quoteFrontMetadata(markdown: string): string {
  const ls = linesKeep(markdown)
  const title = ls.findIndex((l) => l.trim())
  if (title < 0 || !/^#\s+/.test(ls[title])) return markdown
  if (/^#\s+(?:Abstract|Keywords|Introduction|摘要|关键词|引言)\s*$/i.test(ls[title])) return markdown
  let end = -1
  for (let i = title + 1; i < ls.length; i++)
    if (/^#{1,6}\s+/.test(ls[i])) {
      end = i
      break
    }
  if (end < 0) return markdown
  const prefix = ls.slice(title + 1, end).join('')
  if (
    !(
      /^#{1,6}\s+(?:Abstract|摘要)\s*$/i.test(ls[end]) ||
      /^\s*(?:>\s*)?(?:DOI\s*:|作者[：:]|单位[：:]|邮箱[：:]|Authors?\s*:|Affiliations?\s*:)/im.test(prefix)
    )
  )
    return markdown
  for (let i = title + 1; i < end; i++)
    if (ls[i].trim() && !ls[i].trimStart().startsWith('>')) ls[i] = '> ' + ls[i].trimStart()
  return ls.join('')
}
