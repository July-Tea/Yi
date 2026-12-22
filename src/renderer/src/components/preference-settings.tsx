import { useEffect, useId, useRef, useState } from 'react'
import { Trash2 } from 'lucide-react'
import { toast } from 'sonner'
import type { Preference } from '@shared/types'
import { Button } from '@/components/ui/button'
import { Switch } from '@/components/ui/switch'
import { cn } from '@/lib/utils'

const examples = ['删掉目录和图表目录', '图注统一写成 “Figure 1.”', '人名保留英文，不翻译']

/** 来源与日期：分得清哪些是自己写的，哪些是 Agent 从对话里记下的。 */
function origin(p: Preference) {
  const from = p.source === 'chat' ? '来自对话' : '手动添加'
  const at = new Date(p.createdAt)
  if (Number.isNaN(at.getTime())) return from
  const sameYear = at.getFullYear() === new Date().getFullYear()
  return `${at.toLocaleDateString('zh-CN', { year: sameYear ? undefined : 'numeric', month: 'long', day: 'numeric' })}${from}`
}

function PreferenceRow({ item, index, onUpdate, onRemove }: {
  item: Preference
  index: number
  onUpdate(patch: { text?: string; enabled?: boolean }): Promise<Preference | undefined>
  onRemove(): void
}) {
  const save = async (field: HTMLTextAreaElement) => {
    const text = field.value.trim()
    if (!text || text === item.text) {
      field.value = item.text
      return
    }
    const saved = await onUpdate({ text })
    if (saved && field.value.trim() === text) field.value = saved.text
  }
  return (
    <li className="group flex min-w-0 items-start gap-3 py-2.5 pr-4 pl-2">
      <div className="min-w-0 flex-1">
        <textarea
          rows={1}
          defaultValue={item.text}
          data-own-escape
          aria-label={`第 ${index + 1} 条偏好的内容`}
          className={cn('hover:bg-muted/50 focus-visible:bg-muted/50 focus-visible:ring-ring/50 block w-full min-w-0 resize-none rounded-md bg-transparent px-2 py-1 text-sm leading-6 outline-none focus-visible:ring-2 [field-sizing:content]', !item.enabled && 'text-muted-foreground')}
          onBlur={(e) => void save(e.currentTarget)}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing) return
            if (e.key === 'Escape') e.currentTarget.value = item.text
            else if (e.key !== 'Enter' || e.shiftKey) return
            e.preventDefault()
            e.currentTarget.blur()
          }}
        />
        <p className="text-muted-foreground px-2 text-xs leading-5">{origin(item)}{!item.enabled && '，已停用'}</p>
      </div>
      <div className="flex h-8 shrink-0 items-center gap-2">
        <Button
          variant="ghost" size="icon" type="button" aria-label={`删除第 ${index + 1} 条偏好`} onClick={onRemove}
          className="text-muted-foreground hover:text-destructive size-8 opacity-0 transition-opacity group-focus-within:opacity-100 group-hover:opacity-100 focus-visible:opacity-100 motion-reduce:transition-none [@media(hover:none)]:opacity-100"
        ><Trash2 className="size-3.5" /></Button>
        <Switch checked={item.enabled} aria-label={`启用第 ${index + 1} 条偏好`} onCheckedChange={(enabled) => void onUpdate({ enabled })} />
      </div>
    </li>
  )
}

