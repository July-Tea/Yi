/** 同一条公式只排一次：正文、译文、预览和逐段的显示里反复出现，重新解析一段或整篇时也不必再排。前后台线程各有一份。 */
import type { Element, ElementContent, Root } from 'hast'
import type { VFile } from 'vfile'
import rehypeKatex from 'rehype-katex'

const MAX = 6000
const known = new Map<string, ElementContent[]>()
const render = rehypeKatex()
const MATH = ['language-math', 'math-display', 'math-inline']
const isMath = (el: Element) => Array.isArray(el.properties.className) && el.properties.className.some((c) => MATH.includes(String(c)))
const textOf = (node: ElementContent): string => (node.type === 'text' ? node.value : 'children' in node ? node.children.map(textOf).join('') : '')
/** 排好的结果好几处共用；位置信息用不到 */
const strip = (nodes: ElementContent[]) => { for (const n of nodes) { delete n.position; if ('children' in n) strip(n.children) } }

export function rehypeMath() {
  return (tree: Root, file: VFile) => {
    const visit = (parent: Root | Element) => {
      for (let i = 0; i < parent.children.length; i++) {
        const node = parent.children[i]
        if (node.type !== 'element') continue
        // ```math 围栏连同外面的 pre 一起换
        const first = node.tagName === 'pre' ? node.children.find((c): c is Element => c.type === 'element' && c.tagName === 'code' && isMath(c)) : undefined
        const fenced = first && (first.properties.className as string[]).includes('language-math') ? first : undefined
        const math = fenced ?? (isMath(node) ? node : undefined)
        if (!math) { visit(node); continue }
        const key = `${node.tagName} ${(math.properties.className as string[]).join(' ')}\0${textOf(node as ElementContent)}`
        let done = known.get(key)
        if (!done) {
          const alone: Root = { type: 'root', children: [node] }
          render(alone, file)
          done = alone.children as ElementContent[]
          strip(done)
          if (known.size >= MAX) known.delete(known.keys().next().value!)
          known.set(key, done)
        }
        parent.children.splice(i, 1, ...done)
        i += done.length - 1
      }
    }
    visit(tree)
  }
}
