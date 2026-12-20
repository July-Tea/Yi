import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { CHUNK_PAGES, DEFAULT_MODE, SPLIT_ABOVE_PAGES, cancelInstall, clearChunkCache, joinChunks, planChunks, hasLlama, needsLlama, extractWithMarker, installMarker, isInstalling, killAll, lastLine, managedBinary, markerStatus, parseEngine, parseMode, resolveBinary, run, searchPath, uninstallMarker } from '../src/main/marker'

let dir: string
beforeAll(() => void (dir = mkdtempSync(join(tmpdir(), 'yi-markertest-'))))
afterAll(() => rmSync(dir, { recursive: true, force: true }))

const script = (name: string, body: string) => {
  const file = join(dir, name)
  writeFileSync(file, '#!/bin/bash\n' + body + '\n')
  chmodSync(file, 0o755)
  return file
}
const alive = (pid: number) => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}
const until = async (cond: () => boolean, ms = 5000) => {
  const t = Date.now()
  while (!cond()) {
    if (Date.now() - t > ms) throw new Error('等不到条件')
    await new Promise((r) => setTimeout(r, 25))
  }
}
const markerTmpDirs = () => readdirSync(tmpdir()).filter((n) => n.startsWith('yi-marker-'))

/** 假的 marker_single：像真的一样把结果写到 --output_dir/<名字>/<名字>.md，并记录收到的参数。 */
const fakeMarker = (extra = '') =>
  script(
    'marker_single_' + Math.random().toString(36).slice(2),
    `
pdf="$1"; shift
while [ $# -gt 0 ]; do
  case "$1" in
    --output_dir) out="$2"; shift 2;;
    *) args="$args $1"; shift;;
  esac
done
echo "$args" > "${dir}/last-args.txt"
stem=$(basename "$pdf" .pdf)
mkdir -p "$out/$stem"
${extra || `printf '# Title\\n\\n![](_page_0_Figure_1.jpeg)\\n\\n$$x^2$$\\n' > "$out/$stem/$stem.md"; printf 'JPEGDATA' > "$out/$stem/_page_0_Figure_1.jpeg"; printf '{}' > "$out/$stem/${'$'}{stem}_meta.json"`}
`
  )

describe('小工具', () => {
  it('lastLine：取最后一行有内容的文字，进度条的 \\r 也算换行', () => {
    expect(lastLine('a\nb\n\n')).toBe('b')
    expect(lastLine('10%\r50%\r100%')).toBe('100%')
    expect(lastLine('')).toBe('')
  })
  it('searchPath：补上 Homebrew 等常见目录且不重复', () => {
    const p = searchPath('/usr/bin:/opt/homebrew/bin')
    const parts = p.split(':')
    expect(parts).toContain('/opt/homebrew/bin')
    expect(parts.filter((x) => x === '/opt/homebrew/bin')).toHaveLength(1)
    expect(parts[0]).toBe('/usr/bin')
  })
  it('resolveBinary：自备路径优先，留空用 Yi 装的那份', () => {
    expect(resolveBinary('/h', ' /x/marker_single ')).toBe('/x/marker_single')
    expect(resolveBinary('/h', '')).toBe(managedBinary('/h'))
    expect(resolveBinary('/h')).toBe('/h/venv/bin/marker_single')
  })
  it('设置值不合法时回到默认：Datalab、均衡', () => {
    expect(parseEngine('marker')).toBe('marker')
    expect(parseEngine('whatever')).toBe('datalab')
    expect(parseEngine(undefined)).toBe('datalab')
    expect(parseMode('balanced')).toBe('balanced')
    expect(parseMode('no_ocr')).toBe('no_ocr')
    expect(parseMode('turbo')).toBe('balanced')
    expect(parseMode(3)).toBe('balanced')
    expect(DEFAULT_MODE).toBe('balanced')
    expect(parseMode('auto')).toBe('auto')
  })
})

