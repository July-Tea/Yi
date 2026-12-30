import { expect, test } from 'vitest'
import { noticeOf } from '../src/main/agent/notice'
import { grow, type LiveReply } from '../src/shared/live'
import type { ChatActivity, ChatEvent } from '../src/shared/types'

test('做了一分钟以上的，做完才通知；自己按停的从不通知', () => {
  expect(noticeOf({ reply: '好' }, 'ask', 59_000)).toBeUndefined()
  expect(noticeOf({ reply: '好' }, 'ask', 60_000)).toEqual({ kind: 'notifyDone', body: '回答好了' })
  expect(noticeOf({ reply: '好', proposal: 'x' }, 'edit', 90_000)?.body).toBe('改好了，等你采纳')
  expect(noticeOf({ reply: '好', finished: { goal: true, tasks: 0 } }, 'edit', 90_000)?.body).toBe('任务做完了')
  expect(noticeOf({ reply: '', stopped: '已停止' }, 'edit', 90_000)).toBeUndefined()
  expect(noticeOf({ reply: '', stopped: '已停止', paused: 'you' }, 'edit', 90_000)).toBeUndefined()
})
test('等补充、出错的，多短都通知', () => {
  expect(noticeOf({ reply: '', stopped: '需要用户补充', paused: 'input' }, 'edit', 1000)?.kind).toBe('notifyAsk')
  expect(noticeOf({ reply: '', stopped: '模型接口出错：x' }, 'ask', 1000)).toEqual({ kind: 'notifyTrouble', body: '回答停下了：模型接口出错：x' })
})

const said = (status: ChatActivity['status']): ChatEvent => ({ id: 'd', mode: 'ask', type: 'activity', activity: { key: 'said-1', tool: 'said', label: '用表格', status, startedAt: 1 } })
const text = (delta: string): ChatEvent => ({ id: 'd', mode: 'ask', type: 'text', delta })
test('插的话等模型看到了才排进去，不把说到一半的句子劈开', () => {
  const m = [text('前半'), said('running'), text('后半'), said('succeeded'), text('表格')].reduce<LiveReply>(grow, {})
  expect(m.waiting).toEqual([])
  expect(m.parts?.map((p) => (p.type === 'text' ? p.text : p.steps[0].label))).toEqual(['前半后半', '用表格', '表格'])
})
test('没插进去的撤掉', () => {
  const m = [text('前半'), said('running'), said('failed')].reduce<LiveReply>(grow, {})
  expect(m).toEqual({ waiting: [], parts: [{ type: 'text', text: '前半' }] })
})
