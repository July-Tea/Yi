import { useEffect, useRef, useState } from 'react'
import { Check, Loader2, Minus, X } from 'lucide-react'
import type { ModelCheck, ModelCheckResult, Settings } from '@shared/types'
import { Markdown } from '@/components/markdown'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'

type Line = { state: 'wait' | 'run' | 'skip' } | ({ state: 'done' } & ModelCheckResult)
type Lines = Partial<Record<ModelCheck, Line>>

const KINDS = {
  agent: {
    checks: [['reply', '连接并回复'], ['image', '看图'], ['tool', '调用工具'], ['toolImage', '看懂工具给的图']] as [ModelCheck, string][],
    idle: '检查能否连上，以及看图和调用工具的能力。',
    pass: '四项都通过，可以用来转录和对话。'
  },
  local: {
    checks: [['toolImage', '调用工具并看图']] as [ModelCheck, string][],
    idle: '让它用一次工具、看一张图。',
    pass: '通过，可以用来转录和对话。'
  },
  worker: {
    checks: [['translate', '试译一句']] as [ModelCheck, string][],
    idle: '试译一句带公式的话。',
    pass: '可以用来翻译。'
  }
}

/** 模型组的最后一行：用现在填的内容测，不用先保存。改了哪一项，之前的结果就不算数了。 */
export function ModelTest({ kind, value }: { kind: 'agent' | 'worker'; value: Settings }) {
  const own = !!(value.workerCodex || value.workerClaude || value.baseUrl.trim() || value.model.trim() || value.apiKey.trim())
  const agent = value.agentCodex ? 'Codex' : value.agentClaude ? 'Claude Code' : ''
  const local = kind === 'agent' || !own ? agent : value.workerCodex ? 'Codex' : value.workerClaude ? 'Claude Code' : ''
  const { checks, idle, pass } = KINDS[kind === 'agent' && local ? 'local' : kind]
  const [lines, setLines] = useState<Lines | null>(null)
  const run = useRef('')

  const model = local || (kind === 'worker' && value.model.trim()) || value.agentModel.trim() || value.model.trim()
  const ready = !!local || !!(model && (value.agentKey.trim() || value.apiKey.trim()))
  const stamp = JSON.stringify([value.agentBaseUrl, value.agentModel, value.agentKey, value.baseUrl, value.model, value.apiKey, value.targetLanguage, value.agentClaude, value.agentCodex, value.workerClaude, value.workerCodex])

  const drop = () => {
    if (run.current) void window.yi.settings.stopTest(run.current)
    run.current = ''
  }
  useEffect(() => () => { drop(); setLines(null) }, [stamp])

  const start = async () => {
    const id = (run.current = crypto.randomUUID())
    const put = (check: ModelCheck, line: Line) => { if (run.current === id) setLines((all) => ({ ...all, [check]: line })) }
    const one = async (check: ModelCheck) => {
      if (run.current !== id) return false // 刚好在这时停的
      put(check, { state: 'run' })
      const result = await window.yi.settings.test(id, value, check).catch((e): ModelCheckResult => ({ ok: false, ms: 0, reason: String(e instanceof Error ? e.message : e) }))
      put(check, { state: 'done', ...result })
      return result.ok
    }
    const [first, ...rest] = checks.map(([check]) => check)
    setLines(Object.fromEntries(checks.map(([check]) => [check, { state: 'wait' }])))
    // 连都连不上，后面的不用试
    if (await one(first)) await Promise.all(rest.map(one))
    else rest.forEach((check) => put(check, { state: 'skip' }))
    if (run.current === id) drop()
  }
  const stop = () => { drop(); setLines(null) }

  const all = lines ? checks.map(([check]) => lines[check]!) : []
  const busy = all.some((l) => l.state === 'wait' || l.state === 'run')
  const bad = all.filter((l) => l.state === 'done' && !l.ok).length
  const hint = !ready ? '先填好模型和 API Key。'
    : busy ? `正在测 ${model}…`
    : !lines ? (kind === 'worker' && !own ? `${idle}现在沿用 Agent 模型。` : idle)
    : !bad ? pass
    : kind !== 'agent' || local ? '没通过，原因见下。'
    : all.some((l) => l.state === 'skip') ? '没通过，检查上面填的内容。'
    : `${bad} 项没通过，转录和对话会受影响，建议换个模型。`

  return (
    <div data-model-test={kind}>
      <div className="flex min-h-14 items-center justify-between gap-6 px-4 py-3">
        <div className="min-w-0">
          <p className="text-sm">测试</p>
          <p role="status" className={cn('mt-0.5 text-xs leading-relaxed break-words', bad && !busy ? 'text-destructive' : 'text-muted-foreground')}>{hint}</p>
        </div>
        {busy
          ? <Button variant="outline" size="sm" className="shrink-0" onClick={stop}>停止</Button>
          : <Button variant="outline" size="sm" className="shrink-0" disabled={!ready} onClick={() => void start()}>{lines ? '重新测试' : '测试'}</Button>}
      </div>
      {lines && (
        <ul className="grid gap-2.5 px-4 pb-4" aria-label="测试结果">
          {checks.map(([check, label]) => {
            const line = lines[check]!
            const done = line.state === 'done' ? line : null
            return (
              <li key={check} className="grid grid-cols-[1rem_minmax(0,1fr)_auto] gap-x-2.5 text-sm">
                <span className="flex h-5 items-center">
                  {done ? (done.ok ? <Check className="text-signal size-4" aria-label="通过" /> : <X className="text-destructive size-4" aria-label="没通过" />)
                    : line.state === 'run' ? <Loader2 className="text-muted-foreground size-4 animate-spin motion-reduce:animate-none" aria-label="正在测" />
                    : <Minus className="text-muted-foreground/60 size-4" aria-hidden />}
                </span>
                <span className={cn(!done && 'text-muted-foreground')}>{label}</span>
                <span className="text-muted-foreground text-xs leading-5 tabular-nums">{done ? `${(done.ms / 1000).toFixed(1)} 秒` : line.state === 'skip' ? '没有测' : ''}</span>
                {done?.reason && <p className="text-muted-foreground col-span-2 col-start-2 mt-0.5 text-xs leading-relaxed break-words select-text">{done.reason}</p>}
                {done?.sample && (
                  <div className="col-span-2 col-start-2 mt-2 grid gap-1.5 select-text">
                    <Markdown docId="" sidebar className="[--foreground:var(--muted-foreground)]">{done.sample.from}</Markdown>
                    <Markdown docId="" sidebar>{done.sample.to}</Markdown>
                  </div>
                )}
              </li>
            )
          })}
        </ul>
      )}
    </div>
  )
}
