import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { groupFigures, splitParagraphs } from '../src/main/cleaner'
import { cleanExtractionMarkup, finalizeLayout, localizeImageLinks, organizeMarkdown } from '../src/main/markup'

// gold.json 由原 Python 实现在同一份 sample.md 上生成，TS 移植必须逐字一致。
const src = readFileSync(new URL('./fixtures/sample.md', import.meta.url), 'utf8')
const gold = JSON.parse(readFileSync(new URL('./fixtures/gold.json', import.meta.url), 'utf8'))

describe('与原 Python 实现逐字一致', () => {
  it('cleanExtractionMarkup', () => expect(cleanExtractionMarkup(src)).toBe(gold.clean))
  it('finalizeLayout', () => expect(finalizeLayout(src, src)).toBe(gold.finalize))
  it('splitParagraphs', () => expect(splitParagraphs(src)).toEqual(gold.split))
  it('groupFigures', () => expect(groupFigures(splitParagraphs(src))).toEqual(gold.group))
  it('localizeImageLinks', () =>
    expect(localizeImageLinks(src, ['_page_1_Figure_1.jpeg', '_page_1_Figure_1.jpeg.x'])).toBe(gold.localize))
  it('organizeMarkdown', () => expect(organizeMarkdown(src + '  \r\n')).toBe(gold.organize))
})

describe('脚注定义', () => {
  it('同一行后面的锚点链接不会吞掉开头的 [', () => {
    const t = '[^5]: Although we coached the actor [see](#block-12) and more.'
    expect(cleanExtractionMarkup(t)).toMatch(/^\[\^5\]: Although/)
  })
})
