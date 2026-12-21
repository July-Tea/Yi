import type { PDFDocumentProxy } from 'pdfjs-dist'
import type { PdfTextPage } from '@shared/pdf-location'

/** Normalized viewport coordinates are independent of zoom and include page rotation. */
export async function readTextPage(pdf: PDFDocumentProxy, n: number): Promise<PdfTextPage> {
  const page = await pdf.getPage(n)
  const view = page.getViewport({ scale: 1 })
  const { items, styles } = await page.getTextContent()
  const runs = items.flatMap((item) => {
    if (!('str' in item) || !item.str.trim()) return []
    const [a, b, c, d, x, y] = item.transform
    const advance = Math.hypot(a, b) || 1
    const vertical = Math.hypot(c, d) || 1
    const ascent = styles[item.fontName]?.ascent ?? 0.8
    const height = item.height || vertical
    const [dx, dy] = [a / advance * item.width, b / advance * item.width]
    const [hx, hy] = [c / vertical * height, d / vertical * height]
    const points = [0, 1].flatMap((t) => [ascent - 1, ascent].map((s) => view.convertToViewportPoint(x + dx * t + hx * s, y + dy * t + hy * s)))
    const xs = points.map((p) => p[0] / view.width)
    const ys = points.map((p) => p[1] / view.height)
    const left = Math.min(...xs), top = Math.min(...ys)
    const w = Math.max(...xs) - left, h = Math.max(...ys) - top
    if (![left, top, w, h].every(Number.isFinite) || !w || !h) return []
    return [{ x: left, y: top, w, h, text: item.str, eol: item.hasEOL }]
  })
  return { width: view.width, height: view.height, runs }
}
