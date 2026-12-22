import { expect, it } from 'vitest'
import { sourceKind } from '../src/shared/source-kind'

it.each([
  ['# A', 'h1'], ['### A', 'h3'], ['###### A', 'text'], ['#tag', 'text'], ['# A\ntext', 'text'],
  ['Plain **bold** $x$ <sup>1</sup>', 'text'], ['<b>Note</b> here', 'text'], ['<sup>1</sup> Department', 'note'], ['<https://a.b>', 'text'], ['- a\n- b', 'list'], ['2) a', 'list'], ['**a** b', 'text'], ['2024 was', 'text'], ['> q', 'quote'],
  ['![](a.png) 图题', 'text'], ['a | b', 'text'], ['$x$ is', 'text'], ['', 'text'],
  ['[^1]: note', 'note'],
  ['| a | b |\n|---|---|', 'raw'], ['a | b\n--- | ---\n1 | 2', 'raw'], ['$$\nx\n$$', 'raw'], ['```js\n1\n```', 'raw'], ['![](a.png)', 'raw'],
  ['<table><tr></tr></table>', 'raw'], ['<svg>', 'raw'], ['<!-- c -->', 'raw'], ['<sub-x>', 'text']
])('%j → %s', (text, kind) => expect(sourceKind(text)).toBe(kind))
