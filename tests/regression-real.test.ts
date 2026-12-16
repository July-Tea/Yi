/** 用之前真实文档里出现过的问题做回归：文首重复、联系方式、脚注夹在正文中间、图和图注被拆开。 */
import { describe, expect, it } from 'vitest'
import { CONTENT_PROMPT } from '../src/main/prompt'
import { formatProblems, gate, quoteRuns } from '../src/main/agent/check'
import { feedbackFor, verify } from '../src/main/verify'

const abs = 'We explore the use of online job postings as an innovative complementary source of labour demand statistics and examine skills extraction methods.'

// TR-19：封面页 + 扉页，标题、引用块、摘要、关键词各出现两次，还夹着邮箱。
const tr19Front = `# The Use of Online Job Sites for Measuring Skills and Labour Market Trends: A Review

> 作者：Oleksii Romanko and Mary O'Mahony
> ESCoE Technical Report TR-19
> May 2022
> ISSN 2515-4664

# The Use of Online Job Sites for Measuring Skills and Labour Market Trends: A Review

> 作者：Oleksii Romanko and Mary O'Mahony
> ESCoE Technical Report No. 2022-19

# Abstract

${abs}

# Keywords

labour demand, skills demand, web scraping

> JEL classification: J23, J24, J31
> 单位：King's College London

Oleksii.romanko@kcl.ac.uk

# The use of online job sites for measuring skills and labour market trends: A review

> ESCoE Technical report
> May 2022

# Abstract

${abs}

# Keywords

labour demand, skills demand, web scraping`
const tr19Doc = `${tr19Front}\n\n# 1. Introduction\n\nIn the current situation of the pandemic, economic and policy decisions are often made quickly.`
const tr19Good = `# The Use of Online Job Sites for Measuring Skills and Labour Market Trends: A Review

> 作者：Oleksii Romanko and Mary O'Mahony
> 单位：King's College London
> ESCoE Technical Report TR-19
> May 2022
> ISSN 2515-4664
> JEL classification: J23, J24, J31

# Abstract

${abs}

# Keywords

labour demand, skills demand, web scraping`

describe('真实例：TR-19 文首', () => {
  const good = `${tr19Good}\n\n# 1. Introduction\n\nIn the current situation of the pandemic, economic and policy decisions are often made quickly.`
  it('现状过不了格式检查：多个引用块、摘要重复、有邮箱', () => {
    const list = formatProblems(tr19Doc, tr19Doc).join('；')
    expect(quoteRuns(tr19Front)).toBeGreaterThan(1)
    expect(list).toMatch(/引用块/)
    expect(list).toMatch(/摘要出现多次/)
    expect(list).toMatch(/邮箱/)
  })
  it('合并成一份后通过格式检查与护栏', () => {
    expect(formatProblems(good, tr19Doc)).toEqual([])
    expect(gate(tr19Doc, good, tr19Doc)).toEqual([])
  })
  it('合并时弄丢摘要会被护栏拦下', () => {
    expect(gate(tr19Doc, good.replace(abs, 'We explore.'), tr19Doc).join()).toMatch(/丢了/)
  })
})

// 1-s2：通讯作者与邮箱
describe('真实例：通讯作者与邮箱', () => {
  const body = Array.from({ length: 12 }, (_, i) => `Study ${i} tracked users who posted messages during the protests for thirty days afterwards.`).join('\n\n')
  const src = `${body}\n\n\\* Corresponding author.\n\n*E-mail addresses:* nidan@mail.sysu.edu.cn (D. Ni), liuxin@rmbs.ruc.edu.cn (X. Liu), zhengxm@sem.tsinghua.edu.cn (X. Zheng).`
  it('删掉联系方式不算丢内容', () => expect(verify(src, body).ok).toBe(true))
  it('清洗提示词要求删除联系方式', () => {
    expect(CONTENT_PROMPT).toMatch(/Corresponding author/)
    expect(CONTENT_PROMPT).toMatch(/一律删除/)
    expect(CONTENT_PROMPT).not.toMatch(/邮箱：原始邮箱/)
  })
})

// Lu：页底注释夹在正文里
describe('真实例：Lu 的页底注释', () => {
  const fill = Array.from({ length: 6 }, (_, i) => `Ordinary paragraph ${i} describing the measure and the sample in enough words to count.`).join('\n\n')
  const src = `Issue packaging refers to persuading others to adopt their point of view.<sup>1</sup> In considering packaging we proceed.\n\n${fill}\n\n<sup>1</sup> Although the framework has not been previously applied to the creativity domain, considerable work exists.\n\nMore body text follows here after the note with sufficient length.`
  it('页底注释被当成正文段落、角标丢了：被抓到并给出修改指示', () => {
    const wrong = `Issue packaging refers to persuading others to adopt their point of view. In considering packaging we proceed.\n\n${fill}\n\n1 Although the framework has not been previously applied to the creativity domain, considerable work exists.\n\nMore body text follows here after the note with sufficient length.`
    const v = verify(src, wrong)
    expect(v.ok).toBe(false)
    expect(v.footnotes).toEqual(['1'])
    expect(feedbackFor(v)).toContain('[^N]')
  })
  it('写成 Markdown 脚注：通过', () => {
    const right = `Issue packaging refers to persuading others to adopt their point of view.[^1] In considering packaging we proceed.\n\n${fill}\n\n[^1]: Although the framework has not been previously applied to the creativity domain, considerable work exists.\n\nMore body text follows here after the note with sufficient length.`
    expect(verify(src, right).footnotes).toEqual([])
  })
  it('作者单位的上标不算脚注', () => {
    const aff = `<sup>a</sup> School of Business\n\n<sup>1</sup> Renmin University\n\n${fill}`
    expect(verify(aff, fill).footnotes).toEqual([])
  })
  it('提示词要求写成 Markdown 脚注', () => expect(CONTENT_PROMPT).toMatch(/\[\^5\]: /))
})

// Lu：图在图注与下一块之间被丢
describe('真实例：Lu 的 Figure 1 与附录图', () => {
  const para = 'Employees creative ideas often do not receive positive assessments from managers and therefore are lost.'
  const src = `# Title\n\n${para}\n\n> **FIGURE 1**\n> **Conceptual Model**\n\n![](assets/163688_img.jpg)\n\nNext paragraph that introduces the hypotheses of the study in several words.`
  const lost = src.replace('![](assets/163688_img.jpg)\n\n', '')
  it('终审能看到缺图，补回后通过', () => {
    expect(formatProblems(lost, src).join()).toContain('![](assets/163688_img.jpg)')
    expect(gate(lost, src, src)).toEqual([])
    expect(formatProblems(src, src)).toEqual([])
  })
  it('删图会被护栏拦下', () => expect(gate(src, lost, src).join()).toMatch(/图片被删掉/))
})
