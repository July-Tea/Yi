import { describe, expect, it } from 'vitest'
import { stitch } from '../src/main/stitch'

describe('stitch', () => {
  it('图把一个句子切成两半：接上，图紧跟其后', () => {
    const md = 'The sample was drawn as shown in the\n\n![](a.jpg)\n\n**Figure 1.** Women over time.\n\nand continues here with more text.\n\n# Next'
    const r = stitch(md)
    expect(r.merged).toBe(1)
    expect(r.markdown).toBe('The sample was drawn as shown in the and continues here with more text.\n\n![](a.jpg)\n\n**Figure 1.** Women over time.\n\n# Next\n')
  })
  it('分栏切断（无图）也接上，并处理行尾连字符', () => {
    const r = stitch('Users were exposed to multiple stimuli from differ-\n\nent sources at once, which boosts it.')
    expect(r.merged).toBe(1)
    expect(r.markdown).toContain('different sources')
  })
  it('前一段已收尾：不合并', () => {
    const md = 'This paragraph ends properly with a full stop.\n\n![](a.jpg)\n\nand this one starts lowercase for some reason.'
    expect(stitch(md).merged).toBe(0)
  })
  it('后一段大写开头：不合并', () => {
    const md = 'This paragraph has no ending punctuation at all here\n\n![](a.jpg)\n\nA new paragraph starts here.'
    expect(stitch(md).merged).toBe(0)
  })
  it('标题、列表、引用元信息不参与', () => {
    const md = '# A title without ending punctuation but long enough to count\n\nand text.\n\n> DOI: 10.1/x and more info here as a line\n\nlowercase start.'
    expect(stitch(md).merged).toBe(0)
  })
  it('中间隔着标题：不合并', () => {
    const md = 'A paragraph that is cut off right here without punctuation\n\n## Methods\n\nand continues.'
    expect(stitch(md).merged).toBe(0)
  })
  it('同一段被切两次', () => {
    const md = 'First part of a sentence that has been cut by\n\n![](a.jpg)\n\nsecond part that is also cut by\n\n![](b.jpg)\n\nthird part that finally ends.'
    const r = stitch(md)
    expect(r.merged).toBe(2)
    expect(r.markdown.startsWith('First part of a sentence that has been cut by second part that is also cut by third part that finally ends.')).toBe(true)
  })
})
