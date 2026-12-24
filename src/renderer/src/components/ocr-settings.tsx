/** 设置 → 服务最底下：点击定位扫描件时用的本机 OCR。改了立即生效。 */
import { useEffect, useRef, useState, type RefObject } from 'react'
import type { OcrStatus } from '@shared/pdf-location'
import { Group, Row } from '@/components/settings-row'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { setReading, useReading, type ReadingPrefs } from '@/lib/reading'

/** locationRequest 每加一次就是有人从提示里点过来；seen 记下滚到过的，平时打开「服务」不会自己滚到底 */
export function OcrSettings({ locationRequest, seen, onOcrReady }: { locationRequest: number; seen: RefObject<number>; onOcrReady(): void }) {
  const p = useReading()
  const setOcr = (v: ReadingPrefs['ocr']) => setReading({ ocr: v })
  const group = useRef<HTMLDivElement>(null)
  const arriving = useRef(false)
  const [status, setStatus] = useState<OcrStatus | null>(null)
  const [checking, setChecking] = useState(false)
  const [copied, setCopied] = useState(false)
  const checkId = useRef(0)
  const checkTimer = useRef(0)
  useEffect(() => {
    if (seen.current !== locationRequest) { seen.current = locationRequest; arriving.current = true }
    if (!arriving.current) return
    group.current?.scrollIntoView({ block: 'end' })
    if (status) arriving.current = false // 检测结果出来后这一组会变长，再对准一次才算到
  }, [locationRequest, status])
  useEffect(() => {
    let alive = true
    checkTimer.current = window.setTimeout(() => {
      const id = ++checkId.current
      setChecking(true)
      window.yi.locationOcr.status(p.ocr).then((value) => {
        if (alive && id === checkId.current) setStatus(value)
      }).catch(() => {
        if (alive && id === checkId.current) setStatus({ state: 'broken', brew: false })
      }).finally(() => { if (alive && id === checkId.current) setChecking(false) })
    }, 250)
    return () => { alive = false; window.clearTimeout(checkTimer.current) }
  }, [p.ocr])
  const recheck = async () => {
    window.clearTimeout(checkTimer.current)
    const id = ++checkId.current
    setChecking(true)
    try {
      const value = await window.yi.locationOcr.status(p.ocr)
      if (id !== checkId.current) return
      setStatus(value)
      if (value.state === 'ready') { setReading({ hideOcrHint: false }); onOcrReady() }
    } catch { setStatus({ state: 'broken', brew: false }) }
    finally { if (id === checkId.current) setChecking(false) }
  }
  const command = status?.state === 'language' ? 'brew install tesseract-lang' : 'brew install ocrmypdf'
  return (
    <div ref={group}>
      <Group title="扫描件 OCR" note="在原文页点击扫描件定位时使用，只在本机识别。立即生效，无需保存。">
        <Row label="OCRmyPDF" hint={checking ? '正在检测…' : status?.state === 'ready' ? '可用 · OCRmyPDF ' + (status.version ?? '') : status?.state === 'language' ? '缺少所选语言包' : status?.state === 'broken' ? 'OCRmyPDF 无法运行，请检查安装和依赖。' : '扫描件需要在本机安装 OCRmyPDF。'}>
          <Button size="sm" variant="outline" disabled={checking} onClick={() => void recheck()}>重新检测</Button>
        </Row>
        {status && status.state !== 'ready' && <div className="space-y-2 px-4 py-3 text-xs">
          {!status.brew && <a className="underline underline-offset-2" href="https://brew.sh/zh-cn/" target="_blank" rel="noreferrer">安装 Homebrew 的说明</a>}
          <div className="flex flex-wrap items-center gap-2">
            <code className="rounded bg-muted px-2 py-1">{command}</code>
            <Button size="sm" variant="ghost" onClick={async () => { try { await navigator.clipboard.writeText(command); setCopied(true) } catch { setCopied(false) } }}>{copied ? '已复制' : '复制命令'}</Button>
          </div>
          <p className="text-muted-foreground">在终端运行命令，完成后点「重新检测」。</p>
        </div>}
        <details className="px-4 py-2 text-sm">
          <summary className="cursor-pointer">OCR 选项</summary>
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <label htmlFor="ocr-language">识别语言</label>
            <select id="ocr-language" className="rounded border bg-background px-2 py-1" value={p.ocr.language} onChange={(e) => setOcr({ ...p.ocr, language: e.target.value as ReadingPrefs['ocr']['language'] })}>
              <option value="eng">英文</option><option value="chi_sim">简体中文</option><option value="eng+chi_sim">中英混合</option>
            </select>
            {p.hideOcrHint && <Button size="sm" variant="ghost" onClick={() => setReading({ hideOcrHint: false })}>恢复扫描件提示</Button>}
          </div>
          <label className="my-2 block" htmlFor="ocr-path">OCRmyPDF 路径（可选）</label>
          <Input id="ocr-path" className="h-8" placeholder="自动查找" value={p.ocr.path} onChange={(e) => setOcr({ ...p.ocr, path: e.target.value })} />
        </details>
      </Group>
    </div>
  )
}
