import { expect, test } from 'vitest'
import { unified } from 'unified'
import remarkParse from 'remark-parse'
import remarkMath from 'remark-math'
import remarkRehype from 'remark-rehype'
import rehypeKatex from 'rehype-katex'
import type { Root } from 'hast'
import { rehypeMath } from '../src/renderer/src/lib/math-cache'

const strip = (node: unknown): unknown => JSON.parse(JSON.stringify(node, (k, v) => (k === 'position' || k === 'data' ? undefined : v)))
const text = ['行内 $a_1$ 和 $a_1$，还有 $\\frac{1}{2}$。', '$$\na_1\n$$', '```math\n\\int_0^1 x\\,dx\n```', '写错的 $\\frac{1$ 也一样。', '- 列表里 $x^2$\n\n> 引文 $x^2$', '```js\nconst a = "$x$"\n```'].join('\n\n')
const base = () => unified().use(remarkParse).use(remarkMath).use(remarkRehype)

test('公式缓存的结果和 rehype-katex 一致，第二次取缓存也一致', () => {
  const run = (p: ReturnType<typeof base>) => strip((p.runSync(p.parse(text) as never) as unknown) as Root)
  const wanted = run(base().use(rehypeKatex) as never)
  expect(run(base().use(rehypeMath) as never)).toEqual(wanted)
  expect(run(base().use(rehypeMath) as never)).toEqual(wanted)
})
