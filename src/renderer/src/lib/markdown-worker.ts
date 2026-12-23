import type { Root } from 'hast'
import { parseTree } from '@/lib/markdown-tree'

/** 在后台线程里解析整篇，主线程照样跟手。 */
self.onmessage = (e: MessageEvent<{ id: number; text: string }>) => {
  const tree = parseTree(e.data.text)
  // 源码位置后面用不到，去掉好少拷一些
  const strip = (node: Root | Root['children'][number]) => {
    delete node.position
    if ('children' in node) node.children.forEach(strip)
  }
  strip(tree)
  self.postMessage({ id: e.data.id, tree })
}
