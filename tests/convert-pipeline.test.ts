import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdirSync, mkdtempSync, readFileSync, existsSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import type { ConvertEvent } from '../src/shared/types'

/** 控制台：每个「假活」挂在一个按名字取的闸门上，测试里想让谁完成就放行谁。 */
const h = vi.hoisted(() => {
  const state = {
    root: '',
    metas: new Map<string, Record<string, unknown>>(),
    gates: new Map<string, { resolve(): void; reject(e: Error): void; promise: Promise<void> }>(),
    reached: [] as string[],
    settings: { extractEngine: 'datalab', markerMode: 'auto', markerPath: '', extractConcurrency: 1, concurrency: 1, agentReview: true, autoFile: false, autoTranslate: false } as Record<string, unknown>,
    counter: 0,
    failExtract: new Set<string>(),
    unresolved: [] as { where: string; question: string; from: 'clean' }[],
    llama: true,
    pages: 12,
    pagesFail: false,
    cleared: [] as string[],
    progressSeen: [] as { pages: number; total: number }[],
    chunkArgs: [] as { pageCount?: number; cacheDir?: string }[],
    markerCalls: [] as { id: string; binary: string; mode: string }[],
    manual: true
  }
  const gate = (name: string) => {
    let g = state.gates.get(name)
    if (!g) {
      let resolve!: () => void
      let reject!: (e: Error) => void
      const promise = new Promise<void>((res, rej) => ((resolve = res), (reject = rej)))
      promise.catch(() => {})
      g = { resolve, reject, promise }
      state.gates.set(name, g)
    }
    return g
  }
  /** 假活到达这一步；手动模式下挂起，等测试放行或中止。 */
  const hold = async (name: string, signal?: AbortSignal) => {
    state.reached.push(name)
    if (!state.manual) return
    const g = gate(name)
    if (signal) {
      if (signal.aborted) throw new Error('aborted')
      signal.addEventListener('abort', () => g.reject(new Error('aborted')), { once: true })
    }
    await g.promise
  }
  return { state, gate, hold }
})

