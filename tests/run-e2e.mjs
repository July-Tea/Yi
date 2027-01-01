// 并行跑全部端到端测试（先 build）。用法：node tests/run-e2e.mjs [名字片段…]，如 node tests/run-e2e.mjs reading chat
// 临时文件跑完自动删，失败的留 3 天；要留着看截图设 YI_KEEP_TMP=1（见 tmp.mjs）。
// 每份测试各有自己的数据目录和端口。系统剪贴板是共用的，所以用到它的项目都在 selection-clip 几份里，这几份排着队跑（第四项相同的不同时跑）。
// 每份尽量不超过 25 秒：要更快就切得更碎，不要让一份跑很久。
import { spawn } from 'node:child_process'
import { availableParallelism } from 'node:os'

const SHARDS = 22
const CLIPS = 4
const jobs = [
  ['e2e-1', 'tests/e2e.mjs', { PART: '1' }],
  ...Array.from({ length: CLIPS }, (_, i) => [`selection-clip-${i + 1}`, 'tests/e2e-selection.mjs', { SHARD: `1/${SHARDS}`, CLIP: `${i + 1}/${CLIPS}` }, 'clipboard']),
  ...Array.from({ length: SHARDS - 1 }, (_, i) => [`selection-${i + 2}`, 'tests/e2e-selection.mjs', { SHARD: `${i + 2}/${SHARDS}` }]),
  ...['2', '3', '4', '5'].map((n) => [`e2e-${n}`, 'tests/e2e.mjs', { PART: n }]),
  ...['1', '2', '3', '4', '5', '6'].map((n) => [`reading-${n}`, 'tests/e2e-reading.mjs', { PART: n }]),
  ['chat', 'tests/e2e-chat.mjs'],
  ['pause', 'tests/e2e-pause.mjs'],
  ['pause-early', 'tests/e2e-pause-early.mjs'],
  ['pause-ui', 'tests/e2e-pause-ui.mjs'],
  ...['1', '2'].map((n) => [`ask-${n}`, 'tests/e2e-ask.mjs', { PART: n }]),
  ...['1', '2', '3'].map((n) => [`prompts-${n}`, 'tests/e2e-prompts.mjs', { PART: n }]),
  ['note-wide', 'tests/e2e-note-wide.mjs'],
  ['turn', 'tests/e2e-turn.mjs'],
  ...['auto', 'always'].map((n) => [`scrollbars-${n}`, 'tests/e2e-scrollbars.mjs', { PART: n }]),
  ['column-drag', 'tests/e2e-column-drag.mjs'],
  ['table-look', 'tests/e2e-table-look.mjs'],
  ['web', 'tests/e2e-web.mjs'],
  ['sandbox', 'tests/e2e-sandbox.mjs'],
  ['study', 'tests/e2e-study.mjs'],
  ['view', 'tests/e2e-view.mjs'],
  ['layout', 'tests/e2e-layout.mjs'],
  ['quick', 'tests/e2e-quick.mjs'],
  ['twins', 'tests/e2e-twins.mjs'],
  ['handover', 'tests/e2e-handover.mjs'],
  ['cite', 'tests/e2e-cite.mjs'],
  ['note-edit', 'tests/e2e-note-edit.mjs'],
  ['settings-leave', 'tests/e2e-settings-leave.mjs'],
  ['note-layout', 'tests/e2e-note-layout.mjs'],
  ['html-1', 'tests/e2e-html.mjs', { PART: '1' }],
  ['html-2', 'tests/e2e-html.mjs', { PART: '2' }],
  ['note-arrange', 'tests/e2e-note-arrange.mjs'],
  ...['1', '2'].map((n) => [`arrange-${n}`, 'tests/e2e-arrange.mjs', { PART: n }]),
  ...['1', '2', '3'].map((n) => [`inline-${n}`, 'tests/e2e-inline.mjs', { PART: n }]),
  ...['1', '2'].map((n) => [`place-${n}`, 'tests/e2e-place.mjs', { PART: n }]),
  ['footnotes', 'tests/e2e-footnotes.mjs'],
  ['bookmarks', 'tests/e2e-bookmarks.mjs'],
  ['sidebar', 'tests/e2e-sidebar.mjs'],
  ['search', 'tests/e2e-search.mjs'],
  ['errors', 'tests/e2e-errors.mjs'],
  ['model-test', 'tests/e2e-model-test.mjs'],
  ['claude', 'tests/e2e-claude.mjs'],
  ['codex', 'tests/e2e-codex.mjs'],
  ['pdf-resize', 'tests/e2e-pdf-resize.mjs'],
  ['live-draft', 'tests/e2e-live-draft.mjs'],
  ...['1', '2'].map((n) => [`smart-zoom-${n}`, 'tests/e2e-smart-zoom.mjs', { PART: n }]),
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
// 最长的几份先跑，免得最后只剩它们在跑
const LONG = ['study', 'codex', 'claude', 'model-test', 'reading', 'chat', 'scribe', 'e2e-4', 'note-layout', 'smart-zoom', 'place']
queue.sort((a, b) => Number(LONG.some((n) => b[0].startsWith(n))) - Number(LONG.some((n) => a[0].startsWith(n))))
const parallel = Number(process.env.E2E_JOBS) || Math.max(2, Math.min(10, availableParallelism() - 2)) // 多数时间在等界面，不怎么吃 CPU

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
const lanes = new Set() // 正占着的
await Promise.all(Array.from({ length: parallel }, async () => {
  while (queue.length) {
    const next = queue.findIndex(([, , , lane]) => !lane || !lanes.has(lane))
    if (next < 0) { await new Promise((r) => setTimeout(r, 200)); continue }
    const [job] = queue.splice(next, 1)
    if (job[3]) lanes.add(job[3])
    if (!(await run(job))) failed++
    lanes.delete(job[3])
  }
}))
console.log(`${failed ? `${failed} 份失败` : '全部通过'}，用时 ${((performance.now() - t0) / 1000).toFixed(1)}s`)
process.exit(failed ? 1 : 0)
