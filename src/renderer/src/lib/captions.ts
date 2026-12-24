/** 题注和附注的显示：认出来的段落加上样式，说明它的那行注释收走。只动渲染出来的树，不动稿子。 */
import type { Element, Root } from 'hast'
import type { Root as MarkdownRoot } from 'mdast'
import { captionOf, isLooseMark } from '@shared/captions'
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
      if (last?.position && n.position && n.position.start.line === last.position.end.line + 1 && ['paragraph', 'blockquote', 'list'].includes(last.type)) {
        kinds.delete(last)
        const found = captionOf('x\n' + n.value)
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
  const body = (n: Node | undefined, edge: 'open' | 'close') => !!n && (n.type === 'table' || isPicture(n) || (n.type === 'html' && (/^<(?:table|img|figure)\b/i.test(n.value ?? '') || markerOf(n.value ?? '') === edge)))
  let attached = false // 上一段是图表，或者是已经挂在图表下面的题注
  flow.forEach((n, i) => {
    const kind = kinds.get(n)
    if (!kind) { attached = body(n, 'close'); return }
    const [before, after] = [flow[i - 1], flow[i + 1]]
    // 两头都有图表时，表题归下面的表，其余归上面的
    const leads = body(after, 'open') && (!attached || (after?.type === 'table' && kind.startsWith('caption')))
    give(n, { dataCaption: `${kind} ${leads ? 'above' : attached ? 'below' : 'alone'}` })
    if (leads && isPicture(after)) give(after!, { dataNear: 'below' })
    if (!leads && attached && isPicture(before)) give(before!, { dataNear: 'above' })
    attached = !leads && attached
  })
}

/** 过滤之后再换成类名：只认这里写出来的几个词。 */
export function rehypeCaptions() {
  return (tree: Root) => {
    const walk = (node: Root | Element) => {
      for (const child of node.children) {
        if (child.type !== 'element') continue
        const { dataCaption, dataNear } = child.properties
        if (dataCaption !== undefined) {
          delete child.properties.dataCaption
          const m = /^(caption|note) (left|center|right) (above|below|alone)$/.exec(String(dataCaption))
          if (m) child.properties.className = ['yi-caption', ...(m[1] === 'note' ? ['yi-remark'] : []), ...(m[2] === 'left' ? [] : [`yi-${m[2]}`]), ...(m[3] === 'alone' ? [] : [`yi-${m[3]}`])]
        }
        if (dataNear !== undefined) {
          delete child.properties.dataNear
          if (dataNear === 'above' || dataNear === 'below') child.properties.className = [`yi-pic-${dataNear}`]
        }
        if (child.tagName === 'div') walk(child) // 题注只在最外层和并排的栏里
      }
    }
    walk(tree)
  }
}
