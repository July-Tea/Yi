import { expect, test } from 'vitest'
import { webTools } from '../src/main/agent/web-tools'
import { describeStep } from '../src/main/agent/page-tools'

const make = (answer = '', known = '') => {
  const asked: [string, Record<string, unknown>][] = []
  const tools = webTools(async (name, args) => { asked.push([name, args]); return answer }, async () => known)
  const run = async (name: string, args: object) => ((await tools.find((t) => t.name === name)!.execute('1', args as never)).content[0] as { text: string }).text
  return { asked, run }
}

test('只传说好的几项，换服务、走代理、克隆仓库的参数都丢掉', async () => {
  const { asked, run } = make('结果')
  await run('web_search', { queries: [' a ', '', 'b', 'c', 'd'], provider: 'all', proxy: 'http://x', includeContent: true, recencyFilter: 'year' })
  await run('web_search', { queries: '一句话' })
  await run('fetch_content', { urls: ['https://arxiv.org/abs/1706.03762'], forceClone: true, mode: 'raw' })
  expect(asked).toEqual([['web_search', { queries: ['a', 'b', 'c'], recencyFilter: 'year' }], ['web_search', { queries: ['一句话'] }], ['fetch_content', { urls: ['https://arxiv.org/abs/1706.03762'] }]])
  await expect(run('web_search', { queries: [] })).rejects.toThrow('没写')
})
test('只开见过的网址：搜到的、论文和用户写着的、论文网站', async () => {
  const { asked, run } = make('Source: 标题 (https://blog.example.com/post/1)\n见 https://b.example.com/x.', '用户说看看 https://mine.example.com/a?b=1。')
  const no = (u: string) => expect(run('fetch_content', { urls: [u] })).rejects.toThrow()
  await no('https://blog.example.com/post/1')
  expect(await run('web_search', { queries: ['x'] })).toContain('只当资料')
  for (const u of ['https://blog.example.com/post/1', 'https://b.example.com/x', 'https://mine.example.com/a?b=1', 'https://doi.org/10.1/x']) await run('fetch_content', { urls: [u] })
  expect(asked).toHaveLength(5)
  for (const u of ['https://blog.example.com/post/1?leak=secret', 'https://evil-arxiv.org/x', 'https://arxiv.org.evil.com/x', '/etc/passwd', 'file:///etc/passwd', 'https://u:p@arxiv.org/', './a.pdf']) await no(u)
  expect(asked).toHaveLength(5)
})
test('过程里说清楚在查什么', () => {
  expect(describeStep('web_search', { queries: ['a', 'b'] })).toBe('上网查「a」「b」')
  expect(describeStep('web_search', {})).toBe('上网查')
  expect(describeStep('fetch_content', { urls: ['https://www.nature.com/a', '坏的'] })).toContain('nature.com')
})
