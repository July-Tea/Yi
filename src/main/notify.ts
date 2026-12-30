/** 系统通知：等用户授权、做完了、卡住了。正看着 Yi 时界面上已经有了，不再弹；授权例外，晾久了照样提醒。 */
import { Notification } from 'electron'
import type { Settings } from '@shared/types'
import { readMeta } from './library'
import { logger } from './log'
import { getSettings } from './settings'

const log = logger('notify')
/** 正看着时，授权晾这么久才提醒 */
const UNSEEN = 60_000
/** 提醒过还没答，再过这么久提醒最后一次 */
const AGAIN = 5 * 60_000

type Kind = 'notifyAsk' | 'notifyDone' | 'notifyTrouble'
let host: { focused(): boolean; open(id: string): void; muted: boolean } | undefined
export const setNotifyHost = (value: typeof host) => void (host = value)

/** 不留着引用的话，通知会被回收，点了没反应 */
const shown = new Set<Notification>()
function show(title: string, body: string, silent: boolean, onClick?: () => void) {
  if (!Notification.isSupported()) return
  const n = new Notification({ title, body, silent })
  shown.add(n)
  if (shown.size > 20) shown.delete(shown.values().next().value!)
  n.on('failed', (_e, error) => { log.warn(`通知没发出去：${error}`); shown.delete(n) })
  n.on('click', () => { shown.delete(n); onClick?.() })
  n.show()
}

async function send(kind: Kind, id: string | undefined, body: string, title?: string) {
  const settings: Settings = await getSettings()
  if (!host || host.muted || !settings[kind]) return
  const name = title ?? (id ? (await readMeta(id))?.title : undefined) ?? 'Yi'
  show(name, body, !settings.notifySound, id ? () => host?.open(id) : undefined)
}
/** 通知发不出去不能耽误正事 */
const safely = (job: Promise<unknown>) => void job.catch((e) => log.warn(`通知出错：${e instanceof Error ? e.message : e}`))

/** 做完了、出问题了：只在没看着时说 */
export function notify(kind: 'notifyDone' | 'notifyTrouble', id: string | undefined, body: string, title?: string) {
  if (host && !host.focused()) safely(send(kind, id, body, title))
}

/** 在等用户点头。返回的函数在答完或作废时调用 */
export function waitingForUser(id: string, body: string): () => void {
  let timer: NodeJS.Timeout | undefined
  const remind = (after: number, left: number) => {
    timer = setTimeout(() => { safely(send('notifyAsk', id, body)); if (left > 1) remind(AGAIN, left - 1) }, after)
    timer.unref?.()
  }
  remind(host?.focused() ? UNSEEN : 0, 2)
  return () => clearTimeout(timer)
}