describe('planChunks / joinChunks', () => {
  it('页数未知或不长：不分段', () => {
    expect(planChunks(undefined)).toEqual([{ range: '', from: 0, to: 0 }])
    expect(planChunks(1)).toHaveLength(1)
    expect(planChunks(SPLIT_ABOVE_PAGES)).toHaveLength(1)
    expect(planChunks(SPLIT_ABOVE_PAGES)[0].range).toBe('')
  })
  it('长文档：均匀分段，覆盖所有页、不重叠、没有零碎的尾巴', () => {
    for (const n of [41, 50, 80, 100, 123, 300, 777]) {
      const chunks = planChunks(n)
      expect(chunks.length).toBeGreaterThan(1)
      expect(chunks[0].from).toBe(0)
      expect(chunks.at(-1)!.to).toBe(n - 1)
      for (let i = 1; i < chunks.length; i++) expect(chunks[i].from).toBe(chunks[i - 1].to + 1)
      const sizes = chunks.map((c) => c.to - c.from + 1)
      expect(Math.max(...sizes)).toBeLessThanOrEqual(CHUNK_PAGES)
      expect(Math.max(...sizes) - Math.min(...sizes)).toBeLessThanOrEqual(Math.ceil(n / chunks.length))
      expect(chunks.map((c) => c.range)).toEqual(chunks.map((c) => `${c.from}-${c.to}`))
    }
    expect(planChunks(41).map((c) => c.range)).toEqual(['0-20', '21-40'])
  })
  it('joinChunks：正常情况下段与段之间空一行', () => {
    expect(joinChunks(['# A\n\nFirst.\n', 'Second.\n'])).toBe('# A\n\nFirst.\n\nSecond.\n')
    expect(joinChunks(['only'])).toBe('only\n')
    expect(joinChunks([])).toBe('\n')
  })
  it('joinChunks：一句话被分页切开（上一段没收住、下一段小写接着写）就接上', () => {
    expect(joinChunks(['The effect was\n', 'larger in the second group.\n'])).toBe('The effect was larger in the second group.\n')
  })
  it('joinChunks：不误接——上一段已收尾、下一段大写开头、或上一段是标题/表格/图片/公式', () => {
    expect(joinChunks(['Done.\n', 'next sentence.\n'])).toContain('\n\n')
    expect(joinChunks(['It was\n', 'Next Section\n'])).toContain('\n\n')
    for (const last of ['# Heading', '| a | b |', '![](x.jpeg)', '$$x$$', '- item', '> quote']) {
      expect(joinChunks([last + '\n', 'lowercase start\n'])).toBe(last + '\n\nlowercase start\n')
    }
  })
})

describe('llama.cpp 检测', () => {
  it('哪些模式需要 llama.cpp', () => {
    expect(needsLlama('balanced')).toBe(true)
    expect(needsLlama('vllm')).toBe(true)
    expect(needsLlama('fast')).toBe(false)
    expect(needsLlama('no_ocr')).toBe(false)
    expect(needsLlama('auto')).toBe(false)
  })
  it('认 LLAMA_CPP_BINARY 指向的可执行文件；指向不存在的文件时不算', async () => {
    const old = process.env.LLAMA_CPP_BINARY
    try {
      process.env.LLAMA_CPP_BINARY = script('fake-llama-server', 'exit 0')
      expect(await hasLlama()).toBe(true)
      process.env.LLAMA_CPP_BINARY = join(dir, 'no-such-llama')
      const found = await hasLlama() // 此时只能靠 PATH；结果取决于本机，只要求不抛错且为布尔值
      expect(typeof found).toBe('boolean')
    } finally {
      if (old === undefined) delete process.env.LLAMA_CPP_BINARY
      else process.env.LLAMA_CPP_BINARY = old
    }
  })
})

