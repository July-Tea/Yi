import { describe, expect, it } from 'vitest'
import { footnotesLast, isFootnoteBlock, renderableFragment } from '../src/shared/footnotes'

describe('按段渲染的脚注', () => {
  it('认出两种注释段', () => {
    expect(isFootnoteBlock('[^5]: Although we rigorously coached the actor.')).toBe(true)
    expect(isFootnoteBlock('<sup>3</sup> A pilot study using a separate sample.')).toBe(true)
    expect(isFootnoteBlock('A claim.<sup>3</sup> More text.')).toBe(false)
    expect(isFootnoteBlock('<sup>a</sup> School of Business')).toBe(false)
    expect(isFootnoteBlock('3 participants were excluded.')).toBe(false)
  })
  it('角标和注释改写成上标，代码里的不动', () => {
    expect(renderableFragment('A claim.[^5] See `[^5]`.')).toBe('A claim.<sup data-footnote="5">5</sup> See `[^5]`.')
    expect(renderableFragment('[^5]: Note text.')).toBe('<sup>5</sup> Note text.')
  })
  it('注释排到文末', () => {
    expect(footnotesLast(['a', '[^1]: n', 'b'], (x) => x)).toEqual(['a', 'b', '[^1]: n'])
  })
})
