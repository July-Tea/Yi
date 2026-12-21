import { Switch } from '@/components/ui/switch'
import { Input } from '@/components/ui/input'
import type { OcrStatus } from '@shared/pdf-location'
/** 设置 → 阅读：上面是实时示例，下面的选项改了立即生效。 */
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { Minus, Plus } from 'lucide-react'
import { Markdown } from '@/components/markdown'
import { Button } from '@/components/ui/button'
import { hasFont, setReading, SIZE, useReading, type ReadingPrefs } from '@/lib/reading'
import { cn } from '@/lib/utils'

const SAMPLE_ZH = '注意力机制让模型在翻译第 12 个词时，回头看原文中相关的部分[^1]。在 WMT 2014 数据集上，BLEU 提升了 3.5 分。'
const SAMPLE_EN = 'The attention mechanism lets a model look back at the “relevant” parts of the source sentence.'

function Choice<T extends string>({ label, value, options, onChange }: { label: string; value: T; options: [T, string][]; onChange(v: T): void }) {
  return (
    <div role="radiogroup" aria-label={label} className="bg-muted flex rounded-lg p-0.5">
      {options.map(([id, text]) => (
        <button
          key={id} type="button" role="radio" aria-checked={value === id} onClick={() => onChange(id)}
          className={cn('rounded-md px-3 py-1 text-xs', value === id ? 'bg-background text-foreground font-medium shadow-sm' : 'text-muted-foreground hover:text-foreground')}
        >{text}</button>
      ))}
    </div>
  )
}

function Line({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <div className="flex min-h-12 items-center justify-between gap-6 px-4 py-2.5">
      <div className="min-w-0">
        <span className="text-sm">{label}</span>
        {hint && <p className="text-muted-foreground mt-0.5 text-xs">{hint}</p>}
      </div>
      {children}
    </div>
  )
}

export function ReadingSettings({ locationRequest, onOcrReady }: { locationRequest: number; onOcrReady(): void }) {
  const p = useReading()
  const set = <K extends keyof ReadingPrefs>(k: K, v: ReadingPrefs[K]) => setReading({ [k]: v })
  const wenkai = useMemo(() => hasFont('LXGW WenKai') || hasFont('霞鹜文楷'), [])
  const group = useRef<HTMLDivElement>(null)
  const [status, setStatus] = useState<OcrStatus | null>(null)
  const [checking, setChecking] = useState(false)
  const [copied, setCopied] = useState(false)
  const checkId = useRef(0)
  const checkTimer = useRef(0)
  useEffect(() => {
    if (locationRequest) group.current?.scrollIntoView({ block: 'nearest' })
  }, [locationRequest])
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
    <>
      <div aria-label="排版示例" className="yi-paper bg-background max-h-64 min-h-32 shrink-0 overflow-auto rounded-xl border px-5 py-4">
        <Markdown docId="" fragment>{SAMPLE_ZH}</Markdown>
        <div className="mt-2"><Markdown docId="" fragment>{SAMPLE_EN}</Markdown></div>
      </div>
      <div className="bg-card divide-y overflow-hidden rounded-xl border">
        <Line label="正文字体">
          <Choice label="正文字体" value={p.font} onChange={(v) => set('font', v)} options={[['serif', '衬线'], ['sans', '无衬线'], ...(wenkai ? [['wenkai', '霞鹜文楷'] as ['wenkai', string]] : [])]} />
        </Line>
        <Line label="字号">
          <div className="flex items-center gap-1">
            <Button size="icon" variant="outline" className="size-7" aria-label="减小字号" disabled={p.size <= SIZE.min} onClick={() => set('size', p.size - 1)}><Minus /></Button>
            <span className="w-12 text-center text-xs tabular-nums">{p.size} px</span>
            <Button size="icon" variant="outline" className="size-7" aria-label="增大字号" disabled={p.size >= SIZE.max} onClick={() => set('size', p.size + 1)}><Plus /></Button>
          </div>
        </Line>
        <Line label="行距">
          <Choice label="行距" value={p.leading} onChange={(v) => set('leading', v)} options={[['tight', '紧凑'], ['normal', '标准'], ['loose', '宽松']]} />
        </Line>
        <Line label="版心宽度" hint="用于预览页和原文页右侧。">
          <Choice label="版心宽度" value={p.width} onChange={(v) => set('width', v)} options={[['narrow', '窄'], ['normal', '标准'], ['wide', '宽']]} />
        </Line>
        <Line label="纸张颜色" hint="深色模式下不起作用。">
          <Choice label="纸张颜色" value={p.paper} onChange={(v) => set('paper', v)} options={[['white', '白'], ['warm', '米黄']]} />
        </Line>
      </div>
      <div ref={group} className="bg-card divide-y rounded-xl border">
        <Line label="双栏点击定位" hint="点击原文页或独立滚动的编辑页任一栏，在对侧定位。">
          <Switch aria-label="双栏点击定位" checked={p.clickLocation} onCheckedChange={(value) => set('clickLocation', value)} />
        </Line>
        <Line label="扫描件 OCR" hint={checking ? '正在检测…' : status?.state === 'ready' ? '可用 · OCRmyPDF ' + (status.version ?? '') : status?.state === 'language' ? '缺少所选语言包' : status?.state === 'broken' ? 'OCRmyPDF 无法运行，请检查安装和依赖。' : '扫描件需要在本机安装 OCRmyPDF。'}>
          <Button size="sm" variant="outline" disabled={checking} onClick={() => void recheck()}>重新检测</Button>
        </Line>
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
            <select id="ocr-language" className="rounded border bg-background px-2 py-1" value={p.ocr.language} onChange={(e) => set('ocr', { ...p.ocr, language: e.target.value as ReadingPrefs['ocr']['language'] })}>
              <option value="eng">英文</option><option value="chi_sim">简体中文</option><option value="eng+chi_sim">中英混合</option>
            </select>
            {p.hideOcrHint && <Button size="sm" variant="ghost" onClick={() => set('hideOcrHint', false)}>恢复扫描件提示</Button>}
          </div>
          <label className="my-2 block" htmlFor="ocr-path">OCRmyPDF 路径（可选）</label>
          <Input id="ocr-path" className="h-8" placeholder="自动查找" value={p.ocr.path} onChange={(e) => set('ocr', { ...p.ocr, path: e.target.value })} />
        </details>
      </div>
    </>
  )
}
