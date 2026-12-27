// 性能基准（先 build）：自造一篇超长论文和一个大文档库，量各个场景。用法：node tests/bench.mjs [场景片段…]；RUNS=3 取中位数。
// 只报数字，不判对错；数据都在临时目录里。
import { launch as launchApp } from './launch.mjs'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import sharp from 'sharp'

const wanted = process.argv.slice(2)
const RUNS = Number(process.env.RUNS) || 3
const N = 1500
const WORDS = ['network', 'signal', 'panel', 'sample', 'growth', 'cohort', 'region', 'policy', 'market', 'survey', 'estimate', 'node', 'variance', 'treatment', 'equilibrium', 'observed']
const words = (i, n) => Array.from({ length: n }, (_, k) => WORDS[(i * 7 + k * 5 + ((i * k) % 11)) % WORDS.length]).join(' ')
const block = (i) => {
  if (i === 0) return '# Bench paper'
  if (i % 25 === 0) return `## Section ${i / 25}`
  if (i % 12 === 5) return `![](assets/p${((i - 5) / 12) % 120}.png)`
  if (i % 12 === 6) return `> **Figure ${(i - 6) / 12 + 1}.** ${words(i, 12)}.`
  if (i % 10 === 7) return `$$\\hat{\\beta}_{${i}} = \\left(\\sum_{j=1}^{n} x_{j} x_{j}^{\\top}\\right)^{-1} \\sum_{j=1}^{n} x_{j} y_{j} + \\frac{\\alpha^{${i}}}{\\sqrt{1 - \\rho^2}} \\int_0^1 f(t)\\,dt$$`
  if (i % 45 === 13) return ['| Variable | Model 1 | Model 2 | Model 3 | Model 4 |', '| --- | --- | --- | --- | --- |', ...Array.from({ length: 14 }, (_, r) => `| ${WORDS[(i + r) % 16]} ${r} | 0.${i}${r} | 1.${r}2 | ${r}.31 | (0.0${r}) |`)].join('\n')
  return `Item${i} opens with $\\beta_{${i}}$ and ${words(i, 60)} (Smith, ${1980 + (i % 40)}), where **${WORDS[i % 16]}** and $x_{${i}}^2$ follow ${words(i + 3, 24)}.`
}
const blocks = Array.from({ length: N }, (_, i) => block(i))
const PAGES = 300
function makePdf() {
  const pages = Array.from({ length: PAGES }, (_, p) => Array.from({ length: 46 }, (_, l) => `BT /F1 10 Tf 60 ${740 - l * 14} Td (Page ${p + 1} line ${l} ${words(p * 46 + l, 9)}) Tj ET`).join('\n'))
  const objs = ['<< /Type /Catalog /Pages 2 0 R >>', `<< /Type /Pages /Count ${PAGES} /Kids [${pages.map((_, i) => `${4 + i * 2} 0 R`).join(' ')}] >>`, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>']
  pages.forEach((c, i) => objs.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents ${5 + i * 2} 0 R >>`, `<< /Length ${c.length} >>\nstream\n${c}\nendstream`))
  let out = '%PDF-1.4\n'
  const at = objs.map((o, i) => { const p = out.length; out += `${i + 1} 0 obj\n${o}\nendobj\n`; return p })
  const xref = out.length
  return out + `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${at.map((p) => String(p).padStart(10, '0') + ' 00000 n \n').join('')}trailer << /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`
}

/** 夹具只造一次，反复用 */
const FIX = join(tmpdir(), 'yi-bench-fixture-2')
if (!existsSync(join(FIX, 'ok'))) {
  rmSync(FIX, { recursive: true, force: true })
  const big = join(FIX, 'lib', 'big')
  mkdirSync(join(big, 'assets'), { recursive: true })
  const text = blocks.join('\n\n') + '\n'
  writeFileSync(join(big, 'in.md'), text)
  writeFileSync(join(big, '00_original.pdf'), makePdf(), 'latin1')
  writeFileSync(join(big, 'document.json'), JSON.stringify({ title: 'Bench big', stage: 'ready', updated: '2026-02-02T00:00:00.000Z' }))
  const hash = (t) => createHash('sha256').update(t).digest('hex').slice(0, 16)
  const entries = blocks.map((source) => (/^(?:!\[|\$\$)/.test(source) ? null : { hash: hash(source), text: source.replace(/\b(?:network|signal|panel|sample|growth|cohort|region|policy|market|survey|estimate|node|variance|treatment|equilibrium|observed)\b/g, '样本网络'), manual: true }))
  writeFileSync(join(big, 'in.yi.json'), JSON.stringify({ language: '简体中文', model: 'mock', total: entries.filter(Boolean).length, entries }))
  writeFileSync(join(big, 'annotations.json'), JSON.stringify(Array.from({ length: 80 }, (_, k) => {
    const i = k * 18 + 2
    const plain = (blocks[i].match(/[a-z ]{40,60}(?= )/) ?? ['Item'])[0].trim()
    return { id: 'm' + k, quote: plain, prefix: '', suffix: '', pos: i / N, side: 'source', by: 'me', color: 'yellow', at: '2026-01-01T00:00:00.000Z', comments: k % 3 ? [] : [{ id: 'c' + k, by: 'me', text: '想一想这里', at: '2026-01-01T00:00:00.000Z' }] }
  })))
  await Promise.all(Array.from({ length: 120 }, (_, i) => sharp({ create: { width: 1800, height: 1200, channels: 3, noise: { type: 'gaussian', mean: 120 + i, sigma: 18 } } }).png({ compressionLevel: 3 }).toFile(join(big, 'assets', `p${i}.png`))))
  for (let d = 0; d < 80; d++) {
    const f = join(FIX, 'lib', 'small' + d)
    mkdirSync(f)
    writeFileSync(join(f, 'document.json'), JSON.stringify({ title: `Small ${d}`, stage: 'ready', updated: new Date(1.7e12 + d * 1e6).toISOString() }))
    writeFileSync(join(f, 'in.md'), Array.from({ length: 60 }, (_, i) => (i ? `Doc${d} ${block(i * 3 + 1)}` : `# Small ${d}`)).join('\n\n') + '\n')
  }
  writeFileSync(join(FIX, 'ok'), '')
}

const { cpSync } = await import('node:fs')
const data = mkdtempSync(join(tmpdir(), 'yi-bench-'))
cpSync(join(FIX, 'lib'), join(data, 'lib'), { recursive: true, mode: 2 /* 写时复制 */ })
const env = { LIBRARY_DIR: join(data, 'lib'), LLM_API_KEY: '', AGENT_API_KEY: '' }
const results = {}
const note = (name, value) => (results[name] ??= []).push(value)
const on = (name) => !wanted.length || wanted.some((w) => name.includes(w))

let app, page, cdp
const start = async () => {
  const t = performance.now()
  app = await launchApp(data, env)
  page = await app.firstWindow()
  await page.waitForSelector('[data-doc="small79"]')
  const seen = performance.now() - t
  page.setDefaultTimeout(30000)
  cdp = await page.context().newCDPSession(page)
  await cdp.send('Performance.enable')
  await page.evaluate(() => {
    window.__long = []
    new PerformanceObserver((l) => window.__long.push(...l.getEntries().map((e) => ({ at: e.startTime, ms: e.duration })))).observe({ type: 'longtask', buffered: true })
  })
  return seen
}
/** PROFILE=名字片段：打印这一步的 CPU 剖析（配合不压缩的构建看） */
const probe = async (name, run) => {
  if (!process.env.PROFILE || !name.includes(process.env.PROFILE)) return run()
  const read = async () => Object.fromEntries((await cdp.send('Performance.getMetrics')).metrics.map((m) => [m.name, m.value]))
  await cdp.send('Profiler.enable'); await cdp.send('Profiler.setSamplingInterval', { interval: 500 })
  const before = await read()
  await cdp.send('Profiler.start')
  const r = await run()
  const { profile } = await cdp.send('Profiler.stop')
  const after = await read()
  console.log(`\n== ${name}`, ['ScriptDuration', 'LayoutDuration', 'RecalcStyleDuration', 'TaskDuration', 'LayoutCount', 'RecalcStyleCount'].map((k) => `${k} ${(after[k] - before[k]).toFixed(2)}`).join('  '))
  const at = new Map(profile.nodes.map((n) => [n.id, n])), self = new Map(), total = new Map(), up = new Map()
  for (const n of profile.nodes) for (const c of n.children ?? []) up.set(c, n.id)
  profile.samples.forEach((id, i) => {
    const ms = profile.timeDeltas[i] / 1000, seen = new Set()
    const label = (n) => `${n.callFrame.functionName || '(匿名)'} ${n.callFrame.url.split('/').at(-1)}:${n.callFrame.lineNumber + 1}`
    self.set(label(at.get(id)), (self.get(label(at.get(id))) ?? 0) + ms)
    for (let n = id; n !== undefined; n = up.get(n)) { const l = label(at.get(n)); if (!seen.has(l)) { seen.add(l); total.set(l, (total.get(l) ?? 0) + ms) } }
  })
  const top = (m, n) => [...m].filter(([l]) => !/^\((?:root|idle|program)/.test(l)).sort((a, b) => b[1] - a[1]).slice(0, n).map(([l, v]) => `  ${v.toFixed(0).padStart(6)} ${l}`).join('\n')
  console.log('自身\n' + top(self, 22) + '\n合计\n' + top(total, 45))
  return r
}
/** 做一件事：到 done 成立并画出来要多久；之后 1.5 秒内最长的一次卡顿、卡顿总时长 */
const act = async (name, arg, fn, done) => {
  const r = await probe(name, () => page.evaluate(async ([fnText, doneText, arg, settle]) => {
    const fn = (0, eval)('(' + fnText + ')'), ok = (0, eval)('(' + doneText + ')')
    window.__long.length = 0
    const frame = () => new Promise(requestAnimationFrame)
    const t = performance.now()
    await fn(arg)
    const limit = t + 25000
    while (!ok(arg)) { if (performance.now() > limit) throw new Error('超时：' + doneText); await frame() }
    await frame(); await new Promise((r) => { const c = new MessageChannel(); c.port1.onmessage = r; c.port2.postMessage(0) })
    const shown = performance.now() - t
    await new Promise((r) => setTimeout(r, settle))
    const long = window.__long.filter((e) => e.at >= t - 1)
    return { shown, worst: Math.max(0, ...long.map((e) => e.ms)), block: long.reduce((n, e) => n + Math.max(0, e.ms - 50), 0) }
  }, [String(fn), String(done), arg, Number(process.env.SETTLE ?? 1500)]))
  note(name, r.shown); note(name + ' · 最长卡顿', r.worst); note(name + ' · 卡顿合计', r.block)
}
/** 边做边数帧：掉了多少帧、最长一帧 */
const frames = async (name, arg, fn) => {
  const r = await probe(name, () => page.evaluate(async ([fnText, arg]) => {
    const fn = (0, eval)('(' + fnText + ')')
    const box = (0, eval)('(' + arg.find + ')')()
    const times = []
    let live = true
    let last = performance.now()
    const tick = (t) => { times.push(t - last); last = t; if (live) requestAnimationFrame(tick) }
    await new Promise((r) => requestAnimationFrame((t) => { last = t; r() }))
    requestAnimationFrame(tick)
    await fn(box, arg)
    live = false
    const list = times.slice(1).sort((a, b) => a - b)
    return { p95: list[Math.floor(list.length * 0.95)], max: list.at(-1), slow: list.filter((x) => x > 25).length, n: list.length }
  }, [String(fn), arg]))
  note(name + ' · p95 帧', r.p95); note(name + ' · 最长帧', r.max); note(name + ' · 慢帧', r.slow)
}
const scroller = `() => { const list = [...document.querySelectorAll('[data-place], [data-pdf-scroller]')]; return list.at(-1) }`
const scrollThrough = async (box, { px, n }) => {
  for (let i = 0; i < n; i++) { box.scrollTop += px; await new Promise(requestAnimationFrame) }
}
const clickTab = (name) => { const t = [...document.querySelectorAll('[role=tab]')].find((e) => e.textContent === name); t.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 })); t.click() }
const openDoc = (id) => document.querySelector(`[data-doc="${id}"] button`).click()