/** 设置里的「偏好」：看 Agent 记下了什么，改、停用、删除，或自己加一条。改动立即生效。 */
export function PreferenceSettings() {
  const [items, setItems] = useState<Preference[] | null>(null)
  const [draft, setDraft] = useState('')
  const [loadFailed, setLoadFailed] = useState(false)
  const [adding, setAdding] = useState(false)
  const [removed, setRemoved] = useState<Preference | null>(null)
  const draftField = useRef<HTMLTextAreaElement>(null)
  const draftId = useId()
  const fail = (e: unknown) => void toast.error(e instanceof Error ? e.message : String(e))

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

  const update = async (id: string, patch: { text?: string; enabled?: boolean }) => {
    try {
      const next = await window.yi.memory.update(id, patch)
      setItems(next)
      return next.find((p) => p.id === id)
    } catch (e) {
      fail(e)
    }
  }

  const remove = async (p: Preference) => {
    try {
      setItems(await window.yi.memory.remove(p.id))
      setRemoved(p)
    } catch (e) {
      fail(e)
    }
  }

  // 撤销＝重新加回（排到末尾）；原来停用的仍保持停用
  const restore = async (p: Preference) => {
    try {
      let next = await window.yi.memory.add(p.text)
      const back = next.find((x) => x.text === p.text)
      if (back && !p.enabled) next = await window.yi.memory.update(back.id, { enabled: false })
      setItems(next)
      setRemoved(null)
      draftField.current?.focus()
    } catch (e) {
      fail(e)
    }
  }

  const active = items?.filter((p) => p.enabled).length ?? 0

  return (
    <>
      <section className="grid min-w-0 gap-2">
        <div className="px-1">
          <label htmlFor={draftId} className="text-sm font-medium">新增偏好</label>
          <p className="text-muted-foreground mt-0.5 text-xs">写下你的处理习惯，之后的整理、复核、翻译和对话都会照做。</p>
        </div>
        <form className="bg-card focus-within:border-ring focus-within:ring-ring/30 min-w-0 rounded-xl border focus-within:ring-2" onSubmit={(e) => { e.preventDefault(); void add() }}>
          <textarea
            ref={draftField}
            id={draftId}
            value={draft}
            placeholder="例如：参考文献保留原文，不翻译"
            rows={2}
            className="placeholder:text-muted-foreground block max-h-48 min-h-16 w-full min-w-0 resize-none bg-transparent px-4 pt-3 text-sm leading-6 outline-none [field-sizing:content]"
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault()
                void add()
              }
            }}
          />
          <div className="flex items-center justify-between gap-3 py-2 pr-2 pl-4">
            <span className="text-muted-foreground text-xs">按回车添加</span>
            <Button size="sm" type="submit" disabled={!items || !draft.trim() || adding}>添加</Button>
          </div>
        </form>
      </section>

      <section className="grid min-w-0 gap-2">
        <div className="px-1">
          <h4 className="text-sm font-medium">已保存的偏好</h4>
          {!!items?.length && <p className="text-muted-foreground mt-0.5 text-xs tabular-nums">共 {items.length} 条，启用 {active} 条。点文字即可修改，自动保存。</p>}
        </div>
        {loadFailed && <p role="alert" className="text-destructive px-1 text-sm">无法读取偏好。请重新打开此页重试。</p>}
        {!items && !loadFailed && <p role="status" className="text-muted-foreground px-1 text-sm">正在读取偏好…</p>}
        {items?.length === 0 && (
          <div className="grid gap-3 rounded-xl border border-dashed px-4 py-5">
            <div>
              <p className="text-sm">还没有保存的偏好</p>
              <p className="text-muted-foreground mt-0.5 text-xs leading-5">在对话里告诉 Agent 你的习惯，它也会记到这里。或者从一个例子开始：</p>
            </div>
            <div className="flex flex-wrap gap-2">
              {examples.map((text) => (
                <Button key={text} type="button" variant="outline" size="sm" className="font-normal" onClick={() => { setDraft(text); draftField.current?.focus() }}>{text}</Button>
              ))}
            </div>
          </div>
        )}
        {!!items?.length && (
          <ul className="bg-card min-w-0 divide-y overflow-hidden rounded-xl border">
            {items.map((p, index) => (
              <PreferenceRow key={p.id} item={p} index={index} onUpdate={(patch) => update(p.id, patch)} onRemove={() => void remove(p)} />
            ))}
          </ul>
        )}
        {removed && (
          <div role="status" className="text-muted-foreground flex min-w-0 items-center gap-2 px-1 text-xs">
            <span className="min-w-0 truncate">已删除“{removed.text}”</span>
            <Button key={removed.id} autoFocus type="button" variant="ghost" size="sm" className="text-foreground h-7 shrink-0 px-2 text-xs" onClick={() => void restore(removed)}>撤销</Button>
          </div>
        )}
      </section>
    </>
  )
}
