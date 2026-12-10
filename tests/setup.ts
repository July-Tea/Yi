import { vi } from 'vitest'

// 日志模块依赖 Electron；单元测试里替换成空实现。
vi.mock('../src/main/log', () => {
  const noop = () => {}
  const scoped = { debug: noop, info: noop, warn: noop, error: noop }
  return { logger: () => scoped, logPath: () => '', registerSecrets: noop, scrub: (s: string) => s, summarize: (v: unknown) => v, ms: () => 0 }
})
