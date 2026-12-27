/** 提示词存储：userData/prompts.json，全局生效。名字和内容不进日志。 */
import { app } from 'electron'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { parsePrompts, type Prompt } from '@shared/prompts'
import { logger } from './log'

const log = logger('prompts')
const file = () => join(app.getPath('userData'), 'prompts.json')

export async function listPrompts(): Promise<Prompt[]> {
  let raw: string
  try {
    raw = await readFile(file(), 'utf8')
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return []
    throw e // 读不了不能当成没有，不然下次一存就把原来的盖掉了
  }
  try {
    return parsePrompts(JSON.parse(raw))
  } catch {
    await rename(file(), file() + '.bad')
    log.warn('提示词文件坏了，挪成 prompts.json.bad，从空的开始')
    return []
  }
}

// 一个字一存，按先后写，后写的才是最后的样子
let queue: Promise<unknown> = Promise.resolve()
export function savePrompts(list: unknown): Promise<void> {
  const next = parsePrompts(list)
  const run = queue.then(async () => {
    await mkdir(app.getPath('userData'), { recursive: true })
    const tmp = file() + '.tmp'
    await writeFile(tmp, JSON.stringify(next, null, 2), 'utf8')
    await rename(tmp, file())
  })
  queue = run.catch(() => {})
  return run
}
