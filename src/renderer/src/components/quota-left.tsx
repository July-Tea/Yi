import type { ClaudeLimit } from '@shared/types'
import { leftOf, whenOf } from '@/lib/claude'
import { cn } from '@/lib/utils'

/** Claude Code、Codex 各项额度还剩多少 */
export const Left = ({ limits }: { limits?: ClaudeLimit[] }) => !!limits?.length && (
  <div data-left="" title={limits.map((l) => `${l.name}额度剩 ${leftOf(l)}%${l.resets ? `，${whenOf(l.resets)} 恢复` : ''}`).join('\n')} className="flex gap-3">
    {limits.map((l) => <span key={l.name} className={cn(leftOf(l) < 10 && 'text-destructive')}>{l.name}剩 {leftOf(l)}%</span>)}
  </div>
)
