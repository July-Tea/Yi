/** 设置 → 通知：哪几类要通知，出不出声。 */
import { CircleCheck, Hand, TriangleAlert, Volume2, VolumeX } from 'lucide-react'
import type { Settings } from '@shared/types'
import { Switch } from '@/components/ui/switch'
import { cn } from '@/lib/utils'

const KINDS = [
  { key: 'notifyAsk', label: '需要我处理时', Icon: Hand },
  { key: 'notifyDone', label: '转录、翻译和长任务完成时', Icon: CircleCheck },
  { key: 'notifyTrouble', label: '出错或卡住时', Icon: TriangleAlert }
] as const
type Key = (typeof KINDS)[number]['key'] | 'notifySound'

export function NoticeSettings({ value, onChange }: { value: Settings; onChange(k: Key, v: boolean): void }) {
  const row = (key: Key, label: string, Icon: typeof Hand) => (
    <div key={key} className="flex min-h-14 items-center gap-3 px-4">
      <Icon className={cn('size-4 shrink-0', value[key] ? 'text-foreground' : 'text-muted-foreground')} />
      <label htmlFor={key} className="flex-1 self-stretch py-4 text-sm">{label}</label>
      <Switch id={key} checked={value[key]} onCheckedChange={(v) => onChange(key, v)} />
    </div>
  )
  return (
    <>
      <div className="bg-card divide-y overflow-hidden rounded-xl border">{KINDS.map(({ key, label, Icon }) => row(key, label, Icon))}</div>
      <div className="bg-card overflow-hidden rounded-xl border">{row('notifySound', '提示音', value.notifySound ? Volume2 : VolumeX)}</div>
    </>
  )
}
