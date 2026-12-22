import { describe, expect, it } from 'vitest'
import { modelError, reasonOf } from '../src/main/reason'

describe('出错原因', () => {
  it('取出服务商说的那句话，保留状态码', () => {
    expect(reasonOf('402 Insufficient Balance')).toBe('402 Insufficient Balance')
    expect(reasonOf('400: {"error":{"message":"Model Not Exist","type":"invalid"}}')).toBe('400 Model Not Exist')
    expect(reasonOf('429 {"detail":[{"msg":"slow down"}]}')).toBe('429 slow down')
    expect(reasonOf('bad {not json} here')).toBe('bad {not json} here')
  })
  it('网关的 HTML 页只留标题', () => {
    expect(reasonOf('502 <html><head><title>502 Bad Gateway</title></head><body>x</body></html>')).toBe('502 Bad Gateway')
  })
  it('连不上时带上底层原因', () => {
    expect(reasonOf(new Error('Connection error.', { cause: new Error('fetch failed', { cause: { code: 'ECONNREFUSED' } }) }))).toBe('Connection error.（fetch failed）（ECONNREFUSED）')
  })
  it('密钥不露出来，太长截短，空的也有话说', () => {
    expect(modelError('401 Incorrect API key provided: sk-abcdefgh12345678')).toBe('模型接口出错：401 Incorrect API key provided: sk-***')
    expect(reasonOf('x'.repeat(900)).length).toBe(401)
    expect(reasonOf('')).toBe('没有返回原因')
  })
})
