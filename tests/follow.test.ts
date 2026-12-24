import { expect, it } from 'vitest'
import { followPlace } from '@shared/follow'

const old = ['title', 'a', 'same', 'b', 'c', 'same', 'd']
const top = (row: number) => ({ row, d: 0.4, y: 0, cursor: false })
const none = () => null

it('前面增删了段落：眼前那一段还在原处', () => {
  expect(followPlace(old, ['title', 'new', 'new2', ...old.slice(1)], top(4), none)).toMatchObject({ row: 6, d: 0.4, y: 0 })
  expect(followPlace(old, ['title', ...old.slice(3)], top(4), none)).toMatchObject({ row: 2, d: 0.4 })
})
it('一样的话出现几次，认离得最近的那一处', () => {
  expect(followPlace(old, ['title', 'x', ...old.slice(1)], top(5), none)!.row).toBe(6)
  expect(followPlace(old, ['title', 'x', ...old.slice(1)], top(2), none)!.row).toBe(3)
})
it('顶上那一段正好被改：让下面没变的留在原来的高度', () => {
  const next = [...old.slice(0, 3), 'b, now longer', 'c', 'same', 'd']
  expect(followPlace(old, next, top(3), (row) => (row === 4 ? 120 : null))).toEqual({ row: 4, d: 0, y: 120, cursor: false })
})
it('屏幕上的全变了：按前面没变的推算，不跳走；停在最开头的仍在最开头', () => {
  expect(followPlace(old, ['title', 'n', 'a', 'same', 'B', 'C', 'S', 'D'], top(3), none)).toMatchObject({ row: 4, d: 0.4 })
  expect(followPlace(old, ['title', 'n'], { ...top(0), head: true }, none)).toMatchObject({ head: true })
  expect(followPlace(old, ['only'], top(6), none)!.row).toBe(0)
})
