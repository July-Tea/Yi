import { expect, it } from 'vitest'
import { fromOld, move, readDock, select, single } from '../src/shared/dock'

it('拖到半边分成两栏，拖回另一栏合并', () => {
  const d = move(single('note'), 'ask', 'right')
  expect(d.panes).toEqual([{ tabs: ['note', 'edit', 'marks'], active: 'note' }, { tabs: ['ask'], active: 'ask' }])
  expect(move(single('note'), 'note', 'left').panes.map((p) => p.active)).toEqual(['note', 'ask'])
  expect(move(single(), 'note', 'bottom').split).toBe('column')
  expect(move(d, 'ask', 0).panes).toEqual([{ tabs: ['note', 'ask', 'edit', 'marks'], active: 'ask' }]) // 拖回来顺序照旧
  expect(move(d, 'edit', 1).panes[1]).toEqual({ tabs: ['ask', 'edit'], active: 'edit' })
})
it('最多两栏', () => {
  const d = move(single(), 'note', 'left')
  expect(move(d, 'edit', 'right')).toBe(d)
})
it('换页签只动它所在的那一栏', () => {
  const d = select(move(single(), 'note', 'left'), 'marks')
  expect(d.panes.map((p) => p.active)).toEqual(['note', 'marks'])
})
it('存坏了的摆法不认', () => {
  expect(readDock(JSON.stringify(single()))).toEqual(single())
  for (const bad of [null, '{', '{"panes":[]}', '{"panes":[{"tabs":["ask"],"active":"ask"}]}']) expect(readDock(bad)).toBeNull()
})
it('以前笔记和面板都开着的，接成左右两栏', () => {
  expect(fromOld('edit', true, true).panes.map((p) => p.active)).toEqual(['note', 'edit'])
  expect(fromOld(null, false, true)).toEqual(single('note'))
  expect(fromOld('marks', true, false)).toEqual(single('marks'))
})
