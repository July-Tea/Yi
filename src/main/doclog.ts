/** 每篇文档一份 debug.log：把该文档的转换/翻译过程记在文档文件夹里，便于单独排查。 */
import { appendFile } from 'node:fs/promises'
import { join } from 'node:path'
import { docPath } from './library'
import { logger, scrub } from './log'

type Level = 'debug' | 'info' | 'warn' | 'error'

export function docLogger(id: string, scope: string) {
  const base = logger(scope)
  const write = (level: Level, text: string) => {
    base[level](`[${id}] ${text}`)
    void docPath(id)
      .then((folder) => appendFile(join(folder, 'debug.log'), `[${new Date().toISOString()}] [${level}] [${scope}] ${scrub(text)}\n`))
      .catch(() => {})
  }
  return {
    debug: (t: string) => write('debug', t),
    info: (t: string) => write('info', t),
    warn: (t: string) => write('warn', t),
    error: (t: string) => write('error', t)
  }
}
