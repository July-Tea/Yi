// 端到端测试统一从这里启动 Electron：默认不在桌面上显示窗口；要看着它跑时设 YI_E2E_SHOW=1。
import './tmp.mjs' // 要在测试建临时文件夹之前
import { _electron } from 'playwright-core'
import { join } from 'node:path'

const flags = ['--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding', '--disable-background-timer-throttling']

// 滚动条照系统设置走：默认按「滚动时」测，YI_BARS=Always 按「始终」测，不看这台机器怎么设的
export const launch = (data, env = {}) =>
  _electron.launch({ args: ['.', `--user-data-dir=${data}`, ...flags, '-AppleShowScrollBars', env.YI_BARS ?? 'WhenScrolling'], env: { YI_REVIEW: '1', ...process.env, YI_LOG_DIR: join(data, 'logs'), ...(process.env.YI_E2E_SHOW ? {} : { YI_E2E_HIDDEN: '1' }), ...env } })
