/** 模型从哪来：自定义的接口，或这台电脑上的 Claude Code。没装 Claude Code 就没有这个选择。 */
import type { ReactNode } from 'react'
import { Loader2 } from 'lucide-react'
import type { ClaudeStatus } from '@shared/types'
import { Group, Row } from '@/components/settings-row'
import { Button } from '@/components/ui/button'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { leftOf, whenOf, type useClaude } from '@/lib/claude'
import { cn } from '@/lib/utils'

/** 以后多一种来源，在这里加一项 */
const SOURCES = [{ id: 'custom', name: '自定义' }, { id: 'claude', name: 'Claude Code' }]
const MODELS = [{ id: 'opus', name: 'Opus', hint: '最仔细，最费额度。' }, { id: 'sonnet', name: 'Sonnet', hint: '速度和质量均衡。' }, { id: 'haiku', name: 'Haiku', hint: '最快，最省额度。' }]

function Pick({ label, value, options, onChange }: { label: string; value: string; options: { id: string; name: string }[]; onChange(v: string): void }) {
  return (
    <Select value={value} onValueChange={onChange}>
      <SelectTrigger size="sm" className="w-72" aria-label={label}><SelectValue /></SelectTrigger>
      <SelectContent>{options.map((o) => <SelectItem key={o.id} value={o.id}>{o.name}</SelectItem>)}</SelectContent>
    </Select>
  )
}

function Account({ status, busy, onCheck }: { status: ClaudeStatus; busy: boolean; onCheck(): void }) {
  const said = !status.installed ? '这台电脑上没有找到 Claude Code。装好后重新检测，或换回自定义。'
    : !status.signedIn ? '还没有登录。在终端运行 claude 登录，再重新检测。'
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

/** 一组模型设置。claude 是选中的 Claude Code 模型，空的就是自定义，显示 children。 */
export function ModelSource({ title, note, claudeNote, claude, first, account, onClaude, test, children }: {
  title: string; note: string; claudeNote: string; claude: string
  /** 换到 Claude Code 时先选上哪个 */
  first: string
  account?: ReturnType<typeof useClaude>
  onClaude(model: string): void; test: ReactNode; children: ReactNode
}) {
  return (
    <Group title={title} note={claude ? claudeNote : note}>
      {(claude || account?.status?.installed) && (
        <Row label="来源"><Pick label={`${title}的来源`} value={claude ? 'claude' : 'custom'} options={SOURCES} onChange={(v) => onClaude(v === 'claude' ? claude || first : '')} /></Row>
      )}
      {claude ? <Row label="模型" hint={MODELS.find((m) => m.id === claude)?.hint}><Pick label={`${title}用哪个 Claude`} value={claude} options={MODELS} onChange={onClaude} /></Row> : children}
      {claude && account?.status && <Account status={account.status} busy={account.busy} onCheck={() => void account.check(true)} />}
      {test}
    </Group>
  )
}
