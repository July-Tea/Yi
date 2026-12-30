/** 把转录、提问、修改、任务、翻译合成每篇一条状态，变了就推给界面。 */
import { readFile } from 'node:fs/promises'
import type { DocStatus, Finished, StatusEvent } from '@shared/status'
import type { ScribeView } from '@shared/scribe'
import type { WorkView } from '@shared/work'
import { docPath, readMeta } from './library'
import * as translator from './translator'

/** 对话和转录很重，用到才载入：没载入时就读它们存在盘上的进度 */
interface Sources {
  chat(): { activity(id: string): { ask: boolean; edit: boolean; allow: boolean; work?: WorkView } } | null
  scribe(): { peek(id: string): Promise<ScribeView | undefined> } | null
  emit(event: StatusEvent): void
}
let sources: Sources | undefined
export const setStatusSources = (value: Sources) => void (sources = value)

/** 翻过、还差几段没译成 */
const untranslated = new Map<string, number>()
/** 译完一轮、手动补了一段之后重新数。只补译其中几段时，别的没译成的还算着 */
export async function translated(id: string, file: string, failed = 0) {
  if (!failed && !untranslated.has(id)) return
  const left = Math.max(failed, await translator.missing(id, file).catch(() => 0))
  if (left) untranslated.set(id, left)
  else untranslated.delete(id)
}

const json = async <T>(id: string, file: string): Promise<T | null> => readFile(await docPath(id, file), 'utf8').then((s) => JSON.parse(s) as T, () => null)

export async function statusOf(id: string): Promise<DocStatus | null> {
  const found: DocStatus[] = []
  const add = (kind: DocStatus['kind'], text: string) => void found.push({ kind, text })
  const chat = sources?.chat()?.activity(id)
  const stage = (await readMeta(id))?.stage

  if (stage === 'scribe') {
    let view = await sources?.scribe()?.peek(id)
    if (!view) {
      view = (await json<{ view: ScribeView }>(id, '.scribe/run.json'))?.view
      // 记着在做、眼下却没载入：上次退出时断开的
      if (view?.state === 'running' || view?.state === 'queued') view = { ...view, state: 'paused', error: undefined, ask: undefined }
    }
    if (view?.ask) add('need', '等你授权')
    if (view?.state === 'running') add('run', view.doing === '正在收尾' ? '收尾中' : view.doing.includes('次重试') ? '重试中' : '转录中')
    else if (view?.state === 'queued') add('wait', '排队转录')
    else if (view?.state === 'paused') view.error ? add('bad', '转录停下了') : add('idle', '已暂停')
    else add('idle', '未开始')
  }

  if (chat?.allow) add('need', '等你授权')
  let work = chat?.work
  if (!work) {
    const saved = await json<{ state: string; view?: WorkView }>(id, '.chat/workflow.json')
    if (saved?.view && saved.state !== 'done') work = { ...saved.view, state: 'paused' }
  }
  if (chat?.edit) add('run', work?.state === 'running' && work.steps.length ? `任务 ${work.steps.filter((s) => s.status === 'done' || s.status === 'skipped').length}/${work.steps.length}` : '修改中')
  else if (work?.state === 'paused') {
    if (work.pausedBy === 'input') add('need', '等你补充资料')
    else if (work.pausedBy === 'stuck' || work.pausedBy === 'error') add('bad', '任务停下了')
    else add('idle', '任务已暂停')
  }
  if (chat?.ask) add('run', '回答中')
  for (const [mode, dir, text] of [['ask', '.chat-ask', '回答已暂停'], ['edit', '.chat', '修改已暂停']] as const) {
    if (chat?.[mode]) continue
    const turn = await json<{ state: string }>(id, `${dir}/turn.json`)
    if (turn?.state === 'cut' || turn?.state === 'running') add('idle', text)
  }

  const translating = translator.progressOf(id)
  if (translating === 'queued') add('wait', '排队翻译')
  else if (translating) add('run', translating.total ? `翻译中 ${Math.floor((translating.done / translating.total) * 100)}%` : '翻译中')
  else if (untranslated.has(id)) add('bad', `${untranslated.get(id)} 段没译成`)

  const order = ['need', 'bad', 'run', 'wait', 'idle']
  const [first, ...rest] = found.sort((a, b) => order.indexOf(a.kind) - order.indexOf(b.kind))
  return first ? { ...first, ...(rest.length ? { more: rest.map((s) => s.text) } : {}) } : null
}

/** 同一篇的按先后算，免得旧的盖掉新的 */
const chains = new Map<string, Promise<void>>()
const sent = new Map<string, string>()
export function touch(id: string, finished?: Finished) {
  const next = (chains.get(id) ?? Promise.resolve()).then(async () => {
    const status = await statusOf(id)
    const now = JSON.stringify(status)
    if (sent.get(id) === now && !finished) return
    sent.set(id, now)
    sources?.emit({ id, status, finished })
  }).catch(() => {})
  chains.set(id, next)
}
