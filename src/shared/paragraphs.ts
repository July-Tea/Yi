/** Markdown 按空行分段（围栏代码、独立公式、HTML 表格和 SVG 内部的空行不拆分）。 */
import { markerOf } from './columns'

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

const oddMath = (s: string) => (s.split('$$').length - 1) % 2 === 1

/**
 * 独立公式从第 start 行开始，找它收尾的那一行：`$$` 可以在行首，也可以在行尾（\end{aligned}$$）。
 * 遇到标题、或空行后又开始一个新公式，说明这个公式没写收尾，返回 -1，不让它吞掉后文。
 */
function mathEnd(lines: string[], start: number, closes: (line: string) => boolean): number {
  for (let i = start + 1; i < lines.length; i++) {
    const line = lines[i].trim()
    if (/^#{1,6}\s/.test(line)) return -1
    if (!closes(line)) continue
    return /^\$\$./.test(line) && !lines[i - 1].trim() ? -1 : i
  }
  return -1
}

export function splitParagraphs(text: string): string[] {
  const blocks: string[] = []
  let current: string[] = []
  let fence = ''
  let mathTo = -1 // 当前独立公式收尾的行号
  let tableDepth = 0
  let svgDepth = 0
  const lines = text.replace(/\r\n/g, '\n').split('\n')
  for (const [i, line] of lines.entries()) {
    const stripped = line.trim()
    const marker = stripped[0] === '`' || stripped[0] === '~' ? /^(`{3,}|~{3,})/.exec(stripped) : null
    if (fence) {
      if (new RegExp('^' + escapeRe(fence[0]) + '{' + fence.length + ',}$').test(stripped)) fence = ''
    } else if (marker) {
      fence = marker[1]
    } else {
      if (i > mathTo) {
        if (stripped.startsWith('$$') && oddMath(stripped)) mathTo = mathEnd(lines, i, oddMath)
        else if (stripped === '\\[') mathTo = mathEnd(lines, i, (l) => l.endsWith('\\]'))
      }
      if (line.includes('<')) { // 绝大多数行没有标签，不必逐行跑这几条正则
        tableDepth += (line.match(/<table\b/gi) ?? []).length
        tableDepth -= (line.match(/<\/table\s*>/gi) ?? []).length
        tableDepth = Math.max(0, tableDepth)
        for (const tag of line.match(/<\/?svg\b[^>]*(?:>|$)/gi) ?? []) {
          if (tag.startsWith('</')) svgDepth = Math.max(0, svgDepth - 1)
          else if (!tag.endsWith('/>')) svgDepth++
        }
      }
    }
    // 并排的标记总是自成一段，紧挨着正文写也一样
    if (!fence && i > mathTo && !tableDepth && !svgDepth && stripped.startsWith('<!--') && markerOf(line)) {
      if (current.length) blocks.push(current.join('\n').trim())
      current = []
      blocks.push(stripped)
    } else if (!stripped && !(fence || i < mathTo || tableDepth || svgDepth)) {
      if (current.length) {
        blocks.push(current.join('\n').trim())
        current = []
      }
    } else current.push(line)
  }
  if (current.length) blocks.push(current.join('\n').trim())
  return blocks.filter(Boolean)
}
