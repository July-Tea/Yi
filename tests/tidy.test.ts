import { describe, expect, it } from 'vitest'
import { tidy } from '../src/main/tidy'

describe('tidy', () => {
  it('连续重复的标题只留一个', () => {
    const r = tidy('# Abstract\n\n# Abstract\n\nText here.\n\n## **Methods**\n\n## Methods\n\nMore.')
    expect(r.markdown).toBe('# Abstract\n\nText here.\n\n## **Methods**\n\nMore.\n')
    expect(r.removed).toBe(2)
  })
  it('连续重复的图片合并；不连续的同名标题、不同的图不动', () => {
    const r = tidy('![](a.jpg)\n\n![](a.jpg)\n\n![](b.jpg)\n\n# Notes\n\ntext\n\n# Notes\n\nmore')
    expect(r.removed).toBe(1)
    expect(r.markdown).toContain('![](b.jpg)')
    expect(r.markdown.match(/# Notes/g)).toHaveLength(2)
  })
  it('单符号公式与转义括号改成纯文本，真公式不动', () => {
    const r = tidy('a $\\times$ b \\(Gerstner & Day, 1997\\) 且 $p < .05$ 与 \\(x^2\\)')
    expect(r.markdown).toBe('a × b (Gerstner & Day, 1997) 且 *p* < .05 与 \\(x^2\\)\n')
  })
  it('统计量公式转纯文本，含上下标或未知命令的保留', () => {
    const r = tidy('$\\alpha = 0.95$，$n = 210$，$\\chi^2$，$F(3,195) = 1$，$\\frac{a}{b}$，$x_i$，价格 $5 和 $6')
    expect(r.markdown).toBe('α = 0.95，*n* = 210，χ²，*F*(3,195) = 1，$\\frac{a}{b}$，$x_i$，价格 $5 和 $6\n')
  })
  it('纯数学表达式不动', () => {
    expect(tidy('Hello $x^2$ and $a+b$.').markdown).toBe('Hello $x^2$ and $a+b$.\n')
  })
})