vi.mock('../src/main/doclog', () => ({ docLogger: () => ({ debug() {}, info() {}, warn() {}, error() {} }) }))
vi.mock('../src/main/settings', () => ({
  getSettings: async () => ({ baseUrl: 'http://x', model: 'm', apiKey: 'k', agentBaseUrl: 'http://x', agentModel: 'agent', agentKey: 'k', datalabKey: 'd', pipelineId: 'p', ...h.state.settings }),
  markerHome: () => '/tmp/yi-marker-home'
}))
vi.mock('../src/main/library', async () => {
  const { copyFile, rename, writeFile } = await import('node:fs/promises')
  return {
    docPath: async (id: string, file = '') => join(h.state.root, id, file),
    libraryDir: async () => h.state.root,
    readMeta: async (id: string) => h.state.metas.get(id),
    writeMeta: async (id: string, patch: Record<string, unknown>) => void h.state.metas.set(id, { ...h.state.metas.get(id), ...patch }),
    atomicWrite: async (file: string, text: string) => {
      await writeFile(file + '.tmp', text)
      await rename(file + '.tmp', file)
    },
    findDocByPdfHash: async () => undefined,
    findDuplicate: async () => undefined,
    listFolders: async () => [],
    newFolderName: (stem: string) => `doc${++h.state.counter}_${stem}`,
    sha256File: async (p: string) => 'hash:' + p,
    copyFile
  }
})
vi.mock('../src/main/datalab', () => ({
  extractPdf: async (pdf: string, _p: string, _k: string, signal: AbortSignal) => {
    const id = basename(dirname(pdf))
    await h.hold('extract:' + id, signal)
    if (h.state.failExtract.has(id)) throw new Error('Datalab 失败')
    return { markdown: `# ${id}\n\nbody of ${id}\n`, images: {} }
  }
}))
vi.mock('../src/main/marker', () => ({
  hasLlama: async () => h.state.llama,
  clearChunkCache: async (dir: string) => void h.state.cleared.push(dir),
  needsLlama: (m: string) => m === 'balanced' || m === 'vllm',
  resolveBinary: (_home: string, custom?: string) => custom || '/tmp/yi-marker-home/venv/bin/marker_single',
  extractWithMarker: async (pdf: string, o: { binary: string; mode: string; signal: AbortSignal; pageCount?: number; cacheDir?: string; onProgress?(p: { pages: number; total: number; chunk: number; chunks: number }): void }) => {
    const id = basename(dirname(pdf))
    h.state.chunkArgs.push({ pageCount: o.pageCount, cacheDir: o.cacheDir })
    if (o.pageCount && o.pageCount > 40) {
      o.onProgress?.({ pages: 25, total: o.pageCount, chunk: 1, chunks: 2 })
      o.onProgress?.({ pages: o.pageCount, total: o.pageCount, chunk: 2, chunks: 2 })
    }
    h.state.markerCalls.push({ id, binary: o.binary, mode: o.mode })
    await h.hold('marker:' + id, o.signal)
    if (h.state.failExtract.has(id)) throw new Error('Marker 失败')
    return { markdown: `# ${id}\n\n![](_page_0_Figure_1.jpeg)\n\nbody of ${id}\n`, images: { '_page_0_Figure_1.jpeg': Buffer.from('IMG') } }
  }
}))
vi.mock('../src/main/cleaner', () => ({
  MarkdownCleaner: class {
    stats = { chunks: 1, rescued: 0 }
    unresolved = h.state.unresolved
    constructor(private o: { cacheDir: string; signal: AbortSignal }) {}
    async organize(raw: string, onPartial: (t: string) => Promise<void>) {
      const id = basename(dirname(this.o.cacheDir))
      await onPartial(raw)
      await h.hold('clean:' + id, this.o.signal)
      return raw
    }
  }
}))
vi.mock('../src/main/agent/review', () => ({
  reviewWithAgents: async (markdown: string, o: { workdir: string; signal: AbortSignal }) => {
    const id = basename(dirname(o.workdir))
    await h.hold('review:' + id, o.signal)
    return { markdown, agents: [], pending: null, questions: [] }
  }
}))
vi.mock('../src/main/agent/workflow', () => ({ runReviewWorkflow: async () => ({}) }))
vi.mock('../src/main/pdfpages', () => ({
  PdfPages: {
    open: async () => {
      if (h.state.pagesFail) throw new Error('渲染器不可用')
      return { pages: h.state.pages, text: async () => '', close: async () => {} }
    }
  }
}))
vi.mock('../src/main/render', () => ({ RenderPage: class { async close() {} } }))
vi.mock('../src/main/llm', () => ({ Llm: class {}, configured: () => true }))
vi.mock('../src/main/title', () => ({ extractCard: async (_m: string, _l: unknown, stem: string) => ({ title: 'T ' + stem, paper: { authors: [] } }) }))
vi.mock('../src/main/filing', () => ({ chooseFolder: async () => null }))

import * as convert from '../src/main/convert'

const events: ConvertEvent[] = []
const emit = (e: ConvertEvent) => void events.push(e)
const tick = () => new Promise<void>((r) => setTimeout(r, 0))
const until = async (cond: () => boolean, what = '条件') => {
  for (let i = 0; i < 200; i++) {
    if (cond()) return
    await tick()
  }
  throw new Error('等不到：' + what + '；已到达：' + h.state.reached.join(','))
}
const reached = (name: string) => h.state.reached.includes(name)
const release = (name: string) => h.gate(name).resolve()
const stageOf = (id: string) => h.state.metas.get(id)?.stage
const eventsOf = (id: string) => events.filter((e) => e.id === id)

/** 让 a 先进入整理、b 在等整理名额（整理名额为 1）。要求提取名额 ≥ 2。 */
async function aCleaningBWaiting(a: string, b: string) {
  await until(() => reached('extract:' + a) && reached('extract:' + b), '两篇都开始提取')
  release('extract:' + a)
  await until(() => reached('clean:' + a), 'A 开始整理')
  release('extract:' + b)
  await until(() => eventsOf(b).some((e) => e.waiting && e.stage === 'cleaning'), 'B 等整理')
}

