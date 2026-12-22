import { expect, it } from 'vitest'
import { lineStarts } from '../src/shared/rows'

it('每段的起始行号：多空行、多行段落、重复段落、CRLF', () => {
  expect(lineStarts(['a', 'b\nc', 'a', 'd'], 'a\n\nb\nc\n\n\na\n\nd\n')).toEqual([1, 3, 7, 9])
  expect(lineStarts(['a', 'b'], '\r\na\r\n\r\nb')).toEqual([2, 4])
})
