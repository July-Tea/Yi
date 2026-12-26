/** 模型从哪来：自定义的接口，或这台电脑上的 Claude Code、Codex。没装的不出现；它们用的是自己配的接口时，额度那些都不显示。 */
import type { ReactNode } from 'react'
import { Loader2 } from 'lucide-react'
import type { ClaudeStatus, CodexStatus } from '@shared/types'
import { Group, Row } from '@/components/settings-row'
import { Button } from '@/components/ui/button'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { leftOf, whenOf } from '@/lib/claude'
import { cn } from '@/lib/utils'

/** 以后多一种来源，在这里加一项 */
const SOURCES = [{ id: 'custom', name: '自定义' }, { id: 'claude', name: 'Claude Code' }, { id: 'codex', name: 'Codex' }] as const
export type Source = (typeof SOURCES)[number]['id']
const MODELS = [{ id: 'opus', name: 'Opus', hint: '最仔细，最费额度。' }, { id: 'sonnet', name: 'Sonnet', hint: '速度和质量均衡。' }, { id: 'haiku', name: 'Haiku', hint: '最快，最省额度。' }]
/** 三方接口的模型名各不相同：可以不指定，用它自己设的 */
const OWN = { id: 'default', name: '默认', hint: '用 Claude Code 自己设的模型。' }

function Pick({ label, value, options, onChange }: { label: string; value: string; options: readonly { id: string; name: string }[]; onChange(v: string): void }) {
  return (
    <Select value={value} onValueChange={onChange}>
      <SelectTrigger size="sm" className="w-72" aria-label={label}><SelectValue /></SelectTrigger>
      <SelectContent>{options.map((o) => <SelectItem key={o.id} value={o.id}>{o.name}</SelectItem>)}</SelectContent>
    </Select>
  )
}

function Account({ name, login, status, busy, onCheck }: { name: string; login: string; status: ClaudeStatus; busy: boolean; onCheck(): void }) {
  const said = !status.installed ? `这台电脑上没有找到 ${name}。装好后重新检测，或换回自定义。`
    : !status.signedIn ? `还没有登录。在终端运行 ${login} 登录，再重新检测。`
    : status.limits.length ? '' : '暂时查不到。'
  return (
    <div data-claude="" className="flex min-h-14 items-center justify-between gap-6 px-4 py-3">
      <div className="min-w-0">
        <p className="text-sm">剩余额度</p>
        {said && <p className="text-muted-foreground mt-0.5 text-xs leading-relaxed">{said}</p>}
        {!!status.limits.length && (
          <dl className="text-muted-foreground mt-1 grid w-fit grid-cols-[auto_auto_auto] gap-x-4 gap-y-0.5 text-xs leading-relaxed tabular-nums">
            {status.limits.map((l) => (
              <div key={l.name} className="col-span-3 grid grid-cols-subgrid">
                <dt>{l.name}</dt>
                <dd className={cn('text-right', leftOf(l) < 10 ? 'text-destructive' : 'text-foreground')}>剩 {leftOf(l)}%</dd>
                <dd>{l.resets ? `${whenOf(l.resets)} 恢复` : ''}</dd>
              </div>
            ))}
          </dl>
        )}
      </div>
      <Button variant="outline" size="sm" className="shrink-0" disabled={busy} onClick={onCheck}>{busy && <Loader2 className="animate-spin motion-reduce:animate-none" />}重新检测</Button>
    </div>
  )
}

type Local<S> = { status: S | null; busy: boolean; check(force: boolean): Promise<void> }

/** 一组模型设置。source 是现在选的来源，自定义时显示 children。 */
export function ModelSource({ title, does, custom, reminds = false, source, model, first, claude, codex, onPick, test, children }: {
  title: string
  /** 交给它做什么 */
  does: string
  /** 自定义时的说明 */
  custom: string
  /** 额度少了会提醒 */
  reminds?: boolean
  source: Source
  /** 选中的 Claude Code 或 Codex 模型 */
  model: string
  /** 换到 Claude Code 时先选上哪个；Codex 先选它自己设的那个 */
  first: string
  claude: Local<ClaudeStatus>; codex: Local<CodexStatus>
  onPick(source: Source, model: string): void; test: ReactNode; children: ReactNode
}) {
  const has = { custom: true, claude: !!claude.status?.installed, codex: !!codex.status?.preferred }
  const sources = SOURCES.filter((s) => s.id === source || has[s.id])
  const firsts = { custom: '', claude: claude.status?.own ? OWN.id : first, codex: codex.status?.preferred ?? '' }
  const local = source === 'custom' ? null : { claude: { ...claude, name: 'Claude Code', login: 'claude' }, codex: { ...codex, name: 'Codex', login: 'codex login' } }[source]
  const own = !!local?.status?.own
  const named = MODELS.map((m) => (own ? { id: m.id, name: m.name, hint: undefined } : m))
  const list = source === 'codex' ? codex.status?.models ?? [] : own || model === OWN.id ? [OWN, ...named] : named
  // 选过的模型现在没有了也要显示出来，不悄悄换掉
  const models = list.some((m) => m.id === model) ? list : [{ id: model, name: model }, ...list]
  const note = !local ? custom
    : own ? `${does}都交给这台电脑上的 ${local.name}，用它自己配的接口。`
    : `${does}都交给这台电脑上登录的 ${local.name}，额度算在你自己的订阅里。${reminds ? '剩不到 10% 时，每少 1% 提醒一次。' : ''}`
  return (
    <Group title={title} note={note}>
      {sources.length > 1 && (
        <Row label="来源"><Pick label={`${title}的来源`} value={source} options={sources} onChange={(v) => { if (v !== source) onPick(v as Source, firsts[v as Source]) }} /></Row>
      )}
      {local ? <Row label="模型" hint={(models.find((m) => m.id === model) as { hint?: string } | undefined)?.hint}><Pick label={`${title}用哪个 ${source === 'codex' ? 'Codex 模型' : 'Claude'}`} value={model} options={models} onChange={(m) => onPick(source, m)} /></Row> : children}
      {local?.status && !own && <Account name={local.name} login={local.login} status={local.status} busy={local.busy} onCheck={() => void local.check(true)} />}
      {test}
    </Group>
  )
}
