import { expect, it } from 'vitest'
import { closeEdit, fromOld, move, readDock, seenIn, select, single, type Dock } from '../src/shared/dock'

const seen = (d: Dock) => d.panes.map(seenIn)

it('拖到半边分成两栏，拖回另一栏合并', () => {
  const d = move(single('note'), 'ask', 'right')
  expect(d.panes).toEqual([{ tabs: ['note', 'marks'], active: 'note' }, { tabs: ['ask'], active: 'ask' }])
  expect(seen(move(single('note'), 'note', 'left'))).toEqual(['note', 'ask'])
  expect(move(single(), 'note', 'bottom').split).toBe('column')
  expect(move(d, 'ask', 0).panes).toEqual([{ tabs: ['note', 'ask', 'marks'], active: 'ask' }]) // 拖回来顺序照旧
})
it('最多两栏', () => {
  const d = move(single(), 'note', 'left')
  expect(move(d, 'edit', 'right')).toBe(d)
})
it('换页签只动它所在的那一栏', () => {
  expect(seen(select(move(single(), 'note', 'left'), 'marks'))).toEqual(['note', 'marks'])
})
it('修改盖住提问那一栏，收起后回到原来那一页', () => {
  const one = select(single('note'), 'edit')
  expect(seen(one)).toEqual(['edit'])
  expect(closeEdit(one)).toEqual(single('note'))
  expect(seen(select(one, 'ask'))).toEqual(['ask'])
  const row = move(single(), 'note', 'left'), column = move(single(), 'note', 'bottom')
  expect(seen(select(row, 'edit'))).toEqual(['note', 'edit'])
  expect(seen(select(column, 'edit'))).toEqual(['edit', 'note'])
  expect(seen(select(move(single('note'), 'ask', 'left'), 'edit'))).toEqual(['edit', 'note']) // 提问在哪边，就在哪边
  expect(closeEdit(select(row, 'edit'))).toEqual(row)
})
it('修改拖出来自己占一栏，收起就并回一栏', () => {
  const d = move(single(), 'edit', 'bottom')
  expect(d.panes).toEqual([{ tabs: ['note', 'ask', 'marks'], active: 'ask' }, { tabs: [], active: null, edit: true }])
  expect(closeEdit(d).panes).toEqual(single().panes)
  expect(move(d, 'edit', 0).panes).toEqual([{ tabs: ['note', 'ask', 'marks'], active: 'ask', edit: true }])
  expect(seen(move(select(single(), 'edit'), 'edit', 'right'))).toEqual(['ask', 'edit'])
  expect(readDock(JSON.stringify(d))).toEqual(d)
})
it('存坏了的摆法不认', () => {
  expect(readDock(JSON.stringify(single()))).toEqual(single())
  for (const bad of [null, '{', '{"panes":[]}', '{"panes":[{"tabs":["ask"],"active":"ask"}]}']) expect(readDock(bad)).toBeNull()
})
it('以前修改是页签：在看的接着看，没在看的收起来', () => {
  const old = (...panes: { tabs: string[]; active: string }[]) => readDock(JSON.stringify({ panes, split: 'row', ratio: 0.5 }))!
  expect(old({ tabs: ['note', 'ask', 'edit', 'marks'], active: 'ask' })).toEqual(single())
  expect(seen(old({ tabs: ['note', 'ask', 'marks'], active: 'ask' }, { tabs: ['edit'], active: 'edit' }))).toEqual(['ask', 'edit'])
  expect(seen(old({ tabs: ['note'], active: 'note' }, { tabs: ['ask', 'edit', 'marks'], active: 'edit' }))).toEqual(['note', 'edit'])
})
it('以前笔记和面板都开着的，接成左右两栏', () => {
  expect(seen(fromOld('edit', true, true))).toEqual(['note', 'edit'])
  expect(fromOld(null, false, true)).toEqual(single('note'))
  expect(fromOld('marks', true, false)).toEqual(single('marks'))
})
