import { useEffect, useState } from 'react'
import { ChevronRight } from 'lucide-react'
import type { ChatActivity } from '@shared/types'
import { cn } from '@/lib/utils'

/** 工具在做什么：正在做时说「正在看论文」，做完了说「看了论文」 */
const WORDS: [RegExp, string, string][] = [
  [/^read_notes$/, '看笔记', '看了笔记'],
  [/^write_notes$/, '写笔记', '写了笔记'],
  [/_notes$/, '排笔记', '排了笔记'],
  [/^(?:web_search|fetch_content|get_search_content)$/, '上网查', '上网查了'],
  [/^read_marks$/, '看批注', '看了批注'],
  [/^add_mark$/, '标原文', '标了原文'],
  [/^place_html$/, '放进笔记', '放进了笔记'],
  [/_html$/, '写网页', '写了网页'],
  [/^edit$/, '改稿子', '改了稿子'],
  [/^(?:arrange|unarrange|set_image_width|move_blocks|style_blocks|style_table)$/, '排版面', '排了版面'],
  [/^(?:crop|trim|rotate|flip|resize|undo)_image$/, '改图片', '改了图片'],
  [/^capture_figure$/, '截图', '截了图'],
  [/^remember$/, '记偏好', '记了偏好'],
  [/^hand_to_editor$/, '交给修改', '交给了修改'],
  [/^read_other_chat$/, '看另一边的对话', '看了另一边的对话'],
  [/goal$|^task_|^yi_/, '理步骤', '理了步骤'],
  [/^(?:read|find_|view_|list_|zoom_)/, '看论文', '看了论文']
]
/** 连着做的同一件事并成一句时，数的是什么 */
const unitOf = (tool: string) => (/^(?:view|compare)_page$/.test(tool) ? '页' : /^edit$|_notes$/.test(tool) ? '处' : '步')
const wordOf = (tool: string) => WORDS.find(([r]) => r.test(tool)) ?? [null, '做事', '用了工具']
const timeOf = (ms: number) => { const s = Math.max(0, Math.floor(ms / 1000)); return s < 60 ? `${s} 秒` : `${Math.floor(s / 60)} 分${s % 60 ? ` ${s % 60} 秒` : ''}` }

/** 一轮里先后发生的：做的几步，或中间说的一句 */
export type RunPart = { steps: ChatActivity[] } | { said: string }
/** note：没做成、中断了 */
interface Row { key: string; text: string; note: string; failed?: boolean; live?: boolean }

/** 连着做了好几回的同一件事并成一句；查了什么、读了哪个网页各列各的 */
function rowsOf(steps: ChatActivity[]): Row[] {
  const groups: ChatActivity[][] = []
  for (const s of steps) {
    const last = groups.at(-1)
    if (last && s.tool && last[0].tool && wordOf(s.tool)[2] === wordOf(last[0].tool)[2]) last.push(s)
    else groups.push([s])
  }
  return groups.flatMap((g): Row[] => {
    const alike = g.every((s) => s.label === g[0].label)
    const merge = g.length > 1 && (alike || (g.length > 3 && !/^上网查/.test(wordOf(g[0].tool!)[2])))
    if (!merge) return g.map((s) => ({ key: s.key, text: s.label, failed: s.status === 'failed', live: s.status === 'running', note: s.status === 'failed' ? '没做成' : s.status === 'interrupted' ? '中断了' : '' }))
    const bad = g.filter((s) => s.status === 'failed').length
    const units = new Set(g.map((s) => unitOf(s.tool!)))
    return [{ key: g[0].key, text: `${wordOf(g[0].tool!)[2]}，${g.length - bad} ${units.size === 1 ? [...units][0] : '步'}${bad ? `，${bad} 步没做成` : ''}`, live: g.some((s) => s.status === 'running'), note: '' }]
  })
}

/** 现在在做什么 */
export function doingOf(steps: ChatActivity[], doing: string): string {
  const active = steps.find((step) => step.tool && step.status === 'running')
  return active && (!doing || doing === active.label) ? `正在${wordOf(active.tool!)[1]}` : doing || '正在想'
}

/** 整轮的过程收成一行：做了什么、用了多久；点开按先后看每一步和中间说的话。什么工具都没用的不占地方。 */
export function RunActivity({ parts, live, doing, stopping }: { parts: RunPart[]; live?: boolean; /** 按了暂停，还没停好 */ stopping?: boolean; /** 现在在做什么 */ doing: string }) {
  const [open, setOpen] = useState(false)
  const [, tick] = useState(0)
  useEffect(() => {
    if (!live) return
    const timer = window.setInterval(() => tick((value) => value + 1), 1000)
    return () => window.clearInterval(timer)
  }, [live])
  const steps = parts.flatMap((p) => ('steps' in p ? p.steps : []))
  // 交给「修改」的有自己的卡片，不再说一遍
  const isShown = (step: ChatActivity) => (!!step.tool && (step.tool !== 'hand_to_editor' || step.status === 'failed')) || (step.key.startsWith('retry:') && !!step.label)
  const shown = steps.filter(isShown)
  const more = shown.length > 0 || parts.some((p) => 'said' in p)
  if (!live && !more) return null
  const did = [...new Set(shown.filter((s) => s.tool).map((s) => wordOf(s.tool!)[2]))]
  const failed = shown.filter((step) => step.status === 'failed').length
  const start = steps[0]?.startedAt
  const spent = start === undefined ? 0 : (live ? Date.now() : Math.max(...steps.map((step) => step.finishedAt ?? step.startedAt))) - start
  const label = live ? (stopping ? '正在停下' : doingOf(steps, doing))
    : [...did.slice(0, 3), ...(did.length > 3 ? ['还有别的'] : []), ...(failed ? [`${failed} 步没做成`] : [])].join('，') || (shown.length ? '重新连接过' : '想了想')
  const rows = open ? parts.flatMap((p, i): Row[] => ('said' in p ? [{ key: 'said' + i, text: p.said, note: '' }] : rowsOf(p.steps.filter(isShown)))) : []
  return (
    <div className="w-full min-w-0 text-xs" aria-label="Agent 执行过程">
      <button type="button" aria-expanded={more ? open : undefined} disabled={!more} onClick={() => setOpen((value) => !value)}
        className="text-muted-foreground not-disabled:hover:text-foreground focus-visible:ring-ring flex max-w-full items-center gap-1 rounded text-left leading-5 outline-none focus-visible:ring-2">
        <span className={cn('min-w-0 break-words tabular-nums', live && 'agent-activity-shimmer')}>{label}{spent >= 1000 && `，${timeOf(spent)}`}</span>
        {more && <ChevronRight aria-hidden className={cn('size-3 shrink-0 motion-safe:transition-transform', open && 'rotate-90')} />}
      </button>
      {open && (
        <ul className="text-muted-foreground mt-0.5 grid gap-0.5 leading-5">
          {rows.map((row) => (
            <li key={row.key} className="flex items-start justify-between gap-3">
              <span className={cn('min-w-0 break-words', row.live && 'agent-activity-shimmer')}>{row.text}</span>
              <span className={cn('shrink-0', row.failed && 'text-destructive')}>{row.note}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
