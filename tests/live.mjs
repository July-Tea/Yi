// 实测：真实 Datalab + 真实模型，处理给定的 PDF，并把结果拷到输出目录。不属于 npm test（要花额度）。
// 用法：LIVE_LLM_KEY=… LIVE_LLM_BASE=… LIVE_LLM_MODEL=… node tests/live.mjs <输出目录> <pdf…>
// Datalab 的密钥从本机 Yi 的配置读取，文档库用临时目录，不碰真实文档库。
import { _electron as electron } from 'playwright-core'
import { copyFileSync, cpSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { parse } from 'dotenv'

const [out, ...pdfs] = process.argv.slice(2)
if (!out || !pdfs.length) throw new Error('用法：node tests/live.mjs <输出目录> <pdf…>')
const mine = parse(readFileSync(join(homedir(), 'Library/Application Support/Yi/.env'), 'utf8'))
const data = mkdtempSync(join(tmpdir(), 'yi-live-'))
const lib = join(data, 'lib')
const env = {
  DATALAB_API_KEY: mine.DATALAB_API_KEY, DATALAB_PIPELINE_ID: mine.DATALAB_PIPELINE_ID,
  LLM_BASE_URL: process.env.LIVE_LLM_BASE, LLM_MODEL: process.env.LIVE_LLM_MODEL, LLM_API_KEY: process.env.LIVE_LLM_KEY,
  SUPERVISOR_MODEL: process.env.LIVE_SUPERVISOR_MODEL ?? '', VISION_REVIEW: process.env.LIVE_VISION ?? '1',
  LLM_CHUNK_PARAGRAPHS: '10', LIBRARY_DIR: lib, CONVERT_CONCURRENCY: process.env.LIVE_CONCURRENCY ?? '2'
}
writeFileSync(join(data, '.env'), Object.entries(env).map(([k, v]) => `${k}="${v ?? ''}"`).join('\n'))
const app = await electron.launch({ args: ['.', `--user-data-dir=${data}`] })
const page = await app.firstWindow()
await page.waitForSelector('text=把 PDF 拖到这里')
const t0 = Date.now()
const { ids } = await page.evaluate((p) => window.yi.convert.startMany(p), pdfs)
console.log('已入队', ids.length, '篇')
// 管道：每篇转换完成就立刻翻译；转换失败的自动重试（最多 2 次，已清洗的块有缓存，不会重做）；翻译失败的段落补跑（最多 2 轮）。
const retried = {}
const translating = new Map()
const translate = async (d) => {
  for (let pass = 0; pass < 3; pass++) {
    const state = await page.evaluate(([i, f]) => window.yi.translate.load(i, f), [d.id, d.primary])
    const todo = state.rows.filter((r) => !r.verbatim && r.status !== 'done').length
    if (!todo) return
    console.log(`\n翻译 ${d.id.slice(15, 40)} 第 ${pass + 1} 轮：待译 ${todo} 段`)
    await page.evaluate(([i, f]) => new Promise((resolve, reject) => {
      const off = window.yi.translate.onEvent((e) => { if (e.id === i && e.file === f && e.type === 'end') { off(); resolve() } })
      window.yi.translate.start(i, f).catch(reject)
    }), [d.id, d.primary])
  }
}
for (;;) {
  const docs = (await page.evaluate(() => window.yi.library.list())).docs.filter((d) => ids.includes(d.id))
  for (const d of docs) {
    if (d.stage === 'failed' && (retried[d.id] ?? 0) < 2) {
      retried[d.id] = (retried[d.id] ?? 0) + 1
      console.log(`\n转换失败，重试第 ${retried[d.id]} 次：${d.id.slice(15, 40)} ${String(d.error).slice(0, 80)}`)
      await page.evaluate((i) => window.yi.convert.retry(i), d.id)
    }
    if (d.stage === 'ready' && process.env.LIVE_TRANSLATE !== '0' && !translating.has(d.id)) translating.set(d.id, translate(d))
  }
  const line = docs.map((d) => d.stage).join(' ')
  process.stdout.write(`\r[${Math.round((Date.now() - t0) / 1000)}s] ${line}   `)
  const settled = docs.every((d) => d.stage === 'ready' || (d.stage === 'failed' && (retried[d.id] ?? 0) >= 2))
  if (settled) break
  await new Promise((r) => setTimeout(r, 3000))
}
await Promise.all(translating.values())
console.log()
mkdirSync(out, { recursive: true })
const docs = (await page.evaluate(() => window.yi.library.list())).docs.filter((d) => ids.includes(d.id))
for (const d of docs) {
  const dest = join(out, basename(d.id))
  cpSync(join(lib, d.id), dest, { recursive: true })
  const st = d.stage === 'ready' ? await page.evaluate(([i, f]) => window.yi.translate.load(i, f), [d.id, d.primary]) : null
  const left = st ? st.rows.filter((r) => !r.verbatim && r.status !== 'done').length : '-'
  console.log(d.stage, JSON.stringify(d.title), d.error ?? '', '未译段落', left, '→', dest)
}
await app.close()
