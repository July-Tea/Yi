import { describe, expect, it } from 'vitest'
import { buildRows, hashOf, toRecord, validateTranslation } from '../src/main/pairing'

const src = '# Title\n\nFirst paragraph.\n\n```py\nx=1\n```\n\nSecond $a+b$ paragraph.'

describe('配对', () => {
  it('无记录时：代码块原样保留，其余待翻译', () => {
    const rows = buildRows(src, null)
    expect(rows.map((r) => r.status)).toEqual(['pending', 'pending', 'done', 'pending'])
    expect(rows[2].verbatim).toBe(true)
  })
  it('原文插入新段落后，旧译文按哈希跨位置对上', () => {
    const rows = buildRows(src, null)
    rows[3] = { ...rows[3], status: 'done', translation: '第二段 $a+b$' }
    const record = toRecord(rows, '简体中文', 'm')
    const edited = src.replace('First paragraph.', 'Inserted.\n\nFirst paragraph.')
    const next = buildRows(edited, record)
    expect(next.find((r) => r.source.startsWith('Second'))?.translation).toBe('第二段 $a+b$')
    expect(next.find((r) => r.source === 'Inserted.')?.status).toBe('pending')
  })
  it('同位置原文被修改 → stale 并保留旧译文', () => {
    const rows = buildRows(src, null)
    rows[1] = { ...rows[1], status: 'done', translation: '第一段' }
    const next = buildRows(src.replace('First paragraph.', 'First paragraph, changed.'), toRecord(rows, 'x', 'm'))
    expect(next[1]).toMatchObject({ status: 'stale', translation: '第一段' })
    expect(hashOf('a')).toHaveLength(16)
  })
})

describe('校验', () => {
  it('通过', () => expect(validateTranslation('## H $x$ [a](https://e.com)', '## 标题 $x$ [甲](https://e.com)')).toBeNull())
  it('公式被改', () => expect(validateTranslation('see $x^2$', '见 $x^3$')).toBe('公式被改动'))
  it('标题级别被改', () => expect(validateTranslation('## H', '# 标题')).toBe('标题级别被改动'))
  it('图片路径被改', () => expect(validateTranslation('![a](assets/1.png)', '![a](1.png)')).toBe('图片路径被改动'))
  it('空译文', () => expect(validateTranslation('x', '  ')).toBe('译文为空'))
})
