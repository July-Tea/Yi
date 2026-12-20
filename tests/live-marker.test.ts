import { describe, expect, it } from 'vitest'
import { join } from 'node:path'
import { extractWithMarker } from '../src/main/marker'

/** 真实 Marker 冒烟测试：默认跳过。用法：MARKER_BIN=/path/to/marker_single npx vitest run tests/live-marker.test.ts */
describe.skipIf(!process.env.MARKER_BIN)('真实 Marker', () => {
  it.each(['fast', 'no_ocr', 'auto'] as const)('提取示例 PDF（%s）', async (mode) => {
    const r = await extractWithMarker(join(__dirname, 'fixtures', 'sample.pdf'), { binary: process.env.MARKER_BIN!, mode })
    expect(r.markdown).toContain('Test Paper')
  }, 180_000)

  it.skipIf(!process.env.MARKER_LONG_PDF)('长文档分段：先中断、再续传，结果与整本一次做完的页数一致', async () => {
    const { mkdtempSync, existsSync } = await import('node:fs')
    const { tmpdir } = await import('node:os')
    const pdf = process.env.MARKER_LONG_PDF!
    const pageCount = Number(process.env.MARKER_LONG_PAGES)
    const cacheDir = join(mkdtempSync(join(tmpdir(), 'yi-live-')), 'chunks')
    const c = new AbortController()
    const opts = { binary: process.env.MARKER_BIN!, mode: 'fast' as const, pageCount, cacheDir, chunkPages: 25, splitAbove: 30 }
    await expect(extractWithMarker(pdf, { ...opts, signal: c.signal, onProgress: () => c.abort(new Error('中断')) })).rejects.toThrow('中断')
    expect(existsSync(join(cacheDir, 'chunk-000', '.done'))).toBe(true)
    const seen: number[] = []
    const r = await extractWithMarker(pdf, { ...opts, onProgress: (p) => seen.push(p.pages) })
    expect(seen.at(-1)).toBe(pageCount)
    expect(r.markdown.length).toBeGreaterThan(1000)
  }, 300_000)
})
