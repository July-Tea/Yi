/**
 * 渲染结果里的位置 → Markdown 源码里的偏移：把光标前的可见文字依次对到源码上。
 * 只是近似（调用方会把选中的源码显示出来给用户看），公式、链接地址与 HTML 标签不参与匹配。
 */
const HIDDEN = /\$\$[\s\S]*?\$\$|\$[^$\n]+\$|\]\([^)\n]*\)|<\/?[a-z][^>\n]*>/gi

function* matchedCharacters(source: string, visible: string) {
  const masked = source.replace(HIDDEN, (m) => '\0'.repeat(m.length))
  let at = 0
  let offset = 0
  for (const ch of visible) {
    const hit = /\s/.test(ch) ? -1 : masked.indexOf(ch, at)
    if (hit >= 0) {
      at = hit + ch.length
      yield { source: hit, end: at, visible: offset }
    }
    offset += ch.length
  }
}

export function sourceOffset(source: string, before: string, after: string, edge: 'start' | 'end'): number {
  if (!before.trim()) return 0
  if (!after.trim()) return source.length
  let at = 0
  for (const match of matchedCharacters(source, before)) at = match.end
  // 紧跟着的收尾记号（**、链接地址等）算在前面的文字里，免得被从中间切开
  at += /^(?:[*_~`]|\]\([^)\n]*\))*/.exec(source.slice(at))![0].length
  if (edge === 'start') while (/\s/.test(source[at] ?? '')) at++
  return at
}

/** 源码偏移 → 最近的可见字符，空格和 Markdown 记号没有对应字符。 */
export function visibleOffset(source: string, visible: string, at: number): number | undefined {
  let previous: { source: number; visible: number } | undefined
  for (const match of matchedCharacters(source, visible)) {
    if (match.end > at) return previous && at - previous.source < match.source - at ? previous.visible : match.visible
    previous = match
  }
  return previous?.visible
}