describe('extractWithMarker', () => {
  it('返回 Markdown 与图片；只取图片文件，不带上元数据', async () => {
    const before = markerTmpDirs().length
    const bin = fakeMarker()
    const pdf = join(dir, 'paper.pdf')
    writeFileSync(pdf, '%PDF')
    const r = await extractWithMarker(pdf, { binary: bin, mode: 'auto' })
    expect(r.markdown).toContain('# Title')
    expect(r.markdown).toContain('![](_page_0_Figure_1.jpeg)')
    expect(Object.keys(r.images)).toEqual(['_page_0_Figure_1.jpeg'])
    expect(r.images['_page_0_Figure_1.jpeg'].toString()).toBe('JPEGDATA')
    expect(markerTmpDirs().length).toBe(before) // 临时目录已清理
  })

  it('模式为自动时不传 --mode，其他模式原样传给 Marker；输出格式固定为 markdown', async () => {
    const bin = fakeMarker()
    const pdf = join(dir, 'm.pdf')
    writeFileSync(pdf, '%PDF')
    await extractWithMarker(pdf, { binary: bin, mode: 'auto' })
    const auto = readFileSync(join(dir, 'last-args.txt'), 'utf8')
    expect(auto).not.toContain('--mode')
    expect(auto).toContain('--output_format markdown')
    await extractWithMarker(pdf, { binary: bin, mode: 'balanced' })
    expect(readFileSync(join(dir, 'last-args.txt'), 'utf8')).toContain('--mode balanced')
  })

  it('路径里有空格和中文也能转', async () => {
    const bin = fakeMarker()
    const folder = join(dir, '带 空格 的目录')
    mkdirSync(folder)
    const pdf = join(folder, '论文 一.pdf')
    writeFileSync(pdf, '%PDF')
    const r = await extractWithMarker(pdf, { binary: bin, mode: 'fast' })
    expect(r.markdown).toContain('# Title')
  })

  it('找不到 Marker：给出能照着做的提示', async () => {
    await expect(extractWithMarker('/x.pdf', { binary: join(dir, 'nope'), mode: 'auto' })).rejects.toThrow(/设置 → 服务/)
  })

  it('进程失败：报出退出码和最后一行输出，并清理临时目录', async () => {
    const before = markerTmpDirs().length
    const bin = script('failing', 'echo "loading"; echo "CUDA out of memory" >&2; exit 3')
    await expect(extractWithMarker('/x.pdf', { binary: bin, mode: 'auto' })).rejects.toThrow(/退出码 3.*CUDA out of memory/)
    expect(markerTmpDirs().length).toBe(before)
  })

  it('没有生成 Markdown 或内容为空：明确报错', async () => {
    const none = script('none', 'exit 0')
    await expect(extractWithMarker('/x.pdf', { binary: none, mode: 'auto' })).rejects.toThrow(/没有生成 Markdown/)
    const empty = fakeMarker(`printf '  \\n' > "$out/$stem/$stem.md"`)
    await expect(extractWithMarker(join(dir, 'e.pdf'), { binary: empty, mode: 'auto' })).rejects.toThrow(/为空/)
  })

  it('没有图片也行（快速模式常见）', async () => {
    const bin = fakeMarker(`printf 'only text\\n' > "$out/$stem/$stem.md"`)
    const r = await extractWithMarker(join(dir, 'noimg.pdf'), { binary: bin, mode: 'fast' })
    expect(r.images).toEqual({})
    expect(r.markdown).toBe('only text\n')
  })

  it('取消：杀掉整个进程组（含它拉起的子进程），临时目录清理干净', async () => {
    const before = markerTmpDirs().length
    const pidFile = join(dir, 'child.pid')
    const bin = script('hanging', `sleep 300 & echo $! > "${pidFile}"; wait`)
    const controller = new AbortController()
    const task = extractWithMarker('/x.pdf', { binary: bin, mode: 'auto', signal: controller.signal })
    const settled = task.then(() => 'ok', (e) => e as Error)
    await until(() => existsSync(pidFile) && readFileSync(pidFile, 'utf8').trim() !== '')
    const child = Number(readFileSync(pidFile, 'utf8'))
    expect(alive(child)).toBe(true)
    controller.abort(new Error('已取消'))
    const err = await settled
    expect((err as Error).message).toBe('已取消')
    await until(() => !alive(child)) // 孙进程也没了
    expect(markerTmpDirs().length).toBe(before)
  })

  it('开始前就已取消：不启动进程', async () => {
    const marker = join(dir, 'should-not-run')
    const bin = script('never', `touch "${marker}"`)
    const c = new AbortController()
    c.abort(new Error('已取消'))
    await expect(extractWithMarker('/x.pdf', { binary: bin, mode: 'auto', signal: c.signal })).rejects.toThrow('已取消')
    expect(existsSync(marker)).toBe(false)
  })

  it('超时：终止并提示', async () => {
    const bin = script('slow', 'sleep 30')
    await expect(extractWithMarker('/x.pdf', { binary: bin, mode: 'auto', timeoutMs: 200 })).rejects.toThrow(/超过/)
  })

  it('转换过程中把最近一行输出报给界面', async () => {
    const bin = fakeMarker(`echo "Fetching 30 files" >&2; printf 'x\\n' > "$out/$stem/$stem.md"`)
    const lines: string[] = []
    await extractWithMarker(join(dir, 'l.pdf'), { binary: bin, mode: 'auto', onLine: (l) => lines.push(l) })
    expect(lines.join('|')).toContain('Fetching 30 files')
  })

  it('正常结束后不留后台进程：它自己拉起又没关掉的子进程也会被结束', async () => {
    for (let i = 0; i < 5; i++) {
      const childFile = join(dir, `stray${i}.pid`)
      const bin = script(`stray${i}`, `sleep 300 >/dev/null 2>&1 & echo $! > "${childFile}"; exit 0`)
      const r = await run(bin, [])
      expect(r.code).toBe(0)
      await until(() => existsSync(childFile) && readFileSync(childFile, 'utf8').trim() !== '')
      await until(() => !alive(Number(readFileSync(childFile, 'utf8'))))
    }
  })

  it('killAll：应用退出时结束所有还在跑的进程，包括它的子进程', async () => {
    for (let i = 0; i < 8; i++) {
      const pidFile = join(dir, `kill${i}.pid`)
      const childFile = join(dir, `kill${i}.child`)
      const bin = script(`longrun${i}`, `echo $$ > "${pidFile}"; sleep 300 & echo $! > "${childFile}"; wait`)
      const task = run(bin, [], { timeoutMs: 60_000 }).then(() => 'done', () => 'killed')
      const read = (f: string) => (existsSync(f) ? readFileSync(f, 'utf8').trim() : '')
      await until(() => read(pidFile) !== '' && read(childFile) !== '')
      const pid = Number(read(pidFile))
      const child = Number(read(childFile))
      killAll()
      await until(() => !alive(pid) && !alive(child))
      await task
    }
  })

  it('killAll：进程正在拉起子进程的瞬间被杀，新子进程也不会漏网', async () => {
    for (let i = 0; i < 12; i++) {
      const pidFile = join(dir, `race${i}.pid`)
      const childFile = join(dir, `race${i}.child`)
      // 先报告自己，再立刻去拉子进程：杀的时机正好卡在两者之间
      const bin = script(`race${i}`, `echo $$ > "${pidFile}"; sleep 300 & echo $! > "${childFile}"; wait`)
      const task = run(bin, [], { timeoutMs: 60_000 }).then(() => 'done', () => 'killed')
      await until(() => existsSync(pidFile) && readFileSync(pidFile, 'utf8').trim() !== '')
      killAll()
      await task
      await new Promise((r) => setTimeout(r, 350)) // 等扫尾几轮跑完
      const child = existsSync(childFile) ? Number(readFileSync(childFile, 'utf8').trim()) : 0
      if (child) expect(alive(child)).toBe(false)
    }
  }, 30_000)
})

