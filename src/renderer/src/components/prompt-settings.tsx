/** 设置里的「提示词」：左边是名字，右边写内容。改了就存。 */
import { useEffect, useRef, useState } from 'react'
import { CopyPlus, Plus, Search, Trash2 } from 'lucide-react'
import { movePrompt, promptTitle, searchPrompts, tidyPrompts, type Prompt } from '@shared/prompts'
import { PROMPT_TEXT, PromptUse } from '@/components/prompt-form'
import { FillArea } from '@/components/prompt-text'
import { Button } from '@/components/ui/button'
import { changePrompts, newPrompt, useMaybePrompts } from '@/lib/prompts'
import { cn } from '@/lib/utils'

export function PromptSettings() {
  const list = useMaybePrompts()
  const [picked, setPicked] = useState<string>()
  const [find, setFind] = useState('')
  const [gone, setGone] = useState<{ prompt: Prompt; at: number } | null>(null)
  const name = useRef<HTMLInputElement>(null)
  const rows = useRef<HTMLDivElement>(null)
  const dragging = useRef<string>(undefined)
  const loaded = !!list
  // 一条都没有时就是一张空白的，直接写；走的时候什么都没写的不留
  useEffect(() => {
    if (!loaded) return
    changePrompts((l) => (l.length ? l : [newPrompt()]))
    return () => changePrompts(tidyPrompts)
  }, [loaded])
  if (!list) return null
  const now = list.find((p) => p.id === picked) ?? list[0]
  const shown = searchPrompts(list, find)
  const set = (patch: Partial<Prompt>) => changePrompts((l) => l.map((p) => (p.id === now.id ? { ...p, ...patch } : p)))
  /** 换到另一条；原来那条要是空的就不留 */
  const show = (id: string) => { setPicked(id); changePrompts((l) => { const next = l.filter((p) => p.id === id || p.name.trim() || p.text.trim()); return next.length === l.length ? l : next }) }
  const add = () => {
    const p = newPrompt()
    setFind(''); setGone(null); setPicked(p.id)
    changePrompts((l) => [p, ...tidyPrompts(l)])
    requestAnimationFrame(() => { rows.current?.scrollTo({ top: 0 }); name.current?.focus() })
  }
  const copy = () => { const p = newPrompt({ ...now, name: `${promptTitle(now)} 2` }); setPicked(p.id); changePrompts((l) => l.flatMap((x) => (x.id === now.id ? [x, p] : [x]))) }
  const remove = () => {
    const at = list.indexOf(now)
    const rest = list.filter((p) => p !== now)
    const next = rest.length ? rest : [newPrompt()]
    setGone(now.name.trim() || now.text.trim() ? { prompt: now, at } : null)
    setPicked(next[Math.min(at, next.length - 1)].id)
    changePrompts(() => next)
  }
  const restore = () => { if (!gone) return; changePrompts((l) => { const next = [...tidyPrompts(l)]; next.splice(gone.at, 0, gone.prompt); return next }); setPicked(gone.prompt.id); setGone(null) }
  return (
    <div data-prompts="" className="grid min-h-0 flex-1 grid-cols-[13.75rem_minmax(0,1fr)]">
      <div className="flex min-h-0 flex-col border-r">
        <div className="flex items-center gap-1 pt-3 pr-2 pb-2 pl-3">
          <label className="focus-within:border-foreground/40 flex h-8 min-w-0 flex-1 items-center gap-1.5 rounded-md border px-2">
            <Search aria-hidden className="text-muted-foreground size-3.5 shrink-0" />
            <input aria-label="搜索提示词" value={find} onChange={(e) => setFind(e.target.value)} className="min-w-0 flex-1 bg-transparent text-sm outline-none" />
          </label>
          <Button type="button" size="icon-sm" variant="ghost" aria-label="新建提示词" title="新建提示词" onClick={add}><Plus /></Button>
        </div>
        <div data-lane="" ref={rows} className="min-h-0 flex-1 overflow-auto px-2 pb-2">
          {shown.map((p) => {
            const on = p === now
            return (
              <button
                key={p.id} type="button" aria-current={on || undefined} draggable
                className={cn('focus-visible:ring-ring/50 flex w-full items-baseline gap-2 rounded-md px-2.5 py-1.5 text-left text-sm leading-5 outline-none focus-visible:ring-2', on ? 'bg-accent font-medium' : 'hover:bg-accent/60', !p.name.trim() && 'text-muted-foreground')}
                onClick={() => show(p.id)}
                onDragStart={(e) => { dragging.current = p.id; e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', '') }}
                onDragOver={(e) => { if (!dragging.current) return; e.preventDefault(); if (dragging.current !== p.id) changePrompts((l) => movePrompt(l, dragging.current!, l.findIndex((x) => x.id === p.id))) }}
                onDrop={(e) => e.preventDefault()}
                onDragEnd={() => { dragging.current = undefined }}
                onKeyDown={(e) => { if (!e.altKey || (e.key !== 'ArrowUp' && e.key !== 'ArrowDown')) return; e.preventDefault(); changePrompts((l) => movePrompt(l, p.id, l.indexOf(p) + (e.key === 'ArrowUp' ? -1 : 1))) }}
              >
                <span className="min-w-0 flex-1 truncate">{promptTitle(p)}</span>
                <span className="text-muted-foreground shrink-0 text-xs font-normal">{[p.ask && '研究', p.edit && '修改'].filter(Boolean).join(' ')}</span>
              </button>
            )
          })}
        </div>
        {gone && (
          <div role="status" className="text-muted-foreground flex h-11 shrink-0 items-center gap-1 border-t pr-2 pl-4 text-xs">
            <span className="min-w-0 flex-1 truncate">已删除「{promptTitle(gone.prompt)}」</span>
            <Button type="button" size="xs" variant="ghost" className="text-foreground" onClick={restore}>撤销</Button>
          </div>
        )}
      </div>
      {now && (
        <div key={now.id} className="flex min-h-0 min-w-0 flex-col">
          <div className="flex items-start gap-0.5 pt-5 pr-3 pl-7">
            <input ref={name} aria-label="名字" placeholder="名字" value={now.name} onChange={(e) => set({ name: e.target.value })} className="placeholder:text-muted-foreground/70 min-w-0 flex-1 bg-transparent text-xl leading-7 font-semibold outline-none" />
            <Button type="button" size="icon-sm" variant="ghost" className="text-muted-foreground" aria-label="再存一份" title="再存一份" disabled={!now.name.trim() && !now.text.trim()} onClick={copy}><CopyPlus /></Button>
            <Button type="button" size="icon-sm" variant="ghost" className="text-muted-foreground" aria-label="删除" title="删除" onClick={remove}><Trash2 /></Button>
          </div>
          <div className="flex min-h-0 flex-1 flex-col overflow-auto px-7 pt-3 pb-6">
            <div className="flex grow"><FillArea fill aria-label="内容" placeholder="内容" value={now.text} onChange={(e) => set({ text: e.target.value })} className={cn(PROMPT_TEXT, 'min-h-full')} /></div>
          </div>
          <div className="flex h-11 shrink-0 items-center justify-end border-t px-3"><PromptUse value={now} onChange={set} /></div>
        </div>
      )}
    </div>
  )
}
