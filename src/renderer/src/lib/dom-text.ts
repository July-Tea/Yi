/** 把显示出来的正文拼成一整串，串里的位置能换回 DOM 里的范围。公式的隐藏副本、按钮之类不算。 */
const SKIP = '.select-none, button, .katex-mathml'

export interface DomText { text: string; nodes: Text[]; starts: number[] }

export function domText(root: Element): DomText {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
    // 整棵跳过，不必每个文字节点都往上找一遍
    acceptNode: (n) => (n instanceof Element ? (n.matches(SKIP) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_SKIP) : NodeFilter.FILTER_ACCEPT)
  })
  const nodes: Text[] = []
  const starts: number[] = []
  const parts: string[] = []
  let at = 0
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    const { data } = n as Text
    nodes.push(n as Text)
    starts.push(at)
    parts.push(data)
    at += data.length
  }
  return { text: parts.join(''), nodes, starts }
}

function nodeAt({ starts }: DomText, pos: number, end: boolean): number {
  let lo = 0
  let hi = starts.length - 1
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1
    if (end ? starts[mid] < pos : starts[mid] <= pos) lo = mid
    else hi = mid - 1
  }
  return lo
}
export function toRange(d: DomText, start: number, end: number): Range | null {
  if (!d.nodes.length) return null
  const [a, b] = [nodeAt(d, start, false), nodeAt(d, end, true)]
  const range = document.createRange()
  range.setStart(d.nodes[a], start - d.starts[a])
  range.setEnd(d.nodes[b], end - d.starts[b])
  return range
}
/** 选区落在这串文字的哪一段；两头的空白不要。 */
export function fromRange(d: DomText, range: Range): { start: number; end: number } | null {
  // 第一个不在选区之前的节点；节点按文档顺序排，用二分
  const first = (() => {
    let lo = 0
    let hi = d.nodes.length
    while (lo < hi) {
      const mid = (lo + hi) >> 1
      if (range.comparePoint(d.nodes[mid], d.nodes[mid].length) < 0) lo = mid + 1
      else hi = mid
    }
    return lo
  })()
  let start = -1
  let end = -1
  for (let i = first; i < d.nodes.length && range.intersectsNode(d.nodes[i]); i++) {
    const node = d.nodes[i]
    if (start < 0) start = d.starts[i] + (node === range.startContainer ? range.startOffset : 0)
    end = d.starts[i] + (node === range.endContainer ? range.endOffset : node.length)
  }
  if (start < 0) return null
  const picked = d.text.slice(start, end)
  start += picked.length - picked.trimStart().length
  end -= picked.length - picked.trimEnd().length
  return end > start ? { start, end } : null
}
