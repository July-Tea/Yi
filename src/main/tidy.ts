/** 收尾整理：只做不可能出错的事——连续重复的标题、连续重复的图片合并为一个。 */
import { splitParagraphs } from '@shared/paragraphs'

const SYMBOLS: Record<string, string> = {
  times: '×', pm: '±', geq: '≥', ge: '≥', leq: '≤', le: '≤', neq: '≠', approx: '≈',
  alpha: 'α', beta: 'β', gamma: 'γ', delta: 'δ', chi: 'χ', eta: 'η', rho: 'ρ', sigma: 'σ', mu: 'μ', lambda: 'λ', omega: 'ω', theta: 'θ'
}

/**
 * 单个符号的行内公式（$\times$）与被转义的普通括号（\(Smith, 2019\)）改成纯文本：
 * 渲染结果一致，还能避免翻译时模型改写分隔符而被「公式被改动」拦下。
 */
export function simplifyInline(text: string): string {
  return text
    .replace(/(?<![\\$])\$([^$\n]{1,40}?)\$(?!\$)/g, (m, body: string) => {
      // 只含字母、数字、常见符号与 \希腊字母 的统计量表达式，才转纯文本。
      if (!/[=<>]|\\[a-z]+/.test(body)) return m // 纯数学表达式（x^2）不动，只转统计量写法（p < .05、\\alpha = .9）
      if (!/^[A-Za-z0-9\\ .,=<>()+\-−±%/^]*$/.test(body) || /\^(?![23](?![0-9]))/.test(body)) return m
      let unknown = false
      let out = body
        .replace(/\\([a-z]+)/g, (_x, name: string) => {
          if (SYMBOLS[name]) return SYMBOLS[name]
          unknown = true
          return _x
        })
        .replace(/\^2/g, '²')
        .replace(/\^3/g, '³')
      if (unknown) return m
      out = out.replace(/(?<![A-Za-z\\*])([A-Za-z])(?![A-Za-z*])/g, '*$1*')
      return out.trim()
    })
    .replace(/\\\(([^\n\\^_={}$]*?)\\\)/g, '($1)')
}

const norm = (s: string) => s.replace(/[*_`\s]+/g, ' ').trim().toLowerCase()

export function tidy(markdown: string): { markdown: string; removed: number } {
  const blocks = splitParagraphs(markdown)
  const out: string[] = []
  let removed = 0
  for (const b of blocks) {
    const prev = out[out.length - 1]
    const heading = /^#{1,6}\s+(.+)$/.exec(b)
    const prevHeading = prev ? /^#{1,6}\s+(.+)$/.exec(prev) : null
    if (prev && heading && prevHeading && norm(heading[1]) === norm(prevHeading[1])) {
      removed++
      continue
    }
    if (prev && /^!\[[^\]]*\]\([^)]*\)$/.test(b.trim()) && b.trim() === prev.trim()) {
      removed++
      continue
    }
    out.push(/^\s*(?:```|~~~)/.test(b) ? b : simplifyInline(b))
  }
  return { markdown: out.join('\n\n') + '\n', removed }
}