/** 假的分段 Marker：按 --page_range 产出带绝对页码的图片；可以在指定页开头的那一段失败，并记录每次调用。 */
const chunkedMarker = () => {
  const calls = join(dir, 'calls-' + Math.random().toString(36).slice(2) + '.log')
  const failFile = calls + '.fail'
  const bin = script(
    'chunked_' + Math.random().toString(36).slice(2),
    `
pdf="$1"; shift
while [ $# -gt 0 ]; do
  case "$1" in
    --output_dir) out="$2"; shift 2;;
    --page_range) range="$2"; shift 2;;
    *) shift;;
  esac
done
echo "\${range:-all}" >> "${calls}"
if [ -f "${failFile}" ] && [ "$range" = "$(cat ${failFile})" ]; then echo "boom at $range" >&2; exit 4; fi
from=\${range%-*}
stem=$(basename "$pdf" .pdf)
mkdir -p "$out/$stem"
printf 'Text of pages %s\n\n![](_page_%s_Figure_0.jpeg)\n' "$range" "$from" > "$out/$stem/$stem.md"
printf "IMG$from" > "$out/$stem/_page_\${from}_Figure_0.jpeg"
`
  )
  return {
    bin,
    calls: () => (existsSync(calls) ? readFileSync(calls, 'utf8').trim().split('\n').filter(Boolean) : []),
    failAt: (range: string | null) => (range ? writeFileSync(failFile, range) : rmSync(failFile, { force: true }))
  }
}

