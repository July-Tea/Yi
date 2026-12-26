// 并行跑全部端到端测试（先 build）。用法：node tests/run-e2e.mjs [名字片段…]，如 node tests/run-e2e.mjs reading chat
// 临时文件跑完自动删，失败的留 3 天；要留着看截图设 YI_KEEP_TMP=1（见 tmp.mjs）。
// 每份测试各有自己的数据目录和端口。系统剪贴板是共用的，所以用到它的项目都在 selection 的第 1 片里。
import { spawn } from 'node:child_process'
import { availableParallelism } from 'node:os'

const SHARDS = 6
const jobs = [
  ['e2e-1', 'tests/e2e.mjs', { PART: '1' }],
  ...Array.from({ length: SHARDS }, (_, i) => [`selection-${i + 1}`, 'tests/e2e-selection.mjs', { SHARD: `${i + 1}/${SHARDS}` }]),
  ['e2e-2', 'tests/e2e.mjs', { PART: '2' }],
  ...['1', '2', '3'].map((n) => [`reading-${n}`, 'tests/e2e-reading.mjs', { PART: n }]),
  ['chat', 'tests/e2e-chat.mjs'],
  ['study', 'tests/e2e-study.mjs'],
  ['view', 'tests/e2e-view.mjs'],
  ['layout', 'tests/e2e-layout.mjs'],
  ['quick', 'tests/e2e-quick.mjs'],
  ['cite', 'tests/e2e-cite.mjs'],
  ['note-edit', 'tests/e2e-note-edit.mjs'],
  ['settings-leave', 'tests/e2e-settings-leave.mjs'],
  ['note-layout', 'tests/e2e-note-layout.mjs'],
  ['widget', 'tests/e2e-widget.mjs'],
  ['note-arrange', 'tests/e2e-note-arrange.mjs'],
  ...['1', '2'].map((n) => [`arrange-${n}`, 'tests/e2e-arrange.mjs', { PART: n }]),
  ['abreast', 'tests/e2e-abreast.mjs'],
  ['tables', 'tests/e2e-tables.mjs'],
  ['clean', 'tests/e2e-clean.mjs'],
  ['inline', 'tests/e2e-inline.mjs'],
  ['place', 'tests/e2e-place.mjs'],
  ['footnotes', 'tests/e2e-footnotes.mjs'],
  ['sidebar', 'tests/e2e-sidebar.mjs'],
  ['search', 'tests/e2e-search.mjs'],
  ['errors', 'tests/e2e-errors.mjs'],
  ['review-steps', 'tests/e2e-review-steps.mjs'],
  ['model-test', 'tests/e2e-model-test.mjs'],
  ['claude', 'tests/e2e-claude.mjs'],
  ['codex', 'tests/e2e-codex.mjs'],
  ['review-figures', 'tests/e2e-review-figures.mjs'],
  ['pdf-resize', 'tests/e2e-pdf-resize.mjs'],
  ['review-resume', 'tests/e2e-review-resume.mjs'],
  ['live-draft', 'tests/e2e-live-draft.mjs'],
  ['smart-zoom', 'tests/e2e-smart-zoom.mjs'],
  ['export', 'tests/e2e-export.mjs'],
  ['pdf-location', 'tests/e2e-pdf-location.mjs'],
  ['pi-workflow', 'tests/e2e-pi-workflow.mjs'],
  ['resume', 'tests/e2e-resume.mjs'],
  ['work', 'tests/e2e-work.mjs'],
  ['scribe', 'tests/e2e-scribe.mjs'],
  ['scribe-claude', 'tests/e2e-scribe.mjs', { ENGINE: 'claude' }],
  ['scribe-codex', 'tests/e2e-scribe.mjs', { ENGINE: 'codex' }],
  ['scribe-many', 'tests/e2e-scribe-many.mjs']
]
const wanted = process.argv.slice(2)
const queue = jobs.filter(([name]) => !wanted.length || wanted.some((w) => name.includes(w)))
if (!queue.length) { console.error('没有匹配的测试：' + wanted.join(' ')); process.exit(1) }
const parallel = Number(process.env.E2E_JOBS) || Math.max(2, Math.min(8, availableParallelism() - 2)) // 多数时间在等界面，不怎么吃 CPU

const run = ([name, file, env]) => new Promise((done) => {
  const t = performance.now()
  let out = ''
  const child = spawn(process.execPath, [file], { env: { YI_CLAUDE_BIN: '/nonexistent/claude', YI_CODEX_BIN: '/nonexistent/codex', ...process.env, ...env } })
  child.stdout.on('data', (d) => (out += d))
  child.stderr.on('data', (d) => (out += d))
  child.on('close', (code) => {
    console.log(`${code === 0 ? '✓' : '✗'} ${name}  ${((performance.now() - t) / 1000).toFixed(1)}s`)
    if (code !== 0) console.log(out.trimEnd().split('\n').slice(-40).map((l) => '    ' + l).join('\n'))
    done(code === 0)
  })
})

const t0 = performance.now()
let failed = 0
await Promise.all(Array.from({ length: parallel }, async () => {
  for (let job; (job = queue.shift()); ) if (!(await run(job))) failed++
}))
console.log(`${failed ? `${failed} 份失败` : '全部通过'}，用时 ${((performance.now() - t0) / 1000).toFixed(1)}s`)
process.exit(failed ? 1 : 0)