for (let run = 0; run < RUNS; run++) {
  await page?.evaluate(() => 0).catch(() => {})
  note('冷启动：列表出现', await start())
  const boot = await page.evaluate(() => ({ fcp: performance.getEntriesByName('first-contentful-paint')[0]?.startTime ?? 0, long: window.__long.reduce((n, e) => n + e.ms, 0) }))
  note('冷启动：页面首次绘制', boot.fcp); note('冷启动：页面长任务合计', boot.long)
  // 主进程在启动后头 2 秒里被占住多久
  const lag = await app.evaluate(async () => { let worst = 0, sum = 0, last = performance.now(); const end = last + 2000; while (last < end) { await new Promise((r) => setTimeout(r, 4)); const now = performance.now(); const over = now - last - 6; if (over > 10) { sum += over; worst = Math.max(worst, over) } last = now } return { worst, sum } })
  note('启动后主进程被占：最长', lag.worst); note('启动后主进程被占：合计', lag.sum)

  if (on('编辑') || on('切换') || on('预览') || on('文档')) {
    await page.evaluate(() => localStorage.setItem('yi.mode', 'edit'))
    await act('打开长文档（编辑）', 'big', openDoc, () => document.querySelectorAll('[data-src]').length > 5 && /Item1 /.test(document.querySelector('[data-place]')?.textContent ?? ''))
    await page.waitForTimeout(1500)
  }
  if (on('编辑')) {
    const heap = await cdp.send('Performance.getMetrics'); note('编辑页 DOM 节点', heap.metrics.find((m) => m.name === 'Nodes').value)
    await frames('滚动（编辑）', { find: scroller, px: 160, n: 180 }, scrollThrough)
    await frames('快速滚动（编辑）', { find: scroller, px: 2400, n: 60 }, scrollThrough)
    // 打字
    await page.evaluate((f) => { (0, eval)('(' + f + ')')().scrollTop = 0 }, scroller)
    await page.waitForTimeout(300)
    await page.locator('[data-src]').filter({ hasText: 'Item2 ' }).first().click()
    await page.waitForSelector('.cm-content')
    await page.keyboard.press('End')
    const typed = await page.evaluate(async () => {
      const wait = (ms) => new Promise((r) => setTimeout(r, ms))
      window.__keys = []
      const seen = new PerformanceObserver((l) => { for (const e of l.getEntries()) if (e.name === 'keydown' || e.name === 'input') window.__keys.push(e.duration) })
      seen.observe({ type: 'event', durationThreshold: 16 })
      window.__long.length = 0
      await wait(10)
      return performance.now()
    })
    await probe('打字', async () => { for (let i = 0; i < 40; i++) await page.keyboard.type('abcdefgh'[i % 8], { delay: 25 }) })
    await page.waitForTimeout(400)
    const keys = await page.evaluate(() => ({ worst: Math.max(16, ...window.__keys), long: window.__long.reduce((n, e) => n + e.ms, 0) }))
    void typed
    note('打字 40 键 · 最慢一键', keys.worst); note('打字 40 键 · 长任务合计', keys.long)
    await page.keyboard.press('Escape')
    await page.waitForTimeout(1200)
  }
  if (on('切换')) {
    await act('切到预览', '预览', clickTab, () => document.querySelectorAll('.reading-column .reading [data-line]').length > 20)
    await page.waitForTimeout(800)
    await act('切到翻译', '翻译', clickTab, () => document.querySelectorAll('[data-pair]').length > 5)
    await page.waitForTimeout(800)
    await frames('滚动（翻译）', { find: scroller, px: 160, n: 180 }, scrollThrough)
    await act('切到原文', '原文', clickTab, () => document.querySelectorAll('.yi-inline [data-block]').length > 5 && !!document.querySelector('[data-page] canvas'))
    await page.waitForTimeout(1200)
    await frames('滚动 PDF', { find: `() => document.querySelector('[data-page]').closest('.overflow-auto')`, px: 160, n: 180 }, scrollThrough)
    await page.waitForTimeout(400)
    await act('切回编辑', '编辑', clickTab, () => !document.querySelector('.yi-inline') && document.querySelectorAll('[data-place="src"] [data-src]').length > 5)
    await page.waitForTimeout(800)
    await act('再切到预览', '预览', clickTab, () => document.querySelectorAll('.reading-column .reading [data-line]').length > 20)
    await page.waitForTimeout(500)
  }
  if (on('预览')) {
    await act('打开预览', '预览', clickTab, () => document.querySelectorAll('.reading-column .reading [data-line]').length > 20)
    await page.waitForTimeout(800)
    await page.evaluate((f) => { (0, eval)('(' + f + ')')().scrollTop = 0 }, scroller)
    await frames('滚动（预览）', { find: scroller, px: 160, n: 180 }, scrollThrough)
    await frames('快速滚动（预览）', { find: scroller, px: 2400, n: 60 }, scrollThrough)
    await cdp.send('HeapProfiler.collectGarbage')
    const heap = await cdp.send('Performance.getMetrics'); note('预览 JS 堆 MB', heap.metrics.find((m) => m.name === 'JSHeapUsedSize').value / 1e6)
  }
  if (on('动画')) {
    for (const label of ['收起侧边栏', '右侧面板', '右侧面板', '目录']) {
      const b = page.locator(`button[aria-label*="${label === '收起侧边栏' ? '侧' : label}"]`).filter({ visible: true }).first()
      if (!(await b.count())) continue
      const h = await b.elementHandle()
      const r = await probe(`动画（${label}）`, () => page.evaluate(async (el) => {
        const times = []; let live = true, last = 0
        const tick = (t) => { if (last) times.push(t - last); last = t; if (live) requestAnimationFrame(tick) }
        const t0 = performance.now(); el.click(); requestAnimationFrame(tick)
        const sync = performance.now() - t0
        await new Promise((r) => setTimeout(r, 450)); live = false
        return { sync, max: Math.max(...times), slow: times.filter((x) => x > 25).length }
      }, h))
      note(`动画（${label}）· 最长帧`, r.max); note(`动画（${label}）· 慢帧`, r.slow)
      await page.waitForTimeout(400)
    }
  }
  if (on('文档')) {
    await page.evaluate(() => 0)
    await act('切到短文档', 'small79', openDoc, () => /Doc79/.test(document.querySelector('[data-place]')?.textContent ?? ''))
    await act('切到另一篇短文档', 'small78', openDoc, () => /Doc78/.test(document.querySelector('[data-place]')?.textContent ?? ''))
    await act('切回长文档', 'big', openDoc, () => /Item\d+ /.test(document.querySelector('[data-place]')?.textContent ?? '') && !/Doc78/.test(document.querySelector('[data-place]')?.textContent ?? ''))
  }
  await page.evaluate(() => localStorage.clear())
  await app.close()
}
const median = (l) => [...l].sort((a, b) => a - b)[l.length >> 1]
const out = Object.fromEntries(Object.entries(results).map(([k, v]) => [k, Math.round(median(v) * 10) / 10]))
if (process.env.OUT) writeFileSync(process.env.OUT, JSON.stringify(out, null, 1))
const old = process.env.BASE && existsSync(process.env.BASE) ? JSON.parse(readFileSync(process.env.BASE, 'utf8')) : null
for (const [k, v] of Object.entries(out)) console.log(k.padEnd(34, ' '), old ? `${old[k] ?? '—'} → ${v}` : v)
rmSync(data, { recursive: true, force: true })