/** 导入 n 个 PDF，返回文档 id（按导入顺序）。 */
async function importDocs(...stems: string[]) {
  const files = stems.map((s) => {
    const f = join(h.state.root, '..', `${s}.pdf`)
    writeFileSync(f, '%PDF-fake ' + s)
    return f
  })
  return (await convert.startMany(files, emit)).ids
}

beforeEach(() => {
  h.state.root = mkdtempSync(join(tmpdir(), 'yi-conv-')) + '/lib'
  mkdirSync(h.state.root, { recursive: true })
  h.state.metas.clear()
  h.state.gates.clear()
  h.state.reached.length = 0
  h.state.failExtract.clear()
  h.state.markerCalls.length = 0
  h.state.llama = true
  h.state.unresolved = []
  h.state.pages = 12
  h.state.pagesFail = false
  h.state.cleared.length = 0
  h.state.chunkArgs.length = 0
  h.state.counter = 0
  h.state.manual = true
  h.state.settings = { extractEngine: 'datalab', markerMode: 'auto', markerPath: '', extractConcurrency: 1, concurrency: 1, agentReview: true, autoFile: false, autoTranslate: false }
  events.length = 0
})
afterEach(async () => {
  // 放行/取消一切挂着的活，免得影响下一个用例
  h.state.manual = false
  for (const g of h.state.gates.values()) g.resolve()
  await convert.cancelAll()
  await until(() => [...h.state.metas.keys()].every((id) => !convert.isActive(id)), '清场').catch(() => {})
  rmSync(dirname(h.state.root), { recursive: true, force: true })
})

describe('convert：三段流水线', () => {
  it('第一篇提取完，第二篇马上开始提取，不等第一篇整理和复核', async () => {
    const [a, b] = await importDocs('a', 'b')
    await until(() => reached('extract:' + a), 'A 开始提取')
    expect(reached('extract:' + b)).toBe(false) // 提取名额只有 1
    release('extract:' + a)
    await until(() => reached('extract:' + b), 'B 开始提取')
    await until(() => reached('clean:' + a), 'A 同时进入整理')
    expect(reached('review:' + a)).toBe(false)
  })

  it('整理完让出整理名额，下一篇马上整理；复核期间不挡着下一篇整理', async () => {
    h.state.settings.extractConcurrency = 3
    const [a, b] = await importDocs('a', 'b')
    await aCleaningBWaiting(a, b)
    expect(reached('clean:' + b)).toBe(false) // 整理名额 1，B 排队
    expect(eventsOf(b).some((e) => e.waiting && e.stage === 'cleaning' && e.message === '等待整理')).toBe(true)
    release('clean:' + a)
    await until(() => reached('review:' + a) && reached('clean:' + b), 'A 复核、B 整理同时进行')
    expect(stageOf(a)).toBe('converting')
  })

  it('三篇一路走完：成品、元数据、日志都齐全，且按导入顺序完成', async () => {
    h.state.manual = false
    const ids = await importDocs('a', 'b', 'c')
    await until(() => ids.every((id) => stageOf(id) === 'ready'), '全部完成')
    for (const id of ids) {
      const folder = join(h.state.root, id)
      expect(existsSync(join(folder, `${id.split('_')[1]}_cleaned.md`))).toBe(true)
      expect(existsSync(join(folder, `${id.split('_')[1]}_cleaned.partial.md`))).toBe(false)
      expect(JSON.parse(readFileSync(join(folder, 'review.json'), 'utf8')).final.ok).toBe(true)
      expect(h.state.metas.get(id)?.title).toBe('T ' + id.split('_')[1])
      expect(eventsOf(id).at(-1)?.stage).toBe('complete')
    }
    await until(() => ids.every((id) => !convert.isActive(id)), '全部移出流水线')
    // 先导入的先完成
    const done = events.filter((e) => e.stage === 'complete').map((e) => e.id)
    expect(done).toEqual(ids)
  })

  it('关闭 Agent 复核时仍走完收尾', async () => {
    h.state.manual = false
    h.state.settings.agentReview = false
    const [a] = await importDocs('a')
    await until(() => stageOf(a) === 'ready')
    expect(reached('review:' + a)).toBe(false)
  })

  it('两段之间等待时文档仍算「在办」，列表不会把它当成被中断', async () => {
    h.state.settings.extractConcurrency = 2
    const [a, b] = await importDocs('a', 'b')
    await aCleaningBWaiting(a, b)
    expect(convert.isActive(b)).toBe(true) // B 在等整理名额
    expect(stageOf(b)).toBe('converting')
  })
})

