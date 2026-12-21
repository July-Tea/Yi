import { describe, expect, it } from 'vitest'
import { PdfLocationIndex, type PdfRun } from '../src/shared/pdf-location'

const run = (text: string, x = 0.1, y = 0.25, w = 0.32): PdfRun => ({ text, x, y, w, h: 0.02, eol: true })
const page = (...runs: PdfRun[]) => ({ width: 420, height: 560, runs })

describe('PDF 原文定位', () => {
  it('按双栏顺序对齐，并在换行处接回断词', () => {
    const index = new PdfLocationIndex([
      'We analyzed the **international panel** data using a fixed effects model.',
      'Results show a stable improvement across the validation samples.'
    ])
    index.add(2, page(
      run('We analyzed the inter-', 0.06, 0.2),
      run('Results show a stable', 0.54, 0.2),
      run('national panel data using', 0.06, 0.23),
      run('improvement across the', 0.54, 0.23),
      run('a fixed effects model', 0.06, 0.26),
      run('validation samples', 0.54, 0.26)
    ))
    expect(index.fromPdf(2, 0.18, 0.24)).toBe(0)
    expect(index.fromPdf(2, 0.65, 0.24)).toBe(1)
    expect(index.fromMarkdown(1, 0.4)).toMatchObject({ page: 2, rect: { x: 0.54 } })
    expect(index.fromPdf(2, 0.3, 0.65)).toBeUndefined()
  })

  it('重复标题无法区分页码时保留当前位置', () => {
    const index = new PdfLocationIndex(['# Repeated heading'])
    index.add(1, page(run('Repeated heading')))
    index.add(2, page(run('Repeated heading')))
    expect(index.fromMarkdown(0, 0.5)).toBeUndefined()
  })

  it('重复段落处于同页的不同位置时保留当前位置', () => {
    const text = 'These sample results demonstrate the effect on the validation dataset.'
    const index = new PdfLocationIndex([text])
    index.add(1, page(run(text, 0.1, 0.2), run(text, 0.1, 0.62)))
    expect(index.fromMarkdown(0, 0.5)).toBeUndefined()
  })

  it('跨页段落依照点击附近的文字选页', () => {
    const a = 'This analysis considers the first portion of a historical panel.'
    const b = 'The remaining sample shows a similar trend in all regions.'
    const index = new PdfLocationIndex([a + ' ' + b])
    index.add(1, page(run(a)))
    index.add(2, page(run(b)))
    expect(index.fromMarkdown(0, 0.05)?.page).toBe(1)
    expect(index.fromMarkdown(0, 0.7)?.page).toBe(2)
  })
})
