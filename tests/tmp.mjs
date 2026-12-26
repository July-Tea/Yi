// 测试的临时文件都收进一个总文件夹，跑完整个删掉。要留着看截图时设 YI_KEEP_TMP=1。
import { mkdtempSync, readdirSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'

const PREFIX = 'yi-run-'
const KEEP_DAYS = 3 // 失败的留着现场，过几天再清
const remove = (dir) => { try { rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }) } catch (e) { console.error('临时文件夹没删掉：' + dir, e.message) } }

/** 之后 tmpdir() 都指向新的总文件夹，子进程也跟着；返回的函数把它删掉并复原。 */
export function isolateTmp() {
  const before = process.env.TMPDIR
  const base = tmpdir()
  for (const name of readdirSync(base)) {
    if (!name.startsWith(PREFIX)) continue
    const dir = join(base, name)
    try { if (Date.now() - statSync(dir).mtimeMs > KEEP_DAYS * 86_400_000) remove(dir) } catch { /* 别的测试刚删掉 */ }
  }
  const root = mkdtempSync(join(base, PREFIX))
  process.env.TMPDIR = root
  return () => {
    if (before === undefined) delete process.env.TMPDIR
    else process.env.TMPDIR = before
    if (!process.env.YI_KEEP_TMP) remove(root)
  }
}

// vitest 的 globalSetup：返回值在全部测试结束后调用
export default isolateTmp

// 端到端测试经 launch.mjs 引到这里，先于测试自己的代码执行。bench 的样本要留着重复用，不归这里管。
if (basename(process.argv[1] ?? '').startsWith('e2e')) {
  const clean = isolateTmp()
  process.on('exit', (code) => { if (!code) clean() })
}
