import { describe, expect, it } from 'vitest'
import { reviewOutline } from '../src/main/outline'
import type { Llm } from '../src/main/llm'

const fake = (reply: string) => ({ chat: async () => reply }) as unknown as Llm
const md = '# Title\n\n# 4. Study 1\n\n### 4.1. Sample\n\n## *5.1. Sample*\n\ntext'

describe('reviewOutline', () => {
  it('按模型给出的修正调整层级并去掉强调符号', async () => {
    const r = await reviewOutline(fake('```json\n{"fixes":[{"i":2,"level":2,"text":"4.1. Sample"},{"i":3,"level":2,"text":"5.1. Sample"}]}\n```'), md)
    expect(r.markdown).toBe('# Title\n\n# 4. Study 1\n\n## 4.1. Sample\n\n## 5.1. Sample\n\ntext')
    expect(r.fixed).toBe(2)
  })
  it('护栏：改字、越界序号、非法级别都被忽略；出错则原样返回', async () => {
    const r = await reviewOutline(fake('{"fixes":[{"i":1,"level":2,"text":"4. Totally different"},{"i":9,"level":2},{"i":2,"level":9}]}'), md)
    expect(r.markdown).toBe(md.replace('# 4. Study 1', '## 4. Study 1'))
    expect(r.fixed).toBe(1)
    const bad = await reviewOutline(fake('not json'), md)
    expect(bad).toEqual({ markdown: md, fixed: 0 })
  })
  it('删除空的重复标题；有内容的、上级标题、没有同名的都不删', async () => {
    const doc = '# T\n\n# Abstract\n\nreal abstract text\n\n# Keywords\n\nk\n\n# Abstract\n\n# Keywords\n\n# 1. Intro\n\n## Parent\n\n### Child\n\nx'
    // 序号：0 T，1 Abstract(有内容)，2 Keywords(有内容)，3 Abstract(空)，4 Keywords(空)，5 Intro(空,无同名)，6 Parent(空,后接子标题)，7 Child
    const r = await reviewOutline(fake('{"fixes":[{"i":1,"delete":true},{"i":3,"delete":true},{"i":4,"delete":true},{"i":5,"delete":true},{"i":6,"delete":true}]}'), doc)
    expect(r.fixed).toBe(2)
    expect(r.markdown).toBe('# T\n\n# Abstract\n\nreal abstract text\n\n# Keywords\n\nk\n\n# 1. Intro\n\n## Parent\n\n### Child\n\nx')
  })
})
