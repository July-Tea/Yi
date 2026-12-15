// 实测翻译：把文档库里已转好的文档拷进临时库，用 Yi 自己的翻译功能翻译，结果拷到输出目录。不碰真实文档库。
// 重复运行同一输出目录会接着上次的译文继续，不会从头翻译。
// 用法：LIVE_LLM_KEY=… LIVE_LLM_BASE=… LIVE_LLM_MODEL=… node tests/live-translate.mjs <输出目录> <文档文件夹名…>
import { _electron as electron } from 'playwright-core'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { parse } from 'dotenv'

const [out, ...names] = process.argv.slice(2)
if (!out || !names.length) throw new Error('用法：node tests/live-translate.mjs <输出目录> <文档文件夹名…>')
const mine = parse(readFileSync(join(homedir(), 'Library/Application Support/Yi/.env'), 'utf8'))
const src = mine.LIBRARY_DIR
const data = mkdtempSync(join(tmpdir(), 'yi-livet-'))
const lib = join(data, 'lib')
mkdirSync(lib)
// 断点续译：输出目录里已有这篇（含之前译好的段落）就从它接着译，没有才从文档库拷原件。
for (const n of names) cpSync(existsSync(join(out, n)) ? join(out, n) : join(src, n), join(lib, n), { recursive: true })
const env = { DATALAB_API_KEY: mine.DATALAB_API_KEY, DATALAB_PIPELINE_ID: mine.DATALAB_PIPELINE_ID, LLM_BASE_URL: process.env.LIVE_LLM_BASE, LLM_MODEL: process.env.LIVE_LLM_MODEL, LLM_API_KEY: process.env.LIVE_LLM_KEY, LIBRARY_DIR: lib }
writeFileSync(join(data, '.env'), Object.entries(env).map(([k, v]) => `${k}="${v ?? ''}"`).join('\n'))
const app = await electron.launch({ args: ['.', `--user-data-dir=${data}`] })
const page = await app.firstWindow()
await page.waitForSelector('text=把 PDF 拖到这里').catch(() => {})
const docs = (await page.evaluate(() => window.yi.library.list())).docs.filter((d) => names.includes(d.id))
console.log('文档', docs.length, '篇')
for (const d of docs) {
  const t0 = Date.now()
  for (let pass = 0; pass < 3; pass++) {
    const state = await page.evaluate(([i, f]) => window.yi.translate.load(i, f), [d.id, d.primary])
    const todo = state.rows.filter((r) => !r.verbatim && r.status !== 'done').length
    console.log(`${d.id.slice(15, 40)} 第 ${pass + 1} 轮：待译 ${todo} 段（共 ${state.rows.length}）`)
    if (!todo) break
    await page.evaluate(([i, f]) => new Promise((resolve, reject) => {
      const off = window.yi.translate.onEvent((e) => { if (e.id === i && e.file === f && e.type === 'end') { off(); resolve() } })
      window.yi.translate.start(i, f).catch(reject)
    }), [d.id, d.primary])
  }
  const st = await page.evaluate(([i, f]) => window.yi.translate.load(i, f), [d.id, d.primary])
  console.log(`  完成 ${Math.round((Date.now() - t0) / 1000)}s：未译 ${st.rows.filter((r) => !r.verbatim && r.status !== 'done').length}`)
  mkdirSync(out, { recursive: true })
  cpSync(join(lib, d.id), join(out, d.id), { recursive: true })
}
await app.close()
