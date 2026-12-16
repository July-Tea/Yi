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

describe('verify：带图注的图片', () => {
  const para = 'The conceptual model is shown in the figure below and it summarises the relationships among the studied variables in detail.'
  const fill = Array.from({ length: 6 }, () => 'Another ordinary body paragraph that is long enough to count as text here.').join('\n\n')
  const src = `${para}\n\n**FIGURE 1**\n\n![](assets/a_img.jpg)\n\nConceptual Model\n\n${fill}\n\n![](assets/logo_img.jpg)`
  it('图注附近的图缺失会被抓到，远处的 logo 不算', () => {
    const v = verify(src, `${para}\n\n**FIGURE 1** Conceptual Model\n\n${fill}`)
    expect(v.issues.map((i) => i.kind)).toContain('image')
    expect(v.images).toEqual(['assets/a_img.jpg'])
    expect(feedbackFor(v)).toContain('![](assets/a_img.jpg)')
  })
  it('图还在就通过', () => {
    const v = verify(src, `${para}\n\n![](assets/a_img.jpg)\n\n**FIGURE 1** Conceptual Model\n\n${fill}`)
    expect(v.issues.map((i) => i.kind)).not.toContain('image')
  })
})

describe('verify：联系方式可以删除', () => {
  it('通讯作者与邮箱段落被删掉不算丢内容', () => {
    const one = 'The sample was drawn from a large panel of users who posted messages during the protests, and we tracked each of them for thirty days afterwards.'
    const body = Array.from({ length: 12 }, (_, i) => one.replace('sample', 'sample number' + i)).join('\n\n')
    const src = `${body}\n\n\\* Corresponding author. E-mail addresses: nidan@mail.sysu.edu.cn (D. Ni), liuxin@rmbs.ruc.edu.cn (X. Liu), and a few more words here.`
    expect(verify(src, body).ok).toBe(true)
  })
})

describe('verify：脚注', () => {
  const fill = Array.from({ length: 8 }, (_, i) => `Ordinary body paragraph number ${i} that is long enough to count as text for the check here.`).join('\n\n')
  const src = `We pointed to prior work.<sup>5</sup> Then we continued with more words after it.\n\n${fill}\n\n<sup>5</sup> Although we rigorously coached the actor in keeping his voice constant.`
  it('角标或注释缺少就被抓到', () => {
    const v = verify(src, `We pointed to prior work. Then we continued with more words after it.\n\n${fill}\n\nAlthough we rigorously coached the actor in keeping his voice constant.`)
    expect(v.footnotes).toEqual(['5'])
    expect(feedbackFor(v)).toContain('[^N]')
  })
  it('写成 Markdown 脚注就通过', () => {
    const v = verify(src, `We pointed to prior work.[^5] Then we continued with more words after it.\n\n${fill}\n\n[^5]: Although we rigorously coached the actor in keeping his voice constant.`)
    expect(v.footnotes).toEqual([])
  })
})