describe('convert：整理留下的待确认', () => {
  const file = (id: string) => join(h.state.root, id, 'review-questions.json')
  const saved = (id: string) => JSON.parse(readFileSync(file(id), 'utf8')) as { where: string }[]
  it('关闭复核也会留下；稿子里已经没有的不留；完成时带上数量', async () => {
    h.state.manual = false
    h.state.settings.agentReview = false
    h.state.unresolved = [{ where: 'body of', question: '?', from: 'clean' }, { where: '早就没有的', question: '?', from: 'clean' }]
    const [a] = await importDocs('a')
    await until(() => eventsOf(a).at(-1)?.stage === 'complete')
    expect(saved(a).map((q) => q.where)).toEqual(['body of'])
    expect(h.state.metas.get(a)?.reviewQuestions).toBe(1)
    expect(eventsOf(a).at(-1)?.summary).toEqual({ figures: 0, rescued: 0, questions: 1 })
  })
  it('复核、重新复核之后仍在的继续保留', async () => {
    h.state.manual = false
    h.state.unresolved = [{ where: 'body of', question: '?', from: 'clean' }]
    const [a] = await importDocs('a')
    await until(() => stageOf(a) === 'ready' && !convert.isActive(a))
    expect(saved(a)).toHaveLength(1)
    await convert.review(a, emit)
    await until(() => eventsOf(a).some((e) => e.stage === 'complete' && e.reviewOnly) && !convert.isActive(a))
    expect(saved(a)).toHaveLength(1)
    expect(h.state.metas.get(a)?.reviewQuestions).toBe(1)
  })
})

