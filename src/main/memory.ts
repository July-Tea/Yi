/** 偏好存储：userData/preferences.json，全局生效。日志只记条数，不记内容。 */
import { app } from 'electron'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { Preference } from '@shared/types'
import { logger } from './log'
import { addPreference, parsePreferences, preferenceSection, removePreference, updatePreference, type AddResult } from './memory-store'

const log = logger('memory')
const file = () => join(app.getPath('userData'), 'preferences.json')

// 读改写串行，免得对话里连着记两条时互相覆盖
let queue: Promise<unknown> = Promise.resolve()
const serial = <T>(fn: () => Promise<T>): Promise<T> => {
  const run = queue.then(fn, fn)
  queue = run.catch(() => {})
  return run
}

export async function listPreferences(): Promise<Preference[]> {
  try {
    return parsePreferences(JSON.parse(await readFile(file(), 'utf8')))
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT') log.warn(`读取偏好失败，按空处理：${e instanceof Error ? e.message : e}`)
    return []
  }
}

async function save(list: Preference[]) {
  await mkdir(app.getPath('userData'), { recursive: true })
  const tmp = file() + '.tmp'
  await writeFile(tmp, JSON.stringify(list, null, 2), 'utf8')
  await rename(tmp, file())
}

export const rememberPreference = (text: string, source: Preference['source']): Promise<AddResult> =>
  serial(async () => {
    const result = addPreference(await listPreferences(), text, source)
    if (result.added) await save(result.list)
    log.info(`新增偏好：${result.added ? '已保存' : result.reason}，现有 ${result.list.length} 条`)
    return result
  })

export const editPreference = (id: string, patch: Parameters<typeof updatePreference>[2]) =>
  serial(async () => {
    const list = updatePreference(await listPreferences(), id, patch)
    await save(list)
    log.info(`修改偏好，现有 ${list.length} 条`)
    return list
  })

export const deletePreference = (id: string) =>
  serial(async () => {
    const list = removePreference(await listPreferences(), id)
    await save(list)
    log.info(`删除偏好，剩 ${list.length} 条`)
    return list
  })

/** 当前启用的偏好，拼成提示词片段。 */
export async function preferencePrompt(): Promise<string> {
  return preferenceSection(await listPreferences())
}
