// 端到端测试统一从这里启动 Electron：默认不在桌面上显示窗口；要看着它跑时设 YI_E2E_SHOW=1。
import './tmp.mjs' // 要在测试建临时文件夹之前
import { _electron } from 'playwright-core'
import { join } from 'node:path'

const flags = ['--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding', '--disable-background-timer-throttling']

/** 点到链接、「在访达中显示」这些，测试里一律不真的打开：不能在用户桌面上弹出浏览器和访达。要看打开了什么的测试，自己再换掉这几个函数。 */
const stayInside = ({ shell, app, BrowserWindow }, away) => {
  // 透明的窗口也会收到真鼠标的进出，把测试里的指针打断：挪到屏幕外面去
  const aside = (w) => { if (away && !w.isDestroyed()) w.setPosition(-20000, 0) }
  BrowserWindow.getAllWindows().forEach(aside)
  app.on('browser-window-created', (_e, w) => setImmediate(aside, w))
  shell.openExternal = async () => {}
  shell.openPath = async () => ''
  shell.showItemInFolder = () => {}
  shell.beep = () => {}
}

// 滚动条照系统设置走：默认按「滚动时」测，YI_BARS=Always 按「始终」测，不看这台机器怎么设的
export const launch = async (data, env = {}) => {
  const app = await _electron.launch({ args: ['.', `--user-data-dir=${data}`, ...flags, '-AppleShowScrollBars', env.YI_BARS ?? 'WhenScrolling'], env: { YI_REVIEW: '1', ...process.env, YI_LOG_DIR: join(data, 'logs'), ...(process.env.YI_E2E_SHOW ? {} : { YI_E2E_HIDDEN: '1' }), ...env } })
  await app.evaluate(stayInside, !process.env.YI_E2E_SHOW && !env.YI_E2E_STAY)
  return app
}

/** 右侧栏换到哪一页。「修改」收成「提问」页上的一支铅笔，开着时盖住那一栏的页签 */
export const turnTo = async (panel, name) => {
  const back = panel.getByRole('button', { name: '收起修改' })
  const open = await back.isVisible()
  if (name === '修改') {
    if (open) return
    await panel.getByRole('tab', { name: '提问' }).click()
    return panel.locator('button[title="修改"]').click()
  }
  if (open) await back.click()
  await panel.getByRole('tab', { name }).click()
}
