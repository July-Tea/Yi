import { describe, expect, it } from 'vitest'
import { wordDiff } from '@shared/diff'

const show = (a: string, b: string) => wordDiff(a, b).map((s) => (s.kind === 'del' ? `-{${s.text}}` : s.kind === 'add' ? `+{${s.text}}` : s.text)).join('')
describe('一段话里改了哪几个词', () => {
  it('英文按词、中文按字，几处分开标', () => {
    expect(show('more space-efficent in practice', 'more space-efficient in practice')).toBe('more -{space-efficent}+{space-efficient} in practice')
    expect(show('the cat sat on the mat today', 'a cat sat on the rug today')).toBe('-{the}+{a} cat sat on the -{mat}+{rug} today')
    expect(show('需求在下降', '需求在上升')).toBe('需求在-{下降}+{上升}')
  })
  it('公式算一个词；挨着的改动并成一处', () => {
    expect(show('除以 $d_k$ 以后', '除以 $\\sqrt{d_k}$ 以后')).toBe('除以 -{$d_k$}+{$\\sqrt{d_k}$} 以后')
    expect(show('one two three', 'uno dos three')).toBe('-{one two}+{uno dos} three')
  })
  it('拼回去一字不差', () => {
    const [a, b] = ['We drop firms, with **missing** revenue. 共 12 家。', 'We dropped all firms with missing revenue; 共 15 家，已核对。']
    const steps = wordDiff(a, b)
    expect(steps.filter((s) => s.kind !== 'add').map((s) => s.text).join('')).toBe(a)
    expect(steps.filter((s) => s.kind !== 'del').map((s) => s.text).join('')).toBe(b)
    expect(wordDiff(a, a)).toEqual([{ kind: 'same', text: a }])
  })
})
