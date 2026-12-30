/** 设置改了没保存就要走：列出改了哪几项，再问保存还是不要。 */
import { cn } from '@/lib/utils'
import type { Settings } from '@shared/types'
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/components/ui/alert-dialog'

export interface Change { label: string; from: string; to: string }
const onOff = (v: boolean) => (v ? '开' : '关')
const base = (path: string) => path.split('/').filter(Boolean).at(-1) ?? path

/** 模型从哪来：本机的程序，或自己填的接口 */
const sourceOf = (s: Settings, kind: 'agent' | 'worker') => {
  const [claude, codex, model, url] = kind === 'agent' ? [s.agentClaude, s.agentCodex, s.agentModel, s.agentBaseUrl] : [s.workerClaude, s.workerCodex, s.model, s.baseUrl]
  return codex ? `Codex ${codex}` : claude ? `Claude Code ${claude}` : model || (url ? '自定义接口' : kind === 'worker' ? '沿用 Agent 模型' : '未设置')
}

/** 改了哪几项，说人话；密钥只说改过，不露内容。 */
export function settingsChanges(was: Settings, now: Settings): Change[] {
  const out: Change[] = []
  const add = (label: string, from: string, to: string) => { if (from !== to) out.push({ label, from, to }) }
  add('目标语言', was.targetLanguage, now.targetLanguage)
  add('自动归档', onOff(was.autoFile), onOff(now.autoFile))
  add('自动翻译', onOff(was.autoTranslate), onOff(now.autoTranslate))
  add('批注精确对应', onOff(was.syncMarks), onOff(now.syncMarks))
  for (const [k, label] of [['notifyAsk', '授权提醒'], ['notifyDone', '完成通知'], ['notifyTrouble', '出错通知'], ['notifySound', '通知声音']] as const) add(label, onOff(was[k]), onOff(now[k]))
  if (was.libraryDir !== now.libraryDir) out.push({ label: '文档库位置', from: base(was.libraryDir), to: base(now.libraryDir) })
  for (const [kind, name, url, key] of [['agent', 'Agent 模型', 'agentBaseUrl', 'agentKey'], ['worker', '翻译模型', 'baseUrl', 'apiKey']] as const) {
    add(name, sourceOf(was, kind), sourceOf(now, kind))
    add(`${name}的接口地址`, was[url] || '未填', now[url] || '未填')
    if (was[key] !== now[key]) out.push({ label: `${name}的密钥`, from: '', to: now[key] ? '已改' : '已清空' })
  }
  return out
}

const SHOWN = 5
/** 新旧加起来超过这么多字，就各占一行，看得出改了哪里 */
const LONG = 28
export function SettingsLeave({ open, changes, saving, onStay, onDrop, onSave }: { open: boolean; changes: Change[]; saving: boolean; onStay(): void; onDrop(): void; onSave(): void }) {
  return (
    <AlertDialog open={open} onOpenChange={(next) => { if (!next) onStay() }}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>更改还没保存</AlertDialogTitle>
          <AlertDialogDescription>不保存的话，下面这些会变回原来的样子。</AlertDialogDescription>
        </AlertDialogHeader>
        <dl data-changes="" className="divide-y rounded-lg border text-sm">
          {changes.slice(0, SHOWN).map((c) => (
            <div key={c.label} className={cn('gap-x-6 gap-y-1 px-3 py-2', (c.from + c.to).length > LONG ? 'grid' : 'flex items-baseline justify-between')}>
              <dt className="shrink-0">{c.label}</dt>
              <dd className={cn('flex min-w-0 gap-x-2', (c.from + c.to).length > LONG ? 'flex-col' : 'items-baseline')}>
                {c.from && <del className="text-muted-foreground line-clamp-2 min-w-0 break-all" title={c.from}>{c.from}</del>}
                <ins className="line-clamp-2 min-w-0 font-medium break-all no-underline" title={c.to}>{c.to}</ins>
              </dd>
            </div>
          ))}
          {changes.length > SHOWN && <div className="text-muted-foreground px-3 py-2 text-xs">还有 {changes.length - SHOWN} 项</div>}
        </dl>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={saving} className="sm:mr-auto">继续编辑</AlertDialogCancel>
          <AlertDialogAction variant="outline" disabled={saving} onClick={(e) => { e.preventDefault(); onDrop() }}>不保存</AlertDialogAction>
          <AlertDialogAction autoFocus disabled={saving} onClick={(e) => { e.preventDefault(); onSave() }}>保存并关闭</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}
