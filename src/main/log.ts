/**
 * 调试日志（仅供开发者排查问题，界面不提供入口）。
 * 位置：~/Library/Logs/Yi/main.log（超过 5MB 轮转为 main.old.log）。
 * 约定：不记录文档正文与译文，只记录长度、数量、耗时、状态；密钥在落盘前统一脱敏。
 */
import log from 'electron-log/main'
import { app } from 'electron'
import { join } from 'node:path'
import { scrub } from './redact'

export { registerSecrets, scrub, summarize, ms } from './redact'

log.initialize()
/** 端到端测试把日志写进各自的临时目录，不混进真实日志；打包后的应用不认这个变量。 */
const logDir = () => (!app.isPackaged && process.env.YI_LOG_DIR) || app.getPath('logs')
log.transports.file.resolvePathFn = () => join(logDir(), 'main.log')
log.transports.file.level = 'debug'
log.transports.file.maxSize = 5 * 1024 * 1024
log.transports.file.format = '[{y}-{m}-{d} {h}:{i}:{s}.{ms}] [{level}]{scope} {text}'
log.transports.console.level = app.isPackaged ? 'warn' : 'debug'
log.errorHandler.startCatching({ showDialog: false }) // 主进程 uncaughtException / unhandledRejection
log.hooks.push((message) => {
  message.data = message.data.map((d) => {
    if (typeof d === 'string') return scrub(d)
    if (d instanceof Error) return scrub(d.stack ?? d.message)
    try {
      return scrub(JSON.stringify(d))
    } catch {
      return String(d)
    }
  })
  return message
})

export const logger = (scope: string) => log.scope(scope)
export const logPath = () => join(logDir(), 'main.log')

