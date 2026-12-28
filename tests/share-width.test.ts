import { expect, it } from 'vitest'
import { FLOOR, share } from '../src/shared/share-width'

const want = { side: 280, dock: 640 }
const doc = (total: number, w = want, dock = FLOOR.dock) => { const s = share(total, w, dock); return total - s.side - s.dock }

it('放得下时按用户拖的宽度', () => expect(share(1600, want)).toEqual(want))
it('放不下时各栏都留着，谁也不低于最窄', () => {
  for (const least of [FLOOR.dock, FLOOR.dock * 2]) for (let total = 900; total <= 1600; total += 7) {
    const s = share(total, want, least)
    expect(s.side).toBeGreaterThanOrEqual(FLOOR.side)
    expect(s.dock).toBeGreaterThanOrEqual(least)
    expect(s.side).toBeLessThanOrEqual(want.side)
    expect(s.dock).toBeLessThanOrEqual(want.dock)
    expect(doc(total, want, least)).toBeGreaterThanOrEqual(FLOOR.doc)
  }
})
it('收起的栏不占地方，侧边栏最后才让', () => {
  expect(share(900, { ...want, side: 0 }).side).toBe(0)
  expect(share(1200, want).side).toBe(280)
  expect(share(900, want, FLOOR.dock * 2).side).toBeLessThan(280)
})
