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

export function usePdfLocation(id: string, text: string, enabled: boolean, /** 从 PDF 点过来、稿子里没有时怎么说 */ missing = '暂未找到可靠的对应位置') {
  const { ocr } = useReading()
  const pdf = useRef<PDFDocumentProxy | null>(null)
  const original = useRef(new Map<number, Promise<PdfTextPage>>())
  const recognized = useRef<Record<number, PdfTextPage>>({})
  const cached = useRef<Promise<void> | null>(null)
  const request = useRef<Request | null>(null)
  const revision = useRef(0)
  const fingerprint = useRef<string | null>(null)
  const followTimer = useRef(0)
  const activeOcr = useRef(false)
  const currentText = useRef(text)
  currentText.current = text
  // 建好的对照索引：稿子没变就接着用，不必每次从头来
  const built = useRef<{ source: string; index: PdfLocationIndex; pages: Map<number, PdfTextPage> } | null>(null)
  // 切到原文页时要跟过去的位置，等 PDF 打开后再找
  const following = useRef<{ row: number; fraction: number; screenY: number; mark: boolean } | null>(null)
  const [notice, setNotice] = useState<Notice | null>(null)
  const [toPdf, setToPdf] = useState<(PdfDestination & { screenY: number; follow?: boolean; mark?: boolean }) | null>(null)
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

  /** follow：切换视图时顺带跟过去，找不到就算了，不提示也不识别。 */
  const locate = async (target: Request, allowOcr = false, follow?: { mark: boolean }) => {
    const document = pdf.current
    if (!enabled || !document || activeOcr.current) return
    if (!follow) request.current = target
    const sequence = ++revision.current
    const stillCurrent = () => sequence === revision.current && document === pdf.current
    const source = currentText.current
    const options = currentReading().ocr
    let showTimer: number | undefined
    try {
      if (!follow && (!notice || notice.kind === 'working')) showTimer = window.setTimeout(() => { if (stillCurrent()) setNotice({ kind: 'working', message: '正在查找对应位置…' }) }, 500)
      if (!cached.current) {
        const loading = window.yi.locationOcr.cached(id, options.language).then((value) => {
          if (cached.current === loading) recognized.current = value.pages
        }).catch(() => {})
        cached.current = loading
      }
      await cached.current
      if (!stillCurrent()) return
      if (built.current?.source !== source) built.current = { source, index: new PdfLocationIndex(splitParagraphs(source)), pages: new Map() }
      const { index, pages: indexed } = built.current
      const addPage = (n: number, value: PdfTextPage) => {
        if (indexed.get(n) === value) return
        index.add(n, value)
        indexed.set(n, value)
      }
      const pageText = (n: number) => {
        let pending = original.current.get(n)
        if (!pending) {
          pending = readTextPage(document, n).catch(() => { original.current.delete(n); return { width: 0, height: 0, runs: [] } })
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
          addPage(n, recognizedPage ?? value)
          if (!recognizedPage && value.width && value.runs.reduce((length, run) => length + run.text.trim().length, 0) < 16) scan.push(n)
        })
        if (i + 6 < pages.length) await pause()
      }
      const jump = () => {
        if (target.side === 'pdf') {
          // 找的时候稿子又改了（转录中常有）：段号对不上，照新的再找一遍
          if (currentText.current !== source) { void latest.current(target, allowOcr); return true }
          const row = index.fromPdf(target.page, target.x, target.y)
          if (row === undefined) return false
          setToText({ row, screenY: target.screenY })
        } else {
          const destination = index.fromMarkdown(target.row, target.fraction)
          if (!destination) return false
          setToPdf({ ...destination, screenY: target.screenY, ...(follow && { follow: true, mark: follow.mark }) })
        }
        setNotice(null)
        return true
      }
      if (jump()) return
      window.clearTimeout(showTimer)
      if (follow) return
      if (!scan.length) { setNotice({ kind: 'result', message: target.side === 'pdf' ? missing : '暂未找到可靠的对应位置' }); return }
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
          for (const [page, value] of Object.entries(recognizedBatch)) addPage(Number(page), value)
          await window.yi.locationOcr.save(id, options.language, result.stamp, recognizedBatch).catch(() => {})
        }
        if (stillCurrent() && !jump()) setNotice({ kind: 'result', message: '已识别扫描页，暂未找到可靠的对应位置' })
      } finally { activeOcr.current = false }
    } catch {
      if (stillCurrent() && !follow) setNotice({ kind: 'result', message: '暂时无法定位这份文档' })
    } finally { window.clearTimeout(showTimer) }
  }

  const latest = useRef(locate)
  latest.current = locate
  // 人已经动手翻了，就不再把 PDF 带走
  useEffect(() => {
    const drop = (e: Event) => {
      if (e.type === 'pointerdown' && (e.target as Element | null)?.closest?.('[role="tab"]')) return
      following.current = null
      window.clearTimeout(followTimer.current)
      if (followTimer.current) revision.current++
      followTimer.current = 0
    }
    window.addEventListener('wheel', drop, { capture: true, passive: true })
    window.addEventListener('pointerdown', drop, true)
    return () => { drop(new Event('end')); window.removeEventListener('wheel', drop, true); window.removeEventListener('pointerdown', drop, true) }
  }, [id])

  return {
    /** opened：PDF 已经开着，马上去找 */
    follow: (target: { row: number; fraction: number; screenY: number; mark: boolean } | null, opened = false) => {
      window.clearTimeout(followTimer.current)
      followTimer.current = 0
      following.current = opened ? null : target
      if (opened && target) void locate({ side: 'text', row: target.row, fraction: target.fraction, screenY: target.screenY }, false, { mark: target.mark })
    },
    onPdf: (value: PDFDocumentProxy) => {
      if (value === pdf.current) return
      cancel()
      // 切换视图会重新打开同一份 PDF：读过的文字接着用
      if (value.fingerprints[0] !== fingerprint.current) { original.current.clear(); built.current = null }
      fingerprint.current = value.fingerprints[0]
      pdf.current = value
      const target = following.current
      following.current = null
      // 先让两栏显示出来，再去找
      if (target) followTimer.current = window.setTimeout(() => void latest.current({ side: 'text', row: target.row, fraction: target.fraction, screenY: target.screenY }, false, { mark: target.mark }), 200)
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
