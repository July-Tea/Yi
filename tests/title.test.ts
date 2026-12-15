import { describe, expect, it } from 'vitest'
import { appearsIn, cleanTitle, extractCard, normalizeDoi, validateCard } from '../src/main/title'
import { parseJson, type Llm } from '../src/main/llm'
import { chooseFolder, folderPaths } from '../src/main/filing'

const doc = '# Journal of Applied Things\n\nNetwork reconfiguration: The implications of recognizing top performers in teams\n\nJane Doe, John Roe\n\nJournal of Applied Things, 2019, DOI: 10.1002/job.2345\n\n# Abstract\n\nWe study teams.'
const llm = (reply: string | Error) => ({ chat: async () => { if (reply instanceof Error) throw reply; return reply } }) as unknown as Llm
const good = JSON.stringify({ title: '**Network reconfiguration: The implications of recognizing top performers in teams**', authors: ['Jane Doe', 'John Roe'], year: 2019, venue: 'Journal of Applied Things', doi: 'https://doi.org/10.1002/job.2345.' })

describe('文献卡片与自动命名（原题）', () => {
  it('模型给出的各字段都能在文首找到：采用，并清掉标记', async () => {
    const c = await extractCard(doc, llm(good), 'stem')
    expect(c.title).toBe('Network reconfiguration: The implications of recognizing top performers in teams')
    expect(c.paper).toEqual({ authors: ['Jane Doe', 'John Roe'], year: 2019, venue: 'Journal of Applied Things', doi: '10.1002/job.2345' })
  })
  it('编造的字段被丢弃：标题退回第一个标题，作者、年份、DOI 不采信', async () => {
    const c = await extractCard(doc, llm(JSON.stringify({ title: 'How Teams Reconfigure Networks After Awards', authors: ['Alice Wonder', 'Jane Doe'], year: 2031, venue: 'Nature Reviews', doi: '10.9999/fake.1' })), 'stem')
    expect(c.title).toBe('Journal of Applied Things')
    expect(c.paper).toEqual({ authors: ['Jane Doe'] })
  })
  it('模型报错、回复不是 JSON 或没有模型：不影响，沿用第一个标题；连标题都没有则用文件名', async () => {
    expect((await extractCard(doc, llm(new Error('boom')), 'stem')).title).toBe('Journal of Applied Things')
    expect((await extractCard(doc, llm('不是 json'), 'stem')).title).toBe('Journal of Applied Things')
    expect((await extractCard(doc, undefined, 'stem')).paper.authors).toEqual([])
    expect((await extractCard('no heading here', llm(''), 'stem')).title).toBe('stem')
  })
  it('工具函数', () => {
    expect(cleanTitle('## "Hello   *World*"')).toBe('Hello World')
    expect(appearsIn('Totally different words here', doc)).toBe(false)
    expect(normalizeDoi('https://doi.org/10.1002/JOB.2345.')).toBe('10.1002/job.2345')
    expect(validateCard(null, doc).authors).toEqual([])
    expect(parseJson<{ a: number }>('说明\n```json\n{"a":1}\n```')).toEqual({ a: 1 })
    expect(() => parseJson('没有 json')).toThrow()
  })
})

describe('自动归档', () => {
  const folders = [{ id: 'a', name: '论文' }, { id: 'b', name: '机器学习', parent: 'a' }, { id: 'c', name: '综述', parent: 'b' }]
  it('给模型看完整路径', () => {
    expect(folderPaths(folders).get('c')).toBe('论文 / 机器学习 / 综述')
  })
  it('只接受真实存在的文件夹编号；没有文件夹就不调用模型', async () => {
    expect(await chooseFolder(llm('{"folder":"b"}'), folders, 't', { authors: [] }, doc)).toBe('b')
    expect(await chooseFolder(llm('{"folder":"zzz"}'), folders, 't', { authors: [] }, doc)).toBeNull()
    expect(await chooseFolder(llm('{"folder":null}'), folders, 't', { authors: [] }, doc)).toBeNull()
    expect(await chooseFolder(llm(new Error('x')), folders, 't', { authors: [] }, doc)).toBeNull()
    expect(await chooseFolder(llm(new Error('不应被调用')), [], 't', { authors: [] }, doc)).toBeNull()
  })
})