describe('convert：失败与取消', () => {
  it('一篇提取失败：标为失败，下一篇照常开始', async () => {
    h.state.failExtract.add('doc1_a')
    const [a, b] = await importDocs('a', 'b')
    await until(() => reached('extract:' + a))
    release('extract:' + a)
    await until(() => stageOf(a) === 'failed')
    expect(h.state.metas.get(a)?.error).toBe('Datalab 失败')
    expect(eventsOf(a).at(-1)).toMatchObject({ stage: 'error', message: 'Datalab 失败' })
    await until(() => reached('extract:' + b), 'B 接上')
    expect(convert.isActive(a)).toBe(false)
  })

  it('取消排队中（还没开始）的文档', async () => {
    const [a, b] = await importDocs('a', 'b')
    await until(() => reached('extract:' + a))
    await convert.cancel(b)
    expect(stageOf(b)).toBe('failed')
    expect(h.state.metas.get(b)?.error).toBe('已取消')
    expect(eventsOf(b).at(-1)?.stage).toBe('cancelled')
    expect(convert.isActive(b)).toBe(false)
    release('extract:' + a)
    await until(() => reached('clean:' + a))
    expect(reached('extract:' + b)).toBe(false)
  })

  it('取消两段之间等待名额的文档：不会再进入下一段', async () => {
    h.state.settings.extractConcurrency = 2
    const [a, b] = await importDocs('a', 'b')
    await aCleaningBWaiting(a, b)
    await convert.cancel(b) // B 正在等整理名额
    expect(stageOf(b)).toBe('failed')
    expect(eventsOf(b).at(-1)?.stage).toBe('cancelled')
    release('clean:' + a)
    await until(() => reached('review:' + a))
    expect(reached('clean:' + b)).toBe(false)
  })

  it('取消正在整理的文档：中止、标为已取消、释放名额让下一篇接上', async () => {
    h.state.settings.extractConcurrency = 2
    const [a, b] = await importDocs('a', 'b')
    await aCleaningBWaiting(a, b)
    await convert.cancel(a)
    await until(() => stageOf(a) === 'failed')
    expect(h.state.metas.get(a)?.error).toBe('已取消')
    expect(eventsOf(a).at(-1)).toMatchObject({ stage: 'cancelled' })
    await until(() => reached('clean:' + b), 'B 接上整理')
  })

  it('取消正在复核的文档', async () => {
    const [a] = await importDocs('a')
    await until(() => reached('extract:' + a))
    release('extract:' + a)
    await until(() => reached('clean:' + a))
    release('clean:' + a)
    await until(() => reached('review:' + a))
    await convert.cancel(a)
    await until(() => stageOf(a) === 'failed' && !convert.isActive(a), '收尾')
    expect(eventsOf(a).at(-1)?.stage).toBe('cancelled')
  })

  it('全部取消：排队的、等待中的、在跑的都收尾', async () => {
    h.state.settings.extractConcurrency = 2
    const ids = await importDocs('a', 'b', 'c')
    await until(() => reached('extract:' + ids[1]))
    release('extract:' + ids[0])
    await until(() => reached('clean:' + ids[0]))
    await convert.cancelAll()
    await until(() => ids.every((id) => stageOf(id) === 'failed' && !convert.isActive(id)), '全部收尾')
    expect(ids.every((id) => eventsOf(id).at(-1)?.stage === 'cancelled')).toBe(true)
  })

  it('失败后可重试，重试再次走完三段', async () => {
    h.state.failExtract.add('doc1_a')
    const [a] = await importDocs('a')
    await until(() => reached('extract:' + a))
    release('extract:' + a)
    await until(() => stageOf(a) === 'failed' && !convert.isActive(a))
    h.state.failExtract.clear()
    h.state.manual = false
    await convert.retry(a, emit)
    await until(() => stageOf(a) === 'ready', '重试成功')
    expect(h.state.metas.get(a)?.error).toBeUndefined()
  })

  it('正在办的文档不能重复重试', async () => {
    const [a] = await importDocs('a')
    await until(() => reached('extract:' + a))
    await convert.retry(a, emit)
    expect(events.filter((e) => e.id === a && e.stage === 'queued')).toHaveLength(1)
  })
})

describe('convert：只重新复核', () => {
  async function readyDoc(id: string) {
    const folder = join(h.state.root, id)
    mkdirSync(folder, { recursive: true })
    writeFileSync(join(folder, 'x_cleaned.md'), '# T\n\nbody\n')
    writeFileSync(join(folder, 'x_source.md'), '# T\n\nbody\n')
    h.state.metas.set(id, { stage: 'ready', title: 'T' })
  }

  it('直接进复核段，不占提取和整理的名额', async () => {
    const [a] = await importDocs('a')
    await until(() => reached('extract:' + a)) // 提取名额被占满
    await readyDoc('old')
    await convert.review('old', emit)
    await until(() => reached('review:old'), '复核直接开始')
    expect(reached('clean:old')).toBe(false)
    expect(h.state.metas.get('old')?.reviewing).toBe(true)
    release('review:old')
    await until(() => stageOf('old') === 'ready' && !h.state.metas.get('old')?.reviewing)
    expect(eventsOf('old').at(-1)).toMatchObject({ stage: 'complete', reviewOnly: true })
  })

  it('排队时被取消：文档回到「已完成」，不算失败', async () => {
    await readyDoc('old1')
    await readyDoc('old2')
    await convert.review('old1', emit)
    await until(() => reached('review:old1'))
    await convert.review('old2', emit) // 复核名额 1，被排队
    await convert.cancel('old2')
    expect(stageOf('old2')).toBe('ready')
    expect(h.state.metas.get('old2')?.reviewing).toBe(false)
    expect(eventsOf('old2').at(-1)).toMatchObject({ stage: 'cancelled', reviewOnly: true })
  })

  it('复核中被取消：文档保持可用', async () => {
    await readyDoc('old')
    await convert.review('old', emit)
    await until(() => reached('review:old'))
    await convert.cancel('old')
    await until(() => !convert.isActive('old'))
    expect(stageOf('old')).toBe('ready')
    expect(readFileSync(join(h.state.root, 'old', 'x_cleaned.md'), 'utf8')).toBe('# T\n\nbody\n')
  })
})

