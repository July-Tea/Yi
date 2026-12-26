import { describe, expect, it } from 'vitest'
import { copyNoteMarks, footnotesLast, halfColons, isFootnoteBlock, renderableFragment } from '../src/shared/footnotes'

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
  it('全角冒号也认；换成半角时一个字换一个字，代码里的不动', () => {
    expect(isFootnoteBlock('[^16]：在美国')).toBe(true)
    expect(renderableFragment('[^16]：在美国')).toBe('<sup>16</sup> 在美国')
    const t = '正文[^1]：后面\n\n[^1]：注\n\n```\n[^1]：码\n```\n\n[^2]：注'
    expect(halfColons(t)).toBe('正文[^1]：后面\n\n[^1]:注\n\n```\n[^1]：码\n```\n\n[^2]:注')
  })
  it('译文的注释记号照原文写', () => {
    expect(copyNoteMarks('[^16]: In the U.S.', '[^16]：在美国')).toBe('[^16]: 在美国')
    expect(copyNoteMarks('[^16]: In the U.S.', '[^16] 在美国')).toBe('[^16]: 在美国')
    expect(copyNoteMarks('[^1]: a\n[^2]: b', '[^1]: 甲\n[^2]：乙')).toBe('[^1]: 甲\n[^2]: 乙')
    expect(copyNoteMarks('[^1]: a', '[^1]:甲，见 [^2]：')).toBe('[^1]:甲，见 [^2]：')
    expect(copyNoteMarks('A claim.[^1]', '论断[^1]：')).toBe('论断[^1]：')
  })
  it('注释排到文末', () => {
    expect(footnotesLast(['a', '[^1]: n', 'b'], (x) => x)).toEqual(['a', 'b', '[^1]: n'])
  })
})
