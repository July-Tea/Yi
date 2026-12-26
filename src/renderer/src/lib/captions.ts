/** 题注和附注的显示：认出来的段落加上样式，说明它的那行注释收走。只动渲染出来的树，不动稿子。 */
import type { Element, Root } from 'hast'
import type { Root as MarkdownRoot } from 'mdast'
import { captionOf, isLooseMark, sidesOf, textAlign, type Part } from '@shared/captions'
import { markerOf } from '@shared/columns'

type Node = { type: string; value?: string; children?: Node[]; position?: { start: { line: number; offset?: number }; end: { line: number; offset?: number } }; data?: { hProperties?: Record<string, unknown> } }

const isPicture = (n?: Node) => n?.type === 'paragraph' && !!n.children?.length && n.children.every((c) => c.type === 'image' || c.type === 'break' || (c.type === 'text' && !c.value?.trim())) && n.children.some((c) => c.type === 'image')
const give = (n: Node, props: Record<string, unknown>) => { n.data = { ...n.data, hProperties: { ...n.data?.hProperties, ...props } } }

/** 要在并排的标记收走之前做：注释和段落这时还是挨着的兄弟。 */
export function markCaptions(tree: MarkdownRoot, text: string): void {
  const root = tree as unknown as { children: Node[] }
  const list: Node[] = []
  const kinds = new Map<Node, string>()
  for (const n of root.children) {
    const last = list.at(-1)
    if (n.type === 'html' && n.value?.startsWith('<!--') && isLooseMark(n.value)) {
      // 紧跟在段落下一行的才算它的；空了一行的谁也不管
      if (last?.position && n.position && n.position.start.line === last.position.end.line + 1 && ['paragraph', 'blockquote', 'list', 'heading'].includes(last.type)) {
        kinds.delete(last)
        const found = last.type === 'heading' ? null : captionOf('x\n' + n.value)
        const align = textAlign('x\n' + n.value)
        if (align !== 'left') give(last, { dataAlign: align })
        if (found) kinds.set(last, `${found.kind} ${found.align}`)
      }
      continue
    }
    list.push(n)
    if ((n.type === 'paragraph' || n.type === 'blockquote') && n.position) {
      const found = captionOf(text.slice(n.position.start.offset, n.position.end.offset))
      if (found) kinds.set(n, `${found.kind} ${found.align}`)
    }
  }
  root.children = list
  if (!kinds.size) return
  // 图片大小、表格版式的注释不算隔开
  const flow = list.filter((n) => n.type !== 'html' || !n.value?.startsWith('<!--') || markerOf(n.value))
  const partOf = (n: Node): Part => {
    const kind = kinds.get(n)
    if (kind) return { is: kind.startsWith('note') ? 'note' : 'caption', text: text.slice(n.position?.start.offset, n.position?.end.offset) }
    if (n.type === 'table' || isPicture(n)) return { is: n.type === 'table' ? 'table' : 'image' }
    const html = n.type === 'html' ? n.value ?? '' : ''
    const edge = markerOf(html)
    return { is: edge ? edge : /^<table\b/i.test(html) ? 'table' : /^<(?:img|figure)\b/i.test(html) ? 'image' : 'text' }
  }
  const sides = sidesOf(flow.map(partOf))
  flow.forEach((n, i) => {
    const side = sides[i]
    if (!side) return
    give(n, { dataCaption: `${kinds.get(n)} ${side}` })
    const [before, after] = [flow[i - 1], flow[i + 1]]
    if (side === 'above' && isPicture(after)) give(after!, { dataNear: 'below' })
    if (side === 'below' && isPicture(before)) give(before!, { dataNear: before!.data?.hProperties?.dataNear ? 'both' : 'above' }) // 上面有题注、下面有附注
  })
}

/** 过滤之后再换成类名：只认这里写出来的几个词。 */
export function rehypeCaptions() {
  return (tree: Root) => {
    const walk = (node: Root | Element) => {
      for (const child of node.children) {
        if (child.type !== 'element') continue
        const { dataAlign } = child.properties
        if (dataAlign !== undefined) {
          delete child.properties.dataAlign
          if (dataAlign === 'center' || dataAlign === 'right') child.properties.className = [`yi-${dataAlign}`]
        }
        const { dataCaption, dataNear } = child.properties
        if (dataCaption !== undefined) {
          delete child.properties.dataCaption
          const m = /^(caption|note) (left|center|right) (above|below|alone)$/.exec(String(dataCaption))
          if (m) child.properties.className = ['yi-caption', ...(m[1] === 'note' ? ['yi-remark'] : []), ...(m[2] === 'left' ? [] : [`yi-${m[2]}`]), ...(m[3] === 'alone' ? [] : [`yi-${m[3]}`])]
        }
        if (dataNear !== undefined) {
          delete child.properties.dataNear
          const near = dataNear === 'both' ? ['above', 'below'] : dataNear === 'above' || dataNear === 'below' ? [dataNear] : []
          if (near.length) child.properties.className = near.map((x) => `yi-pic-${x}`)
        }
        if (child.tagName === 'div') walk(child) // 题注只在最外层和并排的栏里
      }
    }
    walk(tree)
  }
}
