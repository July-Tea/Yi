import { expect, it } from 'vitest'
import { FLOOR, share } from '../src/shared/share-width'

const want = { side: 280, chat: 352, note: 460 }
const doc = (total: number, w = want) => { const s = share(total, w); return total - s.side - s.chat - s.note }

it('放得下时按用户拖的宽度', () => expect(share(1600, want)).toEqual(want))
it('放不下时四栏都留着，谁也不低于最窄', () => {
  for (let total = 900; total <= 1600; total += 7) {
    const s = share(total, want)
    for (const c of ['side', 'chat', 'note'] as const) { expect(s[c]).toBeGreaterThanOrEqual(FLOOR[c]); expect(s[c]).toBeLessThanOrEqual(want[c]) }
    expect(doc(total)).toBeGreaterThanOrEqual(FLOOR.doc)
  }
})
it('收起的栏不占地方，侧边栏最后才让', () => {
  expect(share(900, { ...want, side: 0 }).side).toBe(0)
  expect(share(1200, want).side).toBe(280)
  expect(share(900, want).side).toBeLessThan(280)
})
