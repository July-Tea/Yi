import type { MarkdownConfig } from '@lezer/markdown'
import { tags as t } from '@lezer/highlight'

/** 行内公式：$ 退成次要灰，里面的 _ 和 * 不再被当成斜体、粗体。 */
export const inlineMath: MarkdownConfig = {
  defineNodes: [{ name: 'InlineMath' }, { name: 'MathMark', style: t.processingInstruction }],
  parseInline: [{
    name: 'InlineMath',
    before: 'Emphasis',
    parse(cx, next, pos) {
      if (next !== 36) return -1
      const m = /^(\$\$?)(?![\s$])((?:\\[^]|[^\\$])*?[^\s\\$]|(?:\\[^]|[^\\$])*?\\[^\s])\1(?![\d$])/.exec(cx.slice(pos, cx.end))
      if (!m) return -1
      const end = pos + m[0].length
      const w = m[1].length
      return cx.addElement(cx.elt('InlineMath', pos, end, [cx.elt('MathMark', pos, pos + w), cx.elt('MathMark', end - w, end)]))
    }
  }]
}
