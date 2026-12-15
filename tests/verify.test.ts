import { describe, expect, it } from 'vitest'
import { feedbackFor, verify } from '../src/main/verify'

const p1 = 'The sample was drawn from a large panel of users who posted messages during the protests, and we tracked each of them for thirty days after the first mobilization took place.'
const p2 = 'Activation times tell us the exact moment when users start emitting messages, and allow us to distinguish between activists leading the protests and those who reacted in later stages.'
const p3 = 'Sociologists have long analyzed networks as the main recruitment channels through which social movements grow, with historical examples that include the civil rights campaigns.'
const source = [p1, p2, p3].join('\n\n')

describe('verify', () => {
  it('合法的版式整理不算丢内容', () => {
    const cleaned = `${p1.replace('sample', '**sample**')}\n\n${p2}<sup>3</sup>\n\n[${p3.slice(0, 20)}](#block-1-0)${p3.slice(20)}`
    expect(verify(source, cleaned).ok).toBe(true)
  })
  it('网址换了写法、邮箱来自元数据：不算缺词也不算新增', () => {
    const src = `${p1}\n\nSee https://www.anthropic.com/news/economic-index and https://www.example.org/a/b/c for details of the data release and the methods used here.`
    const out = `${p1}\n\nSee <https://www.anthropic.com/news/economic-index> and <https://www.example.org/a/b/c> for details of the data release and the methods used here.\n\n> 邮箱：nidan@mail.sysu.edu.cn; liuxin@rmbs.ruc.edu.cn`
    expect(verify(src, out).ok).toBe(true)
  })
  it('整段被丢', () => {
    const v = verify(source, [p1, p3].join('\n\n'))
    expect(v.ok).toBe(false)
    expect(v.issues.map((i) => i.kind)).toContain('lost')
    expect(v.lost[0]).toContain('Activation times')
    expect(feedbackFor(v)).toContain('Activation times')
  })
  it('段落被缩写成概述', () => {
    const v = verify(source, [p1, 'Users start emitting messages at different times.', p3].join('\n\n'))
    expect(v.ok).toBe(false)
  })
  it('合并断段、图被移走不影响通过', () => {
    const a = 'The sample was drawn as shown in'
    const b = 'Figure 1 and continues here with more text about the panel of users and what they did during the protests of that month in Spain.'
    const src = `${a}\n\n![](x.jpg)\n\n**Figure 1.** Women over time.\n\n${b}`
    expect(verify(src, `${a} ${b}\n\n![](x.jpg)\n\n**Figure 1.** Women over time.`).ok).toBe(true)
  })
  it('图内 OCR 碎词被清掉不算丢', () => {
    const src = `${p1}\n\n![](f.jpg)\n\nPotency\n\nincreases in % women\n\nx\n\ny\n\n**Figure 1.** Distribution.`
    expect(verify(src, `${p1}\n\n![](f.jpg)\n\n**Figure 1.** Distribution.`).ok).toBe(true)
  })
  it('编造内容', () => {
    const invented = 'In summary, this remarkable study demonstrates conclusively that social media completely transforms political participation across every society and every historical period examined.'
    const v = verify(source, `${source}\n\n${invented}`)
    expect(v.issues.map((i) => i.kind)).toContain('added')
  })
  it('把上文又输出了一遍', () => {
    const v = verify(source, `${source}\n\n${source}`)
    expect(v.issues.map((i) => i.kind)).toContain('duplicated')
  })
  it('表格丢行', () => {
    const rows = (n: number) => ['| a | b |', '| --- | --- |', ...Array.from({ length: n }, (_, i) => `| ${i + 10} | ${i + 20} |`)].join('\n')
    expect(verify(rows(8), rows(8)).ok).toBe(true)
    expect(verify(rows(8), rows(3)).issues.map((i) => i.kind)).toContain('table')
  })
  it('丢数字', () => {
    const src = 'Results: 1234 users, 5678 messages, 9012 chains, 3456 hashtags, 7890 seeds, and 2468 spreaders were observed across all conditions in the study period overall.'
    const v = verify(src, 'Results: users, messages, chains, hashtags, seeds, and spreaders were observed across all conditions in the study period overall.')
    expect(v.issues.map((i) => i.kind)).toContain('numbers')
  })
  it('中文论文按字计', () => {
    const zh = '本文研究了社交网络中的动员机制，并发现早期参与者并不具有典型的网络位置，而信息的传播者则更靠近网络核心。'
    expect(verify(zh, zh).ok).toBe(true)
    expect(verify(zh + zh.replace('本文', '此外本文'), zh).ok).toBe(false)
  })
})
