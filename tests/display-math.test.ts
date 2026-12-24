import { expect, it } from 'vitest'
import { parseTree } from '../src/renderer/src/lib/markdown-tree'

const html = (s: string) => JSON.stringify(parseTree(s))
const TEX = '\\Delta_q y_{fm} \\;=\\; \\beta_q\\, D_f, \\tag{15}'

it('写在一行里的 $$…$$ 和三行写法排出来一样，编号不报错', () => {
  const one = html(`前文\n\n$$${TEX}$$\n\n后文`), three = html(`前文\n\n$$\n${TEX}\n$$\n\n后文`)
  expect(one).toContain('katex-display'); expect(one).not.toContain('katex-error')
  // 只有后文的行号不同
  const plain = (s: string) => s.replace(/"position":\{[^{}]*(?:\{[^{}]*\}[^{}]*)*\},?/g, '').replace(/"dataLine":"?\d+"?/g, '')
  expect(plain(one)).toBe(plain(three))
})
it('有 HTML 的稿子、引用块、列表里也一样', () => {
  for (const s of [`<b>x</b>\n\n$$${TEX}$$`, `> 引用\n>\n> $$${TEX}$$`, `- 一条\n\n  $$${TEX}$$`]) {
    expect(html(s)).toContain('katex-display'); expect(html(s)).not.toContain('katex-error')
  }
})
it('句子里的公式和单个 $ 的仍是行内', () => {
  for (const s of ['设 $$x=1$$ 时成立', '$x=1$', '$$x$$ 和 $$y$$']) expect(html(s)).not.toContain('katex-display')
})
