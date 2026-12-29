import { describe, expect, it } from 'vitest'
import type { Handed, StoredChatMessage } from '../src/shared/types'
import { handoverTool, otherChatTool } from '../src/main/agent/chat-tools'
import { grow, type LiveReply } from '../src/shared/live'

const run = async (tool: { execute: (...a: never[]) => Promise<unknown> }, params: unknown) =>
  ((await (tool.execute as unknown as (id: string, p: unknown) => Promise<{ content: { text: string }[] }>)('1', params)).content[0].text)

describe('交给修改', () => {
  const setup = (why = '') => {
    const handed: Pick<Handed, 'request' | 'quote' | 'images'>[] = []
    return { handed, tool: handoverTool({ blocked: () => why, hand: (h) => handed.push(h) }) }
  }
  it('交出去的是去掉空白的要求和原文', async () => {
    const { handed, tool } = setup()
    expect(await run(tool, { request: ' 接上断开的一段 ', quote: ' before and after ' })).toContain('已交给')
    expect(handed).toEqual([{ request: '接上断开的一段', quote: 'before and after', images: undefined }])
  })
  it('动图片的等用户点头', async () => {
    const { handed, tool } = setup()
    expect(await run(tool, { request: '裁掉白边', images: true })).toContain('等用户点「开始」')
    expect(handed[0].images).toBe(true)
  })
  it('没写要求、眼下改不了，都不交', async () => {
    const empty = setup()
    expect(await run(empty.tool, { request: '  ' })).toContain('没有交')
    const busy = setup('正在翻译')
    expect(await run(busy.tool, { request: '改标题' })).toBe('正在翻译')
    expect([...empty.handed, ...busy.handed]).toEqual([])
  })
  it('一轮里交的事都记在那条回答上', () => {
    const add = (m: LiveReply, id: string) => grow(m, { id: 'd', mode: 'ask', type: 'handed', handed: { id, request: id, said: '' } })
    expect(add(add({}, 'a'), 'b').handed?.map((h) => h.id)).toEqual(['a', 'b'])
  })
})

describe('看另一边的对话', () => {
  const chat: StoredChatMessage[] = [{ role: 'user', text: '统一图注', quote: 'Fig 1' }, { role: 'agent', text: '改好了', proposal: { state: 'discarded' } }]
  it('带上选中的内容和改动的下场', async () => {
    const said = await run(otherChatTool('ask', async () => chat), {})
    expect(said).toContain('（选中的内容：Fig 1）统一图注')
    expect(said).toContain('改好了（改动已放弃）')
  })
  it('没聊过就说没有；太长只留最近的', async () => {
    expect(await run(otherChatTool('edit', async () => []), {})).toContain('还没有对话')
    const long = await run(otherChatTool('edit', async () => Array.from({ length: 60 }, (_, i): StoredChatMessage => ({ role: 'user', text: `第${i}句` + '啊'.repeat(900) }))), {})
    expect(long.length).toBeLessThan(12_200)
    expect(long).toContain('第59句')
    expect(long).not.toContain('第0句')
  })
})
