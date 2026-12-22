import { describe, expect, it } from 'vitest'
import type { PairRow } from '../src/shared/types'
import { exportName, missingCount, relinkImages, translatedMarkdown } from '../src/shared/export'

const row = (source: string, translation: string | null, more: Partial<PairRow> = {}): PairRow => ({ index: 0, source, translation, status: translation === null ? 'pending' : 'done', verbatim: false, ...more })
const rows = [row('# Title', '# 标题'), row('$$x$$', '$$x$$', { verbatim: true }), row('Body[^1].', '正文[^1]。'), row('Later.', null), row('Old.', '旧的。', { status: 'stale' }), row('[^1]: Note.\nMore.', '[^1]: 注释。\n续。')]

describe('导出 Markdown', () => {
  it('译文：没译的用原文顶上，过时的译文照用', () => expect(translatedMarkdown(rows)).toBe('# 标题\n\n$$x$$\n\n正文[^1]。\n\nLater.\n\n旧的。\n\n[^1]: 注释。\n续。\n'))
  it('没译的段数：公式、确认保留英文的不算', () => {
    expect(missingCount(rows)).toBe(1)
    expect(missingCount([row('Smith, J.', 'Smith, J.', { kept: true })])).toBe(0)
  })
  it('图片：改指新文件夹、去重、特殊字符转义；网络图片和正文里的字样不动', () => {
    const r = relinkImages('![a](assets/a.png) ![a](./assets/a.png)\n<img alt="x" src="assets/b%20c.png">\n![n](https://x.com/assets/n.png) 见 assets/z.png', '我的 (1).assets')
    expect(r.text).toBe('![a](我的%20%281%29.assets/a.png) ![a](我的%20%281%29.assets/a.png)\n<img alt="x" src="我的%20%281%29.assets/b%20c.png">\n![n](https://x.com/assets/n.png) 见 assets/z.png')
    expect(r.images).toEqual(['a.png', 'b c.png'])
  })
  it('文件名：去掉不能用的字符', () => {
    expect(exportName('A/B: C?', 'translated')).toBe('A B C（译文）')
    expect(exportName('  ', 'source')).toBe('未命名')
  })
})
