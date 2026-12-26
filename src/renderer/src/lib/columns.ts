/** 并排的显示：把配成对的标记之间的内容包成几栏，图片大小的注释收进图片。只动渲染出来的树，不动稿子。 */
import type { Element, Root } from 'hast'
import type { Root as MarkdownRoot } from 'mdast'
import { groupRanges, imageLookOf, markerOf, parseValign, parseWidths } from '@shared/columns'

type Node = { type: string; value?: string; children?: Node[]; position?: { start: unknown; end: unknown }; data?: { hName?: string; hProperties?: Record<string, unknown> } }
const comment = (n: Node) => (n.type === 'html' && n.value?.startsWith('<!--') ? n.value : null)

export function remarkColumns() {
  return (tree: MarkdownRoot) => {
    const root = tree as unknown as { children: Node[] }
    if (!root.children.some(comment)) return
    // 图片大小
    root.children = root.children.filter((n, i, all) => {
      const look = imageLookOf(comment(n) ?? '')
      const before = all[i - 1]
      const image = look && before?.type === 'paragraph' && before.children?.length === 1 && before.children[0].type === 'image' ? before.children[0] : null
      if (!image) return true
      image.data = { ...image.data, hProperties: { ...image.data?.hProperties, ...(look!.width !== null && { dataWidth: String(look!.width) }), ...(look!.align !== 'center' && { dataSide: look!.align }) } }
      return false
    })
    const list = root.children
    const marker = (n: Node) => markerOf(comment(n) ?? '')
    const groups = groupRanges(list, marker, (n) => parseWidths(n.value ?? ''), (n) => parseValign(n.value ?? ''))
    if (!groups.length) return
    const out: Node[] = []
    let at = 0
    for (const g of groups) {
      out.push(...list.slice(at, g.open))
      at = g.close + 1
      const kept = g.columns.flatMap((c, i) => (c.length ? [{ c, w: g.widths[i] }] : []))
      if (kept.length < 2) { kept.forEach(({ c }) => out.push(...c.map((i) => list[i]))); continue }
      out.push({
        type: 'yiColumns', position: { start: list[g.open].position?.start, end: list[g.close].position?.end },
        data: { hName: 'div', hProperties: { dataColumns: kept.map((k) => k.w).join(' ') + (g.valign ? ' ' + g.valign : '') } },
        children: kept.map(({ c }) => ({ type: 'yiColumn', data: { hName: 'div', hProperties: { dataColumn: '' } }, children: c.map((i) => list[i]) }))
      })
    }
    out.push(...list.slice(at))
    root.children = out
  }
}

export const template = (widths: number[]) => widths.map((w) => `minmax(0, ${w}fr)`).join(' ')

/** 过滤之后再把属性换成样式：样式只由这里按数字生成，稿子里写的样式进不来。 */
export function rehypeColumns() {
  return (tree: Root) => {
    const walk = (node: Root | Element) => {
      for (const child of node.children) {
        if (child.type !== 'element') continue
        const { dataColumns, dataColumn, dataWidth, dataSide } = child.properties
        if (typeof dataColumns === 'string') {
          delete child.properties.dataColumns
          const widths = parseList(dataColumns)
          if (widths.length > 1) { const side = /(middle|bottom)$/.exec(dataColumns)?.[1]; child.properties.className = ['yi-columns', ...(side ? ['yi-' + side] : [])]; child.properties.style = `grid-template-columns: ${template(widths)}` }
        }
        if (dataColumn !== undefined) { delete child.properties.dataColumn; child.properties.className = ['yi-column'] }
        if (dataWidth !== undefined) {
          delete child.properties.dataWidth
          const width = Number(dataWidth)
          if (width >= 5 && width <= 100) { child.properties.className = ['yi-sized']; child.properties.style = `width: ${width}%` }
        }
        if (dataSide !== undefined) {
          delete child.properties.dataSide
          if (dataSide === 'left' || dataSide === 'right') child.properties.className = [...((child.properties.className as string[] | undefined) ?? []), `yi-at-${dataSide}`]
        }
        walk(child)
      }
    }
    walk(tree)
  }
}
const parseList = (s: string) => s.split(' ').map(Number).filter((n) => n > 0 && Number.isFinite(n))