describe('分段提取：断点续传与进度', () => {
  const pdf = () => {
    const f = join(dir, 'long.pdf')
    writeFileSync(f, '%PDF')
    return f
  }
  const cache = () => join(mkdtempSync(join(dir, 'cache-')), '.marker-chunks')

  it('长文档分段提取、结果合并，每段完成回报一次进度', async () => {
    const m = chunkedMarker()
    const progress: number[][] = []
    const r = await extractWithMarker(pdf(), { binary: m.bin, mode: 'fast', pageCount: 90, chunkPages: 30, cacheDir: cache(), onProgress: (p) => progress.push([p.pages, p.total, p.chunk, p.chunks]) })
    expect(m.calls()).toEqual(['0-29', '30-59', '60-89'])
    expect(progress).toEqual([[30, 90, 1, 3], [60, 90, 2, 3], [90, 90, 3, 3]])
    expect(r.markdown).toContain('pages 0-29')
    expect(r.markdown).toContain('pages 60-89')
    expect(r.markdown.indexOf('0-29')).toBeLessThan(r.markdown.indexOf('30-59'))
    expect(Object.keys(r.images).sort()).toEqual(['_page_0_Figure_0.jpeg', '_page_30_Figure_0.jpeg', '_page_60_Figure_0.jpeg'])
    expect(r.images['_page_30_Figure_0.jpeg'].toString()).toBe('IMG30')
  })

  it('中途失败后重试：已完成的段直接沿用，只做剩下的', async () => {
    const m = chunkedMarker()
    const cacheDir = cache()
    m.failAt('30-59')
    await expect(extractWithMarker(pdf(), { binary: m.bin, mode: 'fast', pageCount: 90, chunkPages: 30, cacheDir })).rejects.toThrow(/退出码 4.*boom at 30-59/)
    expect(m.calls()).toEqual(['0-29', '30-59'])
    expect(readdirSync(cacheDir).filter((n) => n.endsWith('.partial'))).toEqual([]) // 半截结果不留
    m.failAt(null)
    const seen: number[] = []
    const r = await extractWithMarker(pdf(), { binary: m.bin, mode: 'fast', pageCount: 90, chunkPages: 30, cacheDir, onProgress: (p) => seen.push(p.pages) })
    expect(m.calls()).toEqual(['0-29', '30-59', '30-59', '60-89']) // 第一段没有重做
    expect(seen).toEqual([30, 60, 90]) // 沿用的段也计入进度，进度条从上次的位置继续
    expect(Object.keys(r.images)).toHaveLength(3)
  })

  it('中途取消：已完成的段保留，正在做的那段不留半截', async () => {
    const m = chunkedMarker()
    const cacheDir = cache()
    const c = new AbortController()
    const task = extractWithMarker(pdf(), { binary: m.bin, mode: 'fast', pageCount: 90, chunkPages: 30, cacheDir, signal: c.signal, onProgress: (p) => p.chunk === 1 && c.abort(new Error('已取消')) })
    await expect(task).rejects.toThrow('已取消')
    expect(m.calls()).toEqual(['0-29'])
    expect(existsSync(join(cacheDir, 'chunk-000', '.done'))).toBe(true)
    expect(existsSync(join(cacheDir, 'chunk-001'))).toBe(false)
    await extractWithMarker(pdf(), { binary: m.bin, mode: 'fast', pageCount: 90, chunkPages: 30, cacheDir })
    expect(m.calls()).toEqual(['0-29', '30-59', '60-89'])
  })

  it('模式或页数变了：作废旧缓存，全部重做', async () => {
    const m = chunkedMarker()
    const cacheDir = cache()
    await extractWithMarker(pdf(), { binary: m.bin, mode: 'fast', pageCount: 90, chunkPages: 30, cacheDir })
    await extractWithMarker(pdf(), { binary: m.bin, mode: 'balanced', pageCount: 90, chunkPages: 30, cacheDir })
    expect(m.calls()).toHaveLength(6)
    await extractWithMarker(pdf(), { binary: m.bin, mode: 'balanced', pageCount: 120, chunkPages: 30, cacheDir })
    expect(m.calls()).toHaveLength(6 + 4)
  })

  it('同样的设置再来一次：全部沿用，不启动 Marker', async () => {
    const m = chunkedMarker()
    const cacheDir = cache()
    await extractWithMarker(pdf(), { binary: m.bin, mode: 'fast', pageCount: 90, chunkPages: 30, cacheDir })
    await extractWithMarker(pdf(), { binary: m.bin, mode: 'fast', pageCount: 90, chunkPages: 30, cacheDir })
    expect(m.calls()).toHaveLength(3)
  })

  it('某段缺少 .done（上次崩在写入中途）：不信它，重做', async () => {
    const m = chunkedMarker()
    const cacheDir = cache()
    await extractWithMarker(pdf(), { binary: m.bin, mode: 'fast', pageCount: 90, chunkPages: 30, cacheDir })
    rmSync(join(cacheDir, 'chunk-001', '.done'))
    await extractWithMarker(pdf(), { binary: m.bin, mode: 'fast', pageCount: 90, chunkPages: 30, cacheDir })
    expect(m.calls()).toEqual(['0-29', '30-59', '60-89', '30-59'])
  })

  it('短文档或页数未知：整本一次处理，不建缓存、不回报进度', async () => {
    const m = chunkedMarker()
    const cacheDir = cache()
    const seen: number[] = []
    await extractWithMarker(pdf(), { binary: m.bin, mode: 'fast', pageCount: 20, cacheDir, onProgress: (p) => seen.push(p.pages) })
    await extractWithMarker(pdf(), { binary: m.bin, mode: 'fast', cacheDir })
    expect(m.calls()).toEqual(['all', 'all'])
    expect(seen).toEqual([])
    expect(existsSync(cacheDir)).toBe(false)
  })

  it('没给缓存目录就不分段（无法续传，不如整本做完）', async () => {
    const m = chunkedMarker()
    await extractWithMarker(pdf(), { binary: m.bin, mode: 'fast', pageCount: 200, chunkPages: 30 })
    expect(m.calls()).toEqual(['all'])
  })

  it('clearChunkCache：删掉缓存目录，没有也不报错', async () => {
    const m = chunkedMarker()
    const cacheDir = cache()
    await extractWithMarker(pdf(), { binary: m.bin, mode: 'fast', pageCount: 90, chunkPages: 30, cacheDir })
    await clearChunkCache(cacheDir)
    expect(existsSync(cacheDir)).toBe(false)
    await clearChunkCache(cacheDir)
  })
})