describe('convert：提取引擎', () => {
  it('选 Datalab 时不碰 Marker', async () => {
    h.state.manual = false
    const [a] = await importDocs('a')
    await until(() => stageOf(a) === 'ready')
    expect(h.state.markerCalls).toEqual([])
  })

  it('选 Marker：用 Yi 装的那份、按设置的模式提取，图片落盘、链接改写，其余流程不变', async () => {
    h.state.manual = false
    h.state.settings.extractEngine = 'marker'
    h.state.settings.markerMode = 'fast'
    const [a] = await importDocs('a')
    await until(() => stageOf(a) === 'ready', '完成')
    expect(h.state.markerCalls).toEqual([{ id: a, binary: '/tmp/yi-marker-home/venv/bin/marker_single', mode: 'fast' }])
    const folder = join(h.state.root, a)
    expect(readFileSync(join(folder, 'assets', '_page_0_Figure_1.jpeg'), 'utf8')).toBe('IMG')
    expect(readFileSync(join(folder, 'a_source.md'), 'utf8')).toContain('![](assets/_page_0_Figure_1.jpeg)')
    expect(eventsOf(a).some((e) => e.stage === 'extracting' && /Marker/.test(e.message ?? ''))).toBe(true)
    expect(eventsOf(a).at(-1)?.stage).toBe('complete')
  })

  it('自备路径优先于 Yi 装的那份', async () => {
    h.state.manual = false
    h.state.settings.extractEngine = 'marker'
    h.state.settings.markerPath = '/opt/custom/marker_single'
    const [a] = await importDocs('a')
    await until(() => stageOf(a) === 'ready')
    expect(h.state.markerCalls[0].binary).toBe('/opt/custom/marker_single')
  })

  it('Marker 一次只提取一篇，哪怕「同时提取」设成 3', async () => {
    h.state.settings.extractEngine = 'marker'
    h.state.settings.extractConcurrency = 3
    const [a, b, c] = await importDocs('a', 'b', 'c')
    await until(() => reached('marker:' + a))
    await tick()
    await tick()
    expect(reached('marker:' + b)).toBe(false)
    expect(reached('marker:' + c)).toBe(false)
    release('marker:' + a)
    await until(() => reached('marker:' + b), 'A 提取完，B 接上')
    expect(reached('marker:' + c)).toBe(false)
  })

  it('同样设置下 Datalab 可以并行提取', async () => {
    h.state.settings.extractConcurrency = 3
    const [a, b, c] = await importDocs('a', 'b', 'c')
    await until(() => reached('extract:' + a) && reached('extract:' + b) && reached('extract:' + c), '三篇并行提取')
  })

  it('Marker 失败：标为失败并带上原因，下一篇照常开始', async () => {
    h.state.settings.extractEngine = 'marker'
    h.state.failExtract.add('doc1_a')
    const [a, b] = await importDocs('a', 'b')
    await until(() => reached('marker:' + a))
    release('marker:' + a)
    await until(() => stageOf(a) === 'failed')
    expect(h.state.metas.get(a)?.error).toBe('Marker 失败')
    await until(() => reached('marker:' + b), 'B 接上')
  })

  it('取消正在用 Marker 提取的文档：中止提取', async () => {
    h.state.settings.extractEngine = 'marker'
    const [a] = await importDocs('a')
    await until(() => reached('marker:' + a))
    await convert.cancel(a)
    await until(() => stageOf(a) === 'failed' && !convert.isActive(a), '收尾')
    expect(h.state.metas.get(a)?.error).toBe('已取消')
    expect(eventsOf(a).at(-1)?.stage).toBe('cancelled')
  })

  it('上次已提取完整：重试时直接复用，不再启动 Marker', async () => {
    h.state.manual = false
    h.state.settings.extractEngine = 'marker'
    const [a] = await importDocs('a')
    await until(() => stageOf(a) === 'ready' && !convert.isActive(a), '第一次完成并移出流水线')
    expect(h.state.markerCalls).toHaveLength(1)
    await convert.retry(a, emit)
    await until(() => stageOf(a) === 'ready' && eventsOf(a).filter((e) => e.stage === 'complete').length === 2, '重试完成')
    expect(h.state.markerCalls).toHaveLength(1)
  })

  it('均衡模式但没装 llama.cpp：照常转，但在进度和日志里明确说出会按快速模式', async () => {
    h.state.manual = false
    h.state.llama = false
    h.state.settings.extractEngine = 'marker'
    h.state.settings.markerMode = 'balanced'
    const [a] = await importDocs('a')
    await until(() => stageOf(a) === 'ready')
    expect(eventsOf(a).some((e) => e.stage === 'extracting' && /未装 llama\.cpp/.test(e.message ?? ''))).toBe(true)
  })

  it('快速模式不需要 llama.cpp，没装也不提示', async () => {
    h.state.manual = false
    h.state.llama = false
    h.state.settings.extractEngine = 'marker'
    h.state.settings.markerMode = 'fast'
    const [a] = await importDocs('a')
    await until(() => stageOf(a) === 'ready')
    expect(eventsOf(a).some((e) => /llama/.test(e.message ?? ''))).toBe(false)
  })

  it('装了 llama.cpp：不提示', async () => {
    h.state.manual = false
    h.state.settings.extractEngine = 'marker'
    h.state.settings.markerMode = 'balanced'
    const [a] = await importDocs('a')
    await until(() => stageOf(a) === 'ready')
    expect(eventsOf(a).some((e) => /llama/.test(e.message ?? ''))).toBe(false)
  })

  it('Marker：把页数和分段缓存目录交给提取器，完成后清掉分段缓存', async () => {
    h.state.manual = false
    h.state.settings.extractEngine = 'marker'
    h.state.pages = 12
    const [a] = await importDocs('a')
    await until(() => stageOf(a) === 'ready')
    expect(h.state.chunkArgs[0].pageCount).toBe(12)
    expect(h.state.chunkArgs[0].cacheDir).toBe(join(h.state.root, a, '.marker-chunks'))
    expect(h.state.cleared).toEqual([join(h.state.root, a, '.marker-chunks')])
  })

  it('Marker 长文档：每段完成就发出进度（已完成页数/总页数）', async () => {
    h.state.manual = false
    h.state.settings.extractEngine = 'marker'
    h.state.pages = 120
    const [a] = await importDocs('a')
    await until(() => stageOf(a) === 'ready')
    const progress = eventsOf(a).filter((e) => e.stage === 'extracting' && e.total)
    expect(progress.map((e) => [e.current, e.total])).toEqual([[25, 120], [120, 120]])
  })

  it('取不到页数时不影响转换：整本一次处理', async () => {
    h.state.manual = false
    h.state.settings.extractEngine = 'marker'
    h.state.pagesFail = true
    const [a] = await importDocs('a')
    await until(() => stageOf(a) === 'ready')
    expect(h.state.chunkArgs[0].pageCount).toBeUndefined()
  })

  it('提取失败时不清分段缓存（留给重试接着做）', async () => {
    h.state.settings.extractEngine = 'marker'
    h.state.failExtract.add('doc1_a')
    const [a] = await importDocs('a')
    await until(() => reached('marker:' + a))
    release('marker:' + a)
    await until(() => stageOf(a) === 'failed')
    expect(h.state.cleared).toEqual([])
  })
})
