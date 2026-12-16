/**
 * 渲染结果里的位置 → Markdown 源码里的偏移：把光标前的可见文字依次对到源码上。
 * 只是近似（调用方会把选中的源码显示出来给用户看），公式、链接地址与 HTML 标签不参与匹配。
 */
const HIDDEN = /\$\$[\s\S]*?\$\$|\$[^$\n]+\$|\]\([^)\n]*\)|<\/?[a-z][^>\n]*>/gi

export function sourceOffset(source: string, before: string, after: string, edge: 'start' | 'end'): number {
  if (!before.trim()) return 0
  if (!after.trim()) return source.length
  const masked = source.replace(HIDDEN, (m) => '\0'.repeat(m.length))
  let at = 0
  for (const ch of before.replace(/\s+/g, '')) {
    const hit = masked.indexOf(ch, at)
    if (hit >= 0) at = hit + ch.length
  }
  // 紧跟着的收尾记号（**、链接地址等）算在前面的文字里，免得被从中间切开
  at += /^(?:[*_~`]|\]\([^)\n]*\))*/.exec(source.slice(at))![0].length
  if (edge === 'start') while (/\s/.test(source[at] ?? '')) at++
  return at
}
