/** 清掉文档库里用不上的 Agent 过程数据。`npm run clean -- --dry-run` 只看不删。 */
import { existsSync, lstatSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { parse } from 'dotenv'

const dry = process.argv.includes('--dry-run')
const read = (file) => { try { return readFileSync(file, 'utf8') } catch { return '' } }
const json = (file) => { try { return JSON.parse(read(file)) } catch { return null } }

/** 和应用用同一个位置：设置里改过就用改过的 */
function library() {
  const set = parse(read(join(homedir(), 'Library/Application Support/Yi/.env'))).LIBRARY_DIR
  return process.env.LIBRARY_DIR || set || join(homedir(), 'Documents/Yi 文档库')
}

const size = (path) => {
  const stat = lstatSync(path)
  return stat.isDirectory() ? readdirSync(path).reduce((sum, name) => sum + size(join(path, name)), 0) : stat.size
}

const root = library()
if (!existsSync(root)) { console.error(`找不到文档库：${root}`); process.exit(1) }

let total = 0
const failed = []
for (const entry of readdirSync(root, { withFileTypes: true })) {
  if (!entry.isDirectory() || entry.name.startsWith('.')) continue
  const folder = join(root, entry.name)
  // 旧流水线留下的，现在的代码不读
  const targets = ['.pi-review', '.review-compare', '.agent']
  // 交了稿的：转录不会再接着跑，对话记录、工作文件夹和归档请求的缓存都用不上了。没交稿的不动
  if (json(join(folder, 'document.json'))?.stage === 'ready') targets.push('.scribe/session.sqlite', '.scribe/session.sqlite-wal', '.scribe/session.sqlite-shm', '.scribe/stage', 'workspace', '.ai-cache')
  // 没有进度或已经做完的目标和任务接不下去了；停着的、正在做的不动。chat.sqlite 是对话记忆，不动
  const progress = join(folder, '.chat/workflow.json')
  if (!existsSync(progress) || json(progress)?.state === 'done') targets.push(...['workflow.sqlite', 'workflow.sqlite-wal', 'workflow.sqlite-shm', 'workflow-steps.json', 'workflow.md', 'workflow.jsonl'].map((name) => `.chat/${name}`))

  let freed = 0
  for (const target of targets) {
    const path = join(folder, target)
    if (!existsSync(path)) continue
    // 一个删不掉（只读、应用正好在动它）不耽误后面的
    try {
      const bytes = size(path)
      if (!dry) rmSync(path, { recursive: true, force: true, maxRetries: 3 })
      freed += bytes
    } catch (e) { failed.push(`${path}：${e.code ?? e.message}`) }
  }
  if (freed > 1e6) console.log(`${(freed / 1e6).toFixed(0).padStart(5)} MB  ${entry.name}`)
  total += freed
}
console.log(`${dry ? '可以清掉' : '已清掉'} ${(total / 1e6).toFixed(0)} MB`)
if (failed.length) { console.error(`没删掉：\n${failed.join('\n')}`); process.exitCode = 1 }
