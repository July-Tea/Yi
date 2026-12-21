import { useEffect, useId, useState } from 'react'
import { Plus, Trash2 } from 'lucide-react'
import { toast } from 'sonner'
import type { Preference } from '@shared/types'
import { Button } from '@/components/ui/button'
import { Switch } from '@/components/ui/switch'
import { cn } from '@/lib/utils'

/** 设置里的「偏好」：看 Agent 记下了什么，改、停用、删除，或自己加一条。改动立即生效。 */
export function PreferenceSettings() {
  const [items, setItems] = useState<Preference[] | null>(null)
  const [draft, setDraft] = useState('')
  const [loadFailed, setLoadFailed] = useState(false)
  const [adding, setAdding] = useState(false)
  const draftId = useId()
  const fail = (e: unknown) => toast.error(e instanceof Error ? e.message : String(e))

  useEffect(() => {
    void window.yi.memory.list().then(setItems, () => setLoadFailed(true))
  }, [])

  const add = async () => {
    const text = draft.trim()
    if (!text || !items || adding) return
    setAdding(true)
    try {
      const next = await window.yi.memory.add(text)
      setItems(next)
      if (next.length === items.length) toast.info('已经有这条偏好了')
      else setDraft((current) => current === draft ? '' : current)
    } catch (e) {
      fail(e)
    } finally {
      setAdding(false)
    }
  }

  return (
    <section className="grid min-w-0 gap-6 pt-1">
      <p className="text-muted-foreground text-[13px] leading-6">记住你的处理习惯，用于之后的整理、复核和翻译。</p>

      <form className="bg-muted/45 focus-within:ring-ring/30 flex min-w-0 items-end gap-3 rounded-lg px-3 py-2 focus-within:ring-2" onSubmit={(e) => { e.preventDefault(); void add() }}>
        <label htmlFor={draftId} className="sr-only">新增偏好</label>
        <textarea
          id={draftId}
          value={draft}
          placeholder="添加一条偏好…"
          rows={1}
          className="placeholder:text-muted-foreground min-h-8 w-full min-w-0 resize-none bg-transparent py-1 text-sm leading-6 outline-none [field-sizing:content]"
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault()
              void add()
            }
          }}
        />
        <Button variant="ghost" size="icon" type="submit" className="size-8 shrink-0" aria-label="添加偏好" disabled={!items || !draft.trim() || adding}><Plus className="size-4" /></Button>
      </form>

      <div className="grid min-w-0 gap-2">
        {loadFailed && <p role="alert" className="text-destructive text-sm">无法读取偏好。请重新打开此页重试。</p>}
        {!items && !loadFailed && <p role="status" className="text-muted-foreground text-sm">正在读取偏好…</p>}
        {items?.length === 0 && <p className="text-muted-foreground/70 py-10 text-center text-sm">还没有保存的偏好</p>}
        {!!items?.length && (
          <ul className="min-w-0 divide-y divide-border/50">
            {items.map((p, index) => (
              <li key={p.id} className="group flex min-w-0 items-start gap-3 py-4 first:pt-0">
                <textarea
                  rows={1}
                  defaultValue={p.text}
                  aria-label={`第 ${index + 1} 条偏好的内容`}
                  className={cn('hover:bg-muted/30 focus-visible:bg-muted/40 focus-visible:ring-ring/50 min-h-8 w-full min-w-0 resize-none rounded-md bg-transparent px-3 py-1 text-sm leading-6 outline-none focus-visible:ring-2 [field-sizing:content]', !p.enabled && 'text-muted-foreground')}
                  onBlur={async (e) => {
                    const field = e.currentTarget
                    const text = field.value.trim()
                    if (!text || text === p.text) {
                      field.value = p.text
                      return
                    }
                    try {
                      const next = await window.yi.memory.update(p.id, { text })
                      setItems(next)
                      if (field.value.trim() === text) field.value = next.find((item) => item.id === p.id)?.text ?? p.text
                    } catch (error) {
                      fail(error)
                    }
                  }}
                />
                <div className="flex h-8 shrink-0 items-center gap-2">
                  <Button variant="ghost" size="icon" type="button" className="text-muted-foreground hover:text-destructive size-8 shrink-0 opacity-0 transition-opacity motion-reduce:transition-none group-hover:opacity-100 group-focus-within:opacity-100 focus-visible:opacity-100 [@media(hover:none)]:opacity-100" aria-label={`删除第 ${index + 1} 条偏好`} onClick={() => void window.yi.memory.remove(p.id).then(setItems, fail)}><Trash2 className="size-3.5" /></Button>
                  <Switch checked={p.enabled} aria-label={`启用第 ${index + 1} 条偏好`} onCheckedChange={(enabled) => void window.yi.memory.update(p.id, { enabled }).then(setItems, fail)} />
                </div>
              </li>
            ))}
          </ul>
        )}
        {!!items?.length && <p className="text-muted-foreground px-3 pt-1 text-xs leading-5">编辑后自动保存，停用后保留记录。</p>}
      </div>
    </section>
  )
}
