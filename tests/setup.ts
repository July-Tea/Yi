import { vi } from 'vitest'

process.env.YI_REVIEW = '1' // 复核的代码还留着，照常测

// 日志模块依赖 Electron；单元测试里替换成空实现。
vi.mock('../src/main/log', () => {
  const noop = () => {}
  const scoped = { debug: noop, info: noop, warn: noop, error: noop }
  return { logger: () => scoped, logPath: () => '', registerSecrets: noop, scrub: (s: string) => s, summarize: (v: unknown) => v, ms: () => 0 }
})
