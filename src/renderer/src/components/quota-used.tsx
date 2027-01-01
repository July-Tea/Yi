import type { ClaudeLimit } from '@shared/types'
import { isLow, usedOf, whenOf } from '@/lib/claude'
import { cn } from '@/lib/utils'

/** Claude Code、Codex 各项额度用了多少 */
export const Used = ({ limits }: { limits?: ClaudeLimit[] }) => !!limits?.length && (
  <div data-quota="" title={limits.map((l) => `${l.name}额度已用 ${usedOf(l)}%${l.resets ? `，${whenOf(l.resets)} 恢复` : ''}`).join('\n')} className="flex gap-3">
    {limits.map((l) => <span key={l.name} className={cn(isLow(l) && 'text-destructive')}>{l.name}已用 {usedOf(l)}%</span>)}
  </div>
)
