/** 批注在另一种语言里对应哪几个字：问翻译模型，核对后存在文档文件夹的 yi-twins.json。正文不进日志。 */
import { readFile } from 'node:fs/promises'
import { readTwin, TWIN_SYSTEM, twinKey, twinPrompt, type Span, type TwinJob } from '@shared/twin'
import { twinFailure, type TwinReply } from '@shared/twin-queue'
import { atomicWrite, docPath } from './library'
import { configured, isLocal, Llm, LlmError, parseJson } from './llm'
import { logger, ms } from './log'
import { workerOf } from './models'
import { canRetry, reasonOf } from './reason'
import { getSettings } from './settings'

const log = logger('twins')
const TIMEOUT = 45_000
/** 本机的 Claude Code、Codex 起得慢，网络不稳时还要自己重连几回：给短了，白花了钱又拿不到结果 */
const LOCAL_TIMEOUT = 120_000
const LANES = 6
const LOCAL_LANES = 2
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

const asking = new Map<string, Promise<TwinReply>>()
/** spans 空的是译文里没有对应的字；null 是没去问（设置里关了，或段落太长）。问不成不抛出来，说清还试不试。cachedOnly：只查缓存，不花钱 */
export async function twin(id: string, job: Omit<TwinJob, 'row'>, cachedOnly = false): Promise<TwinReply> {
  const key = twinKey(job)
  if (cachedOnly) return ask(id, key, job, true)
  const lane = id + '/' + key
  let going = asking.get(lane)
  if (!going) asking.set(lane, going = ask(id, key, job, false).finally(() => asking.delete(lane)))
  return going
}
async function ask(id: string, key: string, job: Omit<TwinJob, 'row'>, cachedOnly: boolean): Promise<TwinReply> {
  const settings = await getSettings()
  const conf = workerOf(settings)
  const local = isLocal(conf)
  const lanes = local ? LOCAL_LANES : LANES
  const known = (await book(id))[key]
  if (known) return { spans: known, lanes }
  if (!settings.syncMarks || job.from.length + job.to.length > LONGEST || !configured(conf)) return { spans: null, lanes }
  if (cachedOnly) return { miss: true, lanes }
  const llm = new Llm(conf, { timeoutMs: local ? LOCAL_TIMEOUT : TIMEOUT, backoffMs: [] })
  const t = performance.now()
  const name = key.slice(0, 8)
  let spans: Span[] = []
  try {
    const reply = await llm.chat({ system: TWIN_SYSTEM, user: twinPrompt(job), maxTokens: 2000, tag: '批注对应' })
    try { spans = readTwin(parseJson(reply), job.to) } catch { /* 答得不成样子：当作没对上 */ }
  } catch (e) {
    // 答了但没答完、答了个空：钱已经花了，记成没对上，不再问
    if (!(e instanceof LlmError && (e.kind === 'length' || e.kind === 'empty'))) {
      const reason = reasonOf(e)
      const fail = twinFailure((e as { status?: number }).status, reason, canRetry(reason))
      log.warn(`对位没成 ${name} ${ms(t)}ms ${fail}：${reason.slice(0, 160)}`)
      return { fail, lanes }
    }
  }
  log.info(`对位完成 ${name} ${ms(t)}ms ${spans.length} 截`)
  const all = await book(id)
  all[key] = spans
  await save(id, all)
  return { spans, asked: true, lanes }
}