describe('markerStatus', () => {
  it('已安装：能读出版本；自备路径标记为非托管', async () => {
    const bin = script('versioned', 'echo "marker-pdf, version 2.2.1"')
    const s = await markerStatus(join(dir, 'nohome'), bin)
    expect(s).toMatchObject({ installed: true, managed: false, version: '2.2.1', installing: false, binary: bin })
    expect(typeof s.llama).toBe('boolean')
  })
  it('未安装：installed 为 false，且默认指向 Yi 自己的目录', async () => {
    const home = join(dir, 'empty-home')
    const s = await markerStatus(home)
    expect(s.installed).toBe(false)
    expect(s.managed).toBe(true)
    expect(s.binary).toBe(managedBinary(home))
    expect(s.version).toBeUndefined()
  })
  it('自备路径不存在：判为不可用，不会假装已安装', async () => {
    expect((await markerStatus(dir, join(dir, 'missing'))).installed).toBe(false)
  })
  it('不取版本时不会启动 Marker', async () => {
    const touched = join(dir, 'version-touched')
    const bin = script('noversion', `touch "${touched}"; echo "marker-pdf, version 9.9.9"`)
    const s = await markerStatus(dir, bin, false)
    expect(s.installed).toBe(true)
    expect(s.version).toBeUndefined()
    expect(existsSync(touched)).toBe(false)
  })
})

