import { useState } from 'react'
import { ArrowLeftRight, Languages, Link2, Link2Off, Square } from 'lucide-react'
import type { usePairs } from '@/hooks/use-pairs'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { CoverList } from '@/components/cover-confirm'
import { coverText, coveredByTranslation } from '@shared/covered'
import type { Mark } from '@shared/marks'
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/components/ui/alert-dialog'

export type Pairs = ReturnType<typeof usePairs>

/** 顶栏右侧：进度（仅翻译页）、联动按钮（编辑/翻译页）、译文切换（预览页，有译文时）、翻译按钮（所有页，仅图标）。 */
export function PairControls({ pairs, marks, mode, linked, onLinkedChange, onStarted, translated, onToggleTranslated }: { marks: Mark[]; pairs: Pairs; mode: 'pair' | 'edit' | 'preview'; linked: boolean; onLinkedChange(v: boolean): void; onStarted(): void; translated: boolean; onToggleTranslated?(): void }) {
  const { rows, language, running, stats, start, cancel } = pairs
  const [confirm, setConfirm] = useState(false)
  if (!rows?.length) return null

  const remaining = stats.total - stats.done
  const chars = rows.filter((r) => !r.verbatim && r.status !== 'done').reduce((n, r) => n + r.source.length, 0)
  const covered = confirm ? coveredByTranslation(rows, marks) : { marks: [], manual: 0 }
  const finished = remaining === 0 && stats.failed === 0
  const label = running ? '停止翻译' : finished ? '已全部翻译' : stats.done === 0 ? '翻译全文' : '继续翻译'

  return (
    <div className="ml-auto flex items-center gap-0.5">
      {mode === 'pair' && <span className="text-muted-foreground mr-2 text-xs tabular-nums">
        {stats.done ? `${stats.done}/${stats.total}` : '未翻译'}
        {stats.failed > 0 && <span className="text-destructive"> · {stats.failed} 失败</span>}
        {stats.stale > 0 && <span className="text-warn"> · {stats.stale} 过时</span>}
        <span className="text-muted-foreground/60"> · {language}</span>
      </span>}

      {mode !== 'preview' && <Tooltip>
        <TooltipTrigger asChild>
          <Button size="icon" variant="ghost" className={cn('size-7 [&_svg:not([class*=size-])]:size-3.5', linked && 'bg-accent')} aria-label="联动滚动" aria-pressed={linked} onClick={() => onLinkedChange(!linked)}>
            {linked ? <Link2 /> : <Link2Off />}
          </Button>
        </TooltipTrigger>
        <TooltipContent>
          {mode === 'edit'
            ? linked ? '联动滚动：左右按段落对齐、一起滚动（点击改为独立滚动）' : '独立滚动：两栏各自滚动，点击任一栏，对应内容会滚到同一高度（点击改为联动）'
            : linked ? '联动滚动：按段落对齐（点击改为独立滚动）' : '独立滚动：两栏各自滚动（点击改为联动）'}
        </TooltipContent>
      </Tooltip>}

      {mode === 'preview' && onToggleTranslated && <Tooltip>
        <TooltipTrigger asChild>
          <Button size="icon" variant="ghost" className={cn('size-7 [&_svg:not([class*=size-])]:size-3.5', translated && 'bg-accent')} aria-label="显示译文" aria-pressed={translated} onClick={onToggleTranslated}>
            <ArrowLeftRight />
          </Button>
        </TooltipTrigger>
        <TooltipContent>{translated ? '切换到原文' : '切换到译文'}</TooltipContent>
      </Tooltip>}

      <Tooltip>
        <TooltipTrigger asChild>
          <span>
            <Button size="icon" variant="ghost" className="size-7 [&_svg:not([class*=size-])]:size-3.5" aria-label={label} disabled={finished && !running} onClick={() => (running ? void cancel() : setConfirm(true))}>
              {running ? <Square className="fill-current" /> : <Languages />}
            </Button>
          </span>
        </TooltipTrigger>
        <TooltipContent>{label}</TooltipContent>
      </Tooltip>

      <AlertDialog open={confirm} onOpenChange={setConfirm}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>翻译 {remaining} 段？</AlertDialogTitle>
            <AlertDialogDescription>
              将把约 {chars.toLocaleString()} 个字符发送到你在设置中配置的模型，译为{language}。
              已译好的段落不会重复翻译；代码、公式和图片原样保留。随时可以停止，已完成的部分会保留。
              {(covered.marks.length > 0 || covered.manual > 0) && <span className="text-foreground mt-2 block">过时的译文会被换掉，其中有 {coverText(covered)}{covered.marks.length ? '：' : '。'}</span>}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <CoverList covered={covered} />
          <AlertDialogFooter>
            <AlertDialogCancel>取消</AlertDialogCancel>
            <AlertDialogAction onClick={() => { void start(); onStarted() }}>开始翻译</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  )
}
