import { expect, test } from 'vitest'
import { movePrompt, nameFrom, nextBlank, parsePrompts, promptTitle, promptsFor, searchPrompts, splitBlanks, tidyPrompts, type Prompt } from '../src/shared/prompts'

const p = (id: string, o: Partial<Prompt> = {}): Prompt => ({ id, name: id, text: id, ask: true, edit: false, ...o })

test('认空：拼起来还是原文，公式里的花括号不算', () => {
  const text = '把 {{方法一}} 和 {{方法二}} 比一比，$\\frac{a}{b}$ {不算} {{}} {{跨\n行}}'
  expect(splitBlanks(text).map((x) => (x.blank ? `{{${x.text}}}` : x.text)).join('')).toBe(text)
  expect(splitBlanks(text).filter((x) => x.blank).map((x) => x.text)).toEqual(['方法一', '方法二'])
})
test('下一个空：往后找，没有了从头来', () => {
  const text = 'a {{x}} b {{y}}'
  expect(nextBlank(text)).toEqual({ from: 2, to: 7 })
  expect(nextBlank(text, 7)).toEqual({ from: 10, to: 15 })
  expect(nextBlank(text, 15)).toEqual({ from: 2, to: 7 })
  expect(nextBlank('没有')).toBeNull()
})
test('名字、搜索、用在哪', () => {
  expect(promptTitle(p('1', { name: ' ', text: '这个公式每个符号是什么意思，用大白话讲' }))).toBe('这个公式每个符号是什么意')
  expect(promptTitle(p('1', { name: '', text: '' }))).toBe('未命名')
  expect(nameFrom('短\n第二行')).toBe('短')
  const list = [p('a', { name: '挑毛病', text: '找出弱点' }), p('b', { name: 'Terms', text: '列术语', ask: false, edit: true }), p('c', { text: ' ' })]
  expect(searchPrompts(list, 'terms').map((x) => x.id)).toEqual(['b'])
  expect(searchPrompts(list, '弱点').map((x) => x.id)).toEqual(['a'])
  expect(promptsFor(list, 'ask').map((x) => x.id)).toEqual(['a'])
  expect(promptsFor(list, 'edit').map((x) => x.id)).toEqual(['b'])
})
test('排序、去掉空的；没变就还是原来那份', () => {
  const list = [p('a'), p('b'), p('c')]
  expect(movePrompt(list, 'c', 0).map((x) => x.id)).toEqual(['c', 'a', 'b'])
  expect(movePrompt(list, 'a', 2).map((x) => x.id)).toEqual(['b', 'c', 'a'])
  expect(movePrompt(list, 'a', -1)).toBe(list)
  expect(tidyPrompts(list)).toBe(list)
  expect(tidyPrompts([...list, p('d', { name: '', text: ' ' })])).toEqual(list)
})
test('读盘清洗：坏的、重的、空的不要，至少用在一处', () => {
  expect(parsePrompts('x')).toEqual([])
  expect(parsePrompts([null, 1, { id: 'a', name: '甲', text: 3 }, { id: 'a', name: '重' }, { id: 'b', name: ' ' }, { id: 'c', text: '丙', ask: false }, { id: 'd', text: '丁', ask: false, edit: true }]))
    .toEqual([p('a', { name: '甲', text: '' }), p('c', { name: '', text: '丙' }), p('d', { name: '', text: '丁', ask: false, edit: true })])
})
