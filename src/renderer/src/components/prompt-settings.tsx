/** 设置「指令」里的提问：提示词一条一行，点开写内容。改了就存。 */
import { useEffect, useRef, useState } from 'react'
import { ChevronLeft, ChevronRight, CopyPlus, Plus, Search, Trash2 } from 'lucide-react'
import { movePrompt, promptTitle, searchPrompts, tidyPrompts, type Prompt } from '@shared/prompts'
import { PROMPT_TEXT } from '@/components/prompt-form'
import { Blanks, FillArea } from '@/components/prompt-text'
import { RuleHead } from '@/components/rule-head'
import { Button } from '@/components/ui/button'
import { changePrompts, newPrompt, useMaybePrompts } from '@/lib/prompts'
import { cn } from '@/lib/utils'

/** 多到一眼看不完才给搜索框 */
const MANY = 8
/** 刚删掉的一条，回到列表时能撤销 */
let gone: { prompt: Prompt; at: number } | null = null

export function PromptList({ last, onOpen }: { last?: string; onOpen(id: string): void }) {
  const list = useMaybePrompts()
  const [find, setFind] = useState('')
  const [undo, setUndo] = useState(gone)
  const dragging = useRef<string>(undefined)
  useEffect(() => { gone = null }, [])
  if (!list) return null
  const add = () => { const p = newPrompt(); changePrompts((l) => [...tidyPrompts(l), p]); onOpen(p.id) }
  const restore = () => { if (!undo) return; changePrompts((l) => { const next = [...l]; next.splice(undo.at, 0, undo.prompt); return next }); setUndo(null) }
  const many = list.length >= MANY
  return (
    <div data-prompts="" className="grid min-w-0 gap-2">
      {many && (
        <label className="focus-within:border-foreground/40 flex h-8 min-w-0 items-center gap-1.5 rounded-md border px-2">
          <Search aria-hidden className="text-muted-foreground size-3.5 shrink-0" />
          <input aria-label="搜索提示词" value={find} onChange={(e) => setFind(e.target.value)} className="min-w-0 flex-1 bg-transparent text-sm outline-none" />
        </label>
      )}
      <div className="bg-card grid min-w-0 grid-cols-[fit-content(40%)_minmax(0,1fr)_auto] gap-x-4 divide-y overflow-hidden rounded-xl border">
        {searchPrompts(list, many ? find : '').map((p) => (
          <button
            key={p.id} type="button" draggable autoFocus={p.id === last}
            className="hover:bg-muted/50 focus-visible:bg-muted/50 col-span-full grid min-w-0 grid-cols-subgrid items-center px-4 py-3 text-left text-sm leading-6 outline-none"
            onClick={() => onOpen(p.id)}
            onDragStart={(e) => { dragging.current = p.id; e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', '') }}
            onDragOver={(e) => { if (!dragging.current) return; e.preventDefault(); if (dragging.current !== p.id) changePrompts((l) => movePrompt(l, dragging.current!, l.findIndex((x) => x.id === p.id))) }}
            onDrop={(e) => e.preventDefault()}
            onDragEnd={() => { dragging.current = undefined }}
            onKeyDown={(e) => { if (!e.altKey || (e.key !== 'ArrowUp' && e.key !== 'ArrowDown')) return; e.preventDefault(); changePrompts((l) => movePrompt(l, p.id, l.indexOf(p) + (e.key === 'ArrowUp' ? -1 : 1))) }}
          >
            <span className="min-w-0 truncate font-medium"><span aria-hidden className="text-signal mr-0.5 font-normal">/</span>{promptTitle(p)}</span>
            <span className="text-muted-foreground min-w-0 truncate"><Blanks text={p.text.trim()} /></span>
            <ChevronRight aria-hidden className="text-muted-foreground size-4 shrink-0" />
          </button>
        ))}
        <button type="button" aria-label="新增提示词" onClick={add} className="text-muted-foreground hover:bg-muted/50 focus-visible:bg-muted/50 col-span-full flex items-center gap-2 px-4 py-3 text-left text-sm leading-6 outline-none">
          <Plus aria-hidden className="size-4 shrink-0" />新增
        </button>
      </div>
      {undo && (
        <div role="status" className="text-muted-foreground flex min-w-0 items-center gap-2 px-1 text-xs">
          <span className="min-w-0 truncate">已删除“{promptTitle(undo.prompt)}”</span>
          <Button type="button" autoFocus variant="ghost" size="sm" className="text-foreground h-7 shrink-0 px-2 text-xs" onClick={restore}>撤销</Button>
        </div>
      )}
    </div>
  )
}

export function PromptEditor({ id, onBack }: { id: string; onBack(): void }) {
  const list = useMaybePrompts()
  const now = list?.find((p) => p.id === id)
  const name = useRef<HTMLInputElement>(null)
  const blank = !now?.name.trim() && !now?.text.trim()
  // 新的一条直接写；走的时候什么都没写的不留
  useEffect(() => {
    if (blank) name.current?.focus()
    return () => changePrompts(tidyPrompts)
  }, []) // eslint-disable-line react-hooks/exhaustive-deps
  if (!list || !now) return null
  const set = (patch: Partial<Prompt>) => changePrompts((l) => l.map((p) => (p.id === id ? { ...p, ...patch } : p)))
  const copy = () => { changePrompts((l) => l.flatMap((x) => (x.id === id ? [x, newPrompt({ ...x, name: `${promptTitle(x)} 2` })] : [x]))); onBack() }
  const remove = () => {
    gone = blank ? null : { prompt: now, at: list.indexOf(now) }
    changePrompts((l) => l.filter((p) => p.id !== id))
    onBack()
  }
  return (
    // Esc 先回到列表，再按才关设置
    <div data-prompt-editor="" data-own-escape="" className="flex min-h-0 min-w-0 flex-1 flex-col"
      onKeyDown={(e) => { if (e.key === 'Escape' && !e.nativeEvent.isComposing) { e.preventDefault(); onBack() } }}>
      <RuleHead className="pl-2.5">
        <Button type="button" size="sm" variant="ghost" className="text-muted-foreground hover:text-foreground h-7 gap-0.5 px-1 font-normal has-[>svg]:px-1" aria-label="返回" onClick={onBack}><ChevronLeft />提问</Button>
        <div className="mr-1 ml-auto flex items-center border-r pr-2">
          <Button type="button" size="icon" variant="ghost" className="text-muted-foreground hover:text-foreground size-7" aria-label="再存一份" title="再存一份" disabled={blank} onClick={copy}><CopyPlus className="size-3.5" /></Button>
          <Button type="button" size="icon" variant="ghost" className="text-muted-foreground hover:text-destructive size-7" aria-label="删除" title="删除" onClick={remove}><Trash2 className="size-3.5" /></Button>
        </div>
      </RuleHead>
      <div className="flex min-h-0 flex-1 flex-col overflow-auto px-8 pt-6 pb-6">
        <input ref={name} aria-label="名字" placeholder="名字" value={now.name} onChange={(e) => set({ name: e.target.value })} className="placeholder:text-muted-foreground/70 mb-3 w-full min-w-0 shrink-0 bg-transparent text-xl leading-7 font-semibold outline-none" />
        <div className="flex grow"><FillArea fill aria-label="内容" placeholder="内容" value={now.text} onChange={(e) => set({ text: e.target.value })} className={cn(PROMPT_TEXT, 'min-h-full')} /></div>
      </div>
    </div>
  )
}
