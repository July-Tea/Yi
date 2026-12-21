/** Markdown 按空行分段（围栏代码、独立公式、HTML 表格和 SVG 内部的空行不拆分）。 */
const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

export function splitParagraphs(text: string): string[] {
  const blocks: string[] = []
  let current: string[] = []
  let fence = ''
  let math = false
  let tableDepth = 0
  let svgDepth = 0
  for (const line of text.replace(/\r\n/g, '\n').split('\n')) {
    const stripped = line.trim()
    const marker = /^(`{3,}|~{3,})/.exec(stripped)
    if (fence) {
      if (new RegExp('^' + escapeRe(fence[0]) + '{' + fence.length + ',}$').test(stripped)) fence = ''
    } else if (marker) {
      fence = marker[1]
    } else {
      if (stripped.startsWith('$$') && (stripped.split('$$').length - 1) % 2) math = !math
      if (stripped === '\\[') math = true
      else if (stripped === '\\]') math = false
      tableDepth += (line.match(/<table\b/gi) ?? []).length
      tableDepth -= (line.match(/<\/table\s*>/gi) ?? []).length
      tableDepth = Math.max(0, tableDepth)
      for (const tag of line.match(/<\/?svg\b[^>]*(?:>|$)/gi) ?? []) {
        if (tag.startsWith('</')) svgDepth = Math.max(0, svgDepth - 1)
        else if (!tag.endsWith('/>')) svgDepth++
      }
    }
    if (!stripped && !(fence || math || tableDepth || svgDepth)) {
      if (current.length) {
        blocks.push(current.join('\n').trim())
        current = []
      }
    } else current.push(line)
  }
  if (current.length) blocks.push(current.join('\n').trim())
  return blocks.filter(Boolean)
}
