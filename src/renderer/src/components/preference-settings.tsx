import { useEffect, useState } from 'react'
import { Plus, Trash2 } from 'lucide-react'
import { toast } from 'sonner'
import type { Preference } from '@shared/types'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Switch } from '@/components/ui/switch'
import { cn } from '@/lib/utils'

/** 设置里的「偏好」：看 Agent 记下了什么，改、停用、删除，或自己加一条。改动立即生效。 */
export function PreferenceSettings() {
  const [items, setItems] = useState<Preference[] | null>(null)
  const [draft, setDraft] = useState('')
  useEffect(() => { void window.yi.memory.list().then(setItems) }, [])
  const fail = (e: unknown) => toast.error(e instanceof Error ? e.message : String(e))

  const add = async () => {
    const text = draft.trim()
    if (!text) return
    try {
      const before = items?.length ?? 0
      const next = await window.yi.memory.add(text)
      setItems(next)
      if (next.length === before) toast.info('已经有这条偏好了')
      else setDraft('')
    } catch (e) { fail(e) }
  }

  return (
    <section className="grid gap-2">
      <div className="px-1">
        <h4 className="text-sm font-medium">我的偏好</h4>
        <p className="text-muted-foreground mt-0.5 text-xs leading-relaxed">在文档旁的 Agent 对话里说「以后都……」，它会自动记在这里；之后每次复核和对话都会遵守。不合适的可以停用或删除，立即生效。偏好不能让 Agent 删正文或改写原文，与这条冲突时以保留原文为准。</p>
      </div>
      <div className="bg-card divide-y overflow-hidden rounded-xl border">
        {items?.length === 0 && <p className="text-muted-foreground px-4 py-6 text-center text-xs">还没有偏好</p>}
        {items?.map((p) => (
          <div key={p.id} className="flex items-center gap-3 px-4 py-2.5">
            <Switch checked={p.enabled} aria-label="启用" onCheckedChange={(enabled) => void window.yi.memory.update(p.id, { enabled }).then(setItems, fail)} />
            <Input
              defaultValue={p.text}
              className={cn('h-8 border-transparent bg-transparent shadow-none focus-visible:border-input', !p.enabled && 'text-muted-foreground')}
              onBlur={(e) => { const text = e.target.value.trim(); if (text && text !== p.text) void window.yi.memory.update(p.id, { text }).then(setItems, fail); else e.target.value = p.text }}
            />
            <span className="text-muted-foreground w-10 shrink-0 text-right text-xs">{p.source === 'chat' ? '对话' : '手写'}</span>
            <Button variant="ghost" size="icon" className="text-muted-foreground hover:text-destructive size-7 shrink-0" aria-label="删除" onClick={() => void window.yi.memory.remove(p.id).then(setItems, fail)}><Trash2 className="size-3.5" /></Button>
          </div>
        ))}
        <div className="flex items-center gap-2 px-4 py-2.5">
          <Input value={draft} placeholder="自己写一条，例如：参考文献里的 DOI 链接保持原样" className="h-8" onChange={(e) => setDraft(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' && !e.nativeEvent.isComposing) void add() }} />
          <Button size="sm" variant="outline" className="shrink-0" disabled={!draft.trim()} onClick={() => void add()}><Plus />添加</Button>
        </div>
      </div>
    </section>
  )
}
