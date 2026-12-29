/** 批注在另一种语言里对应哪几个字：问翻译模型，核对后存在文档文件夹的 yi-twins.json。正文不进日志。 */
import { readFile } from 'node:fs/promises'
import { readTwin, TWIN_SYSTEM, twinKey, twinPrompt, type Span, type TwinJob } from '@shared/twin'
import { atomicWrite, docPath } from './library'
import { configured, Llm, parseJson } from './llm'
import { logger } from './log'
import { workerOf } from './models'
import { getSettings } from './settings'

const log = logger('twins')
const TIMEOUT = 45_000
/** 太长的段（整张大表）不问，标到行、标到段就行 */
const LONGEST = 16_000
const KEEP = 3000

type Book = Record<string, Span[]>
const books = new Map<string, Promise<Book>>()
const file = (id: string) => docPath(id, 'yi-twins.json')
const good = (v: unknown): v is Span[] => Array.isArray(v) && v.every((s) => Array.isArray(s) && s.length === 2 && s.every(Number.isInteger))
function book(id: string): Promise<Book> {
  let known = books.get(id)
  if (!known) {
    books.set(id, known = (async () => {
      try { return Object.fromEntries(Object.entries(JSON.parse(await readFile(await file(id), 'utf8')) as object).filter(([, v]) => good(v))) } catch { return {} } // 没有或坏了：重新问就是
    })())
    if (books.size > 8) books.delete(books.keys().next().value!)
  }
  return known
}
let writing: Promise<unknown> = Promise.resolve()
const save = (id: string, all: Book) => (writing = writing.then(async () => {
  for (const k of Object.keys(all).slice(0, -KEEP)) delete all[k]
  await atomicWrite(await file(id), JSON.stringify(all))
}).catch(() => log.warn('批注的对应位置没有保存成功')))

const asking = new Map<string, Promise<Span[] | null>>()
/** 空的是译文里没有对应的字；null 是没去问（设置里关了，或段落太长）。连不上、超时会抛出来 */
export function twin(id: string, job: Omit<TwinJob, 'row'>): Promise<Span[] | null> {
  const key = twinKey(job)
  const lane = id + '/' + key
  let going = asking.get(lane)
  if (!going) asking.set(lane, going = ask(id, key, job).finally(() => asking.delete(lane)))
  return going
}
async function ask(id: string, key: string, job: Omit<TwinJob, 'row'>): Promise<Span[] | null> {
  const known = (await book(id))[key]
  if (known) return known
  const settings = await getSettings()
  if (!settings.syncMarks || job.from.length + job.to.length > LONGEST) return null
  const conf = workerOf(settings)
  if (!configured(conf)) return null
  const llm = new Llm(conf, { signal: AbortSignal.timeout(TIMEOUT), timeoutMs: TIMEOUT, backoffMs: [] })
  const reply = await llm.chat({ system: TWIN_SYSTEM, user: twinPrompt(job), maxTokens: 2000, tag: '批注对应' })
  let spans: Span[] = []
  try { spans = readTwin(parseJson(reply), job.to) } catch { /* 答得不成样子：当作没对上 */ }
  const all = await book(id)
  all[key] = spans
  void save(id, all)
  return spans
}