/** 假的 uv：venv 建目录和 python，pip install 放一个 marker_single。 */
const fakeUv = (behaviour: { failAt?: 'venv' | 'pip'; sleepPip?: boolean } = {}) =>
  script(
    'uv_' + Math.random().toString(36).slice(2),
    `
case "$1" in
  venv) ${behaviour.failAt === 'venv' ? 'echo "no python 3.12" >&2; exit 2' : 'mkdir -p "$4/bin"; touch "$4/bin/python"; chmod +x "$4/bin/python"; echo "Using Python 3.12"'};;
  pip) ${behaviour.failAt === 'pip' ? 'echo "network down" >&2; exit 1' : `${behaviour.sleepPip ? 'sleep 300;' : ''} venv=$(dirname $(dirname "$4")); printf '#!/bin/bash\\necho "marker-pdf, version 1.0.0"\\n' > "$venv/bin/marker_single"; chmod +x "$venv/bin/marker_single"; echo "Installed 1 package"`};;
esac
`
  )

describe('installMarker / uninstallMarker', () => {
  it('一键安装：创建环境、安装、之后状态为已安装；进度逐行回报', async () => {
    const home = join(dir, 'home-ok')
    const lines: string[] = []
    await installMarker(home, (l) => lines.push(l), { uv: fakeUv() })
    expect(existsSync(managedBinary(home))).toBe(true)
    expect(lines.length).toBeGreaterThan(0)
    expect(lines).toContain('Installed 1 package')
    const s = await markerStatus(home)
    expect(s).toMatchObject({ installed: true, managed: true, version: '1.0.0', installing: false })
    expect(isInstalling()).toBe(false)
  })

  it('没有 uv：直接告诉用户怎么装，不做任何改动', async () => {
    const home = join(dir, 'home-nouv')
    await expect(installMarker(home, () => {}, { uv: null })).rejects.toThrow(/brew install uv/)
    expect(existsSync(home)).toBe(false)
    expect(isInstalling()).toBe(false)
  })

  it('创建环境失败：报原因，不留半截环境', async () => {
    const home = join(dir, 'home-venvfail')
    await expect(installMarker(home, () => {}, { uv: fakeUv({ failAt: 'venv' }) })).rejects.toThrow(/创建运行环境失败.*no python/)
    expect(existsSync(join(home, 'venv'))).toBe(false)
    expect(isInstalling()).toBe(false)
  })

  it('下载失败：报原因，清掉已建好的环境，可以再试', async () => {
    const home = join(dir, 'home-pipfail')
    await expect(installMarker(home, () => {}, { uv: fakeUv({ failAt: 'pip' }) })).rejects.toThrow(/安装失败.*network down/)
    expect(existsSync(join(home, 'venv'))).toBe(false)
    await installMarker(home, () => {}, { uv: fakeUv() }) // 失败不影响下一次
    expect(existsSync(managedBinary(home))).toBe(true)
  })

  it('安装中途取消：终止进程、清掉半截环境、状态复位', async () => {
    const home = join(dir, 'home-cancel')
    const install = installMarker(home, () => {}, { uv: fakeUv({ sleepPip: true }) })
    const settled = install.then(() => 'ok', (e) => e as Error)
    await until(() => isInstalling() && existsSync(join(home, 'venv', 'bin', 'python')))
    expect((await markerStatus(home, undefined, false)).installing).toBe(true)
    cancelInstall()
    const err = await settled
    expect((err as Error).message).toBe('已取消安装')
    expect(existsSync(join(home, 'venv'))).toBe(false)
    expect(isInstalling()).toBe(false)
  })

  it('已有安装在进行时，不允许再开一个', async () => {
    const home = join(dir, 'home-twice')
    const first = installMarker(home, () => {}, { uv: fakeUv({ sleepPip: true }) })
    const settled = first.then(() => 'ok', (e) => e as Error)
    await until(() => isInstalling())
    await expect(installMarker(home, () => {}, { uv: fakeUv() })).rejects.toThrow('正在安装中')
    await expect(uninstallMarker(home)).rejects.toThrow(/正在安装/)
    cancelInstall()
    await settled
  })

  it('卸载：删掉 Yi 装的那份', async () => {
    const home = join(dir, 'home-un')
    await installMarker(home, () => {}, { uv: fakeUv() })
    await uninstallMarker(home)
    expect(existsSync(join(home, 'venv'))).toBe(false)
    expect((await markerStatus(home)).installed).toBe(false)
    await uninstallMarker(home) // 已经没有也不报错
  })
})
