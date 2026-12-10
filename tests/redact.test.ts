import { describe, expect, it } from 'vitest'
import { registerSecrets, scrub, summarize } from '../src/main/redact'

describe('日志脱敏', () => {
  it('已登记的密钥与常见格式都被遮蔽', () => {
    registerSecrets('my-very-secret-key')
    const out = scrub('key=my-very-secret-key Authorization: Bearer abc.def-123 x-api-key: zzz999 sk-abcdefgh12345')
    expect(out).not.toMatch(/my-very-secret-key|abc\.def-123|zzz999|abcdefgh12345/)
    expect(out).toContain('***')
  })
  it('过短的值不登记，避免误伤普通文本', () => {
    registerSecrets('abc')
    expect(scrub('abc stays')).toBe('abc stays')
  })
  it('摘要：长字符串只记长度', () => {
    expect(summarize({ text: 'x'.repeat(500), n: 1 })).toEqual({ text: '<500 chars>', n: 1 })
    expect(summarize(Array(20).fill(0))).toBe('<array 20>')
  })
})
