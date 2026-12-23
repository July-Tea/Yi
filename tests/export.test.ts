import { describe, expect, it } from 'vitest'
import type { PairRow } from '../src/shared/types'
import { absolutePaths, relativePaths, exportName, missingCount, relinkImages, translatedMarkdown } from '../src/shared/export'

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

describe('复制时的图片路径', () => {
  const folder = '/Users/me/Yi 文档库/1_a'
  it('图片、链接和 HTML 图片写成完整路径，贴回来又换成原样', () => {
    const text = '见 ![图 1](assets/a.png "题") 和 [附件](./assets/b%20c.pdf)\n\n<img src="assets/d.png" width="80">\n\n![网](https://x.org/assets/e.png) `assets/f.png`'
    const out = absolutePaths(text, folder)
    expect(out).toBe(`见 ![图 1](<${folder}/assets/a.png> "题") 和 [附件](<${folder}/assets/b c.pdf>)\n\n<img src="${folder}/assets/d.png" width="80">\n\n![网](https://x.org/assets/e.png) \`assets/f.png\``)
    expect(relativePaths(out, folder)).toBe(text.replace('./', ''))
    expect(absolutePaths('![](assets/a.png)', '/lib/a')).toBe('![](/lib/a/assets/a.png)')
    expect(absolutePaths('![](<assets/a.png>)', '/lib/a')).toBe('![](/lib/a/assets/a.png)')
  })
  it('别篇的路径不动', () => expect(relativePaths('![](/other/assets/a.png)', folder)).toBe('![](/other/assets/a.png)'))
})
