import { expect, it } from 'vitest'
import { openQuestions, plainReading, readingOf, sayCell, sayEmpty, takeReading } from '../src/shared/questions'

const T = '| Outcome | Low | High |\n|---|---|---|\n| Total | 0.075****<br>(0.021) | 0.054 |\n|  | 12.5 | 0.98 |'
const md = `Before.\n\n${T}\n\nAfter.`
const q = (where: string, question: string) => ({ where, question })

it('照原页改：只动那一格，换行跟着稿子的写法', () => {
  const one = q('0.075****<br>(0.021)', sayCell('0.075****<br>(0.021)', '0.075<sup>***</sup>; (0.021)'))
  expect(takeReading(md, one)).toBe(md.replace('0.075****', '0.075<sup>***</sup>'))
  expect(openQuestions(md, [one])).toEqual([one])
  expect(openQuestions(takeReading(md, one)!, [one])).toEqual([])
  expect(takeReading(md, q('12.5', sayEmpty('A', 'Rest')))).toBe(md.replace('|  | 12.5', '| Rest | 12.5'))
  // 整理阶段的：只说了格子里的一个数
  expect(takeReading(md.replace('0.054', 'about 0.054 pp'), q('about 0.054 pp', '稿子里是「0.054」，原页上是「0.045」，请对照原页确认'))).toContain('| about 0.045 pp |')
})
it('说不准就不给直接改：有两格一样、合并过、文字被截断、别的疑问', () => {
  expect(takeReading(md.replace('0.98', '0.054'), q('0.054', sayCell('0.054', '0.045')))).toBeNull()
  expect(takeReading(md.replace('0.98 |', '0.98 |\n<!-- table: merge=A2:A3 -->'), q('12.5', sayEmpty('A', 'Rest')))).toBeNull()
  expect(takeReading(md, q('0.054', sayCell('0.054', 'x'.repeat(80))))).toBeNull()
  expect(takeReading(md, q('After.', '这句是注释吗？'))).toBeNull()
})
it('已经改好的、只是写法不同的不再问；星号个数不同的要问，别的疑问照留', () => {
  const list = [q('9.99', sayCell('9.99', '9.98')), q('Low', sayCell('Low', '*Low*')), q('Low', sayEmpty('A', 'Outcome')), q('0.054', sayCell('0.054**', '0.054***')), q('不在了', '这句是注释吗？')]
  expect(openQuestions(md, list)).toEqual(list.slice(3))
  expect(readingOf(list[4])).toBeNull()
  expect(plainReading('**Average** ATT<br>*(months 0–24)* 0.1<sup>***</sup>')).toBe('Average ATT (months 0–24) 0.1***')
})
