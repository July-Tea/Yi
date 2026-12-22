import { useEffect, useRef, useState } from 'react'
import type { PDFDocumentProxy } from 'pdfjs-dist'
import { PdfLocationIndex, type PdfDestination, type PdfTextPage } from '@shared/pdf-location'
import { splitParagraphs } from '@shared/paragraphs'
import { currentReading, setReading, useReading } from '@/lib/reading'
import { readTextPage } from '@/lib/pdf-text'
import { pdfOptions } from '@/lib/pdf-options'

type Request = ({ side: 'pdf'; page: number; x: number; y: number } | { side: 'text'; row: number; fraction: number }) & { screenY: number }
type Notice = { kind: 'working' | 'ocr' | 'settings' | 'result' | 'retry'; message: string }
const pause = () => new Promise<void>((done) => setTimeout(done, 0))

export function usePdfLocation(id: string, text: string, enabled: boolean) {
  const { ocr } = useReading()
  const pdf = useRef<PDFDocumentProxy | null>(null)
  const original = useRef(new Map<number, Promise<PdfTextPage>>())
  const recognized = useRef<Record<number, PdfTextPage>>({})
  const cached = useRef<Promise<void> | null>(null)
  const request = useRef<Request | null>(null)
  const revision = useRef(0)
  const activeOcr = useRef(false)
  const currentText = useRef(text)
  currentText.current = text
  const [notice, setNotice] = useState<Notice | null>(null)
  const [toPdf, setToPdf] = useState<(PdfDestination & { screenY: number }) | null>(null)
  const [toText, setToText] = useState<{ row: number; screenY: number } | null>(null)
  const cancel = () => {
    revision.current++
    if (activeOcr.current) void window.yi.locationOcr.cancel(id).catch(() => {})
  }
  useEffect(() => {
    recognized.current = {}
    cached.current = null
    setNotice((current) => current?.kind === 'working' ? null : current)
    return cancel
  }, [id, ocr.language, ocr.path, enabled])
  useEffect(() => { if (!enabled) { setNotice(null); setToPdf(null); setToText(null); request.current = null } }, [enabled])
  useEffect(() => {
    if (notice?.kind !== 'result') return
    const timer = window.setTimeout(() => setNotice(null), 3000)
    return () => window.clearTimeout(timer)
  }, [notice])

  const locate = async (target: Request, allowOcr = false) => {
    const document = pdf.current
    if (!enabled || !document || activeOcr.current) return
    request.current = target
    const sequence = ++revision.current
    const stillCurrent = () => sequence === revision.current && document === pdf.current
    const source = currentText.current
    const options = currentReading().ocr
    let showTimer: number | undefined
    try {
      if (!notice || notice.kind === 'working') showTimer = window.setTimeout(() => { if (stillCurrent()) setNotice({ kind: 'working', message: '正在查找对应位置…' }) }, 500)
      if (!cached.current) {
        const loading = window.yi.locationOcr.cached(id, options.language).then((value) => {
          if (cached.current === loading) recognized.current = value.pages
        }).catch(() => {})
        cached.current = loading
      }
      await cached.current
      if (!stillCurrent()) return
      const index = new PdfLocationIndex(splitParagraphs(source))
      const pageText = (n: number) => {
        let pending = original.current.get(n)
        if (!pending) {
          pending = readTextPage(document, n).catch(() => ({ width: 0, height: 0, runs: [] }))
          original.current.set(n, pending)
        }
        return pending
      }
      const scan: number[] = []
      const pages = target.side === 'pdf' ? [target.page] : Array.from({ length: document.numPages }, (_, i) => i + 1)
      for (let i = 0; i < pages.length; i += 6) {
        const batch = pages.slice(i, i + 6)
        const results = await Promise.all(batch.map(pageText))
        if (!stillCurrent()) return
        results.forEach((value, j) => {
          const n = batch[j]
          const recognizedPage = recognized.current[n]
          index.add(n, recognizedPage ?? value)
          if (!recognizedPage && value.width && value.runs.reduce((length, run) => length + run.text.trim().length, 0) < 16) scan.push(n)
        })
        if (i + 6 < pages.length) await pause()
      }
      const jump = () => {
        if (currentText.current !== source) return false
        if (target.side === 'pdf') {
          const row = index.fromPdf(target.page, target.x, target.y)
          if (row === undefined) return false
          setToText({ row, screenY: target.screenY })
        } else {
          const destination = index.fromMarkdown(target.row, target.fraction)
          if (!destination) return false
          setToPdf({ ...destination, screenY: target.screenY })
        }
        setNotice(null)
        return true
      }
      if (jump()) return
      window.clearTimeout(showTimer)
      if (!scan.length) { setNotice({ kind: 'result', message: '暂未找到可靠的对应位置' }); return }
      if (!allowOcr) {
        if (notice?.kind === 'ocr' || notice?.kind === 'settings') return
        if (currentReading().hideOcrHint) { setNotice(null); return }
        const status = await window.yi.locationOcr.status(options)
        if (!stillCurrent()) return
        setNotice(status.state === 'ready'
          ? { kind: 'ocr', message: '扫描页可以在本机识别后定位' }
          : { kind: 'settings', message: '扫描页定位需要配置本地 OCR' })
        return
      }
      activeOcr.current = true
      try {
        for (let i = 0; i < scan.length; i += 12) {
          if (!stillCurrent()) return
          const batch = scan.slice(i, i + 12)
          setNotice({ kind: 'working', message: '正在识别扫描页 ' + (i + 1) + '–' + (i + batch.length) + ' / ' + scan.length + '…' })
          const result = await window.yi.locationOcr.recognize(id, options, batch)
          if (!stillCurrent()) return
          if (result.state !== 'complete') {
            if (result.state === 'cancelled') setNotice(null)
            else if (result.state === 'missing' || result.state === 'language' || result.state === 'broken') setNotice({ kind: 'settings', message: '扫描页定位需要配置本地 OCR' })
            else setNotice({ kind: result.state === 'large' ? 'result' : 'retry', message: result.state === 'busy' ? '另一份文档正在识别' : result.state === 'large' ? 'PDF 超出本地识别大小限制' : '扫描页识别未完成' })
            return
          }
          const { pdfjs } = await import('react-pdf')
          if (!stillCurrent()) return
          const task = pdfjs.getDocument({ ...pdfOptions, data: result.bytes })
          const recognizedBatch: Record<number, PdfTextPage> = {}
          try {
            const out = await task.promise
            if (out.numPages !== document.numPages) throw new Error('page count changed')
            for (const n of batch) {
              if (!stillCurrent()) return
              const [before, after] = await Promise.all([pageText(n), readTextPage(out, n)])
              if (Math.abs(before.width - after.width) > 1 || Math.abs(before.height - after.height) > 1) continue
              recognizedBatch[n] = after
            }
          } finally { await task.destroy() }
          if (!stillCurrent()) return
          Object.assign(recognized.current, recognizedBatch)
          for (const [page, value] of Object.entries(recognizedBatch)) index.add(Number(page), value)
          await window.yi.locationOcr.save(id, options.language, result.stamp, recognizedBatch).catch(() => {})
        }
        if (stillCurrent() && !jump()) setNotice({ kind: 'result', message: '已识别扫描页，暂未找到可靠的对应位置' })
      } finally { activeOcr.current = false }
    } catch {
      if (stillCurrent()) setNotice({ kind: 'result', message: '暂时无法定位这份文档' })
    } finally { window.clearTimeout(showTimer) }
  }

  return {
    onPdf: (value: PDFDocumentProxy) => {
      if (value !== pdf.current) { cancel(); original.current.clear(); pdf.current = value }
    },
    fromPdf: (page: number, x: number, y: number, screenY: number) => void locate({ side: 'pdf', page, x, y, screenY }),
    fromText: (row: number, fraction: number, screenY: number) => void locate({ side: 'text', row, fraction, screenY }),
    retry: () => { if (request.current) void locate(request.current, true) },
    dismiss: () => { cancel(); setNotice(null) },
    later: () => { cancel(); setReading({ hideOcrHint: true }); setNotice(null) },
    /** 直接跳到已知的位置，不必再找 */
    showPdf: setToPdf, showText: setToText,
    notice, toPdf, toText
  }
}
