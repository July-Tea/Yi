import { describe, expect, it } from 'vitest'
import type { Element, Root } from 'hast'
import { parseTree } from '../src/renderer/src/lib/markdown-tree'

const all = (n: Root | Element, hit: (e: Element) => boolean): Element[] => n.children.flatMap((c) => c.type === 'element' ? [...(hit(c) ? [c] : []), ...all(c, hit)] : [])
const refs = (t: Root) => all(t, (e) => e.tagName === 'a' && 'dataFootnoteRef' in e.properties).map((e) => (e.children[0] as { value: string }).value)
const items = (t: Root) => all(t, (e) => e.tagName === 'li').map((e) => e.properties.value ?? e.properties.style)

describe('预览的脚注号', () => {
  it('前面有 [^*]、中间缺号、先后颠倒，都照稿子里写的', () => {
    const t = parseTree('作者[^*]\n\n正文[^1]再[^19]又[^3]，回头[^1]\n\n[^*]: 致谢\n\n[^1]: 一\n\n[^3]: 三\n\n[^19]：十九\n')
    expect(refs(t)).toEqual(['*', '1', '19', '3', '1'])
    expect(items(t)).toEqual(['list-style-type: "* "', '1', '19', '3'])
  })
  it('经过 HTML 解析的那条路也一样，大小写照原样', () => {
    const t = parseTree('A<sup>x</sup>[^Ack] b[^2]\n\n[^Ack]: thanks\n\n[^2]: two\n')
    expect(refs(t)).toEqual(['Ack', '2'])
    expect(items(t)).toEqual(['list-style-type: "Ack "', '2'])
  })
})
