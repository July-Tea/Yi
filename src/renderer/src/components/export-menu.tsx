import { Copy, Download, FileDown } from 'lucide-react'
import type { DocRecord, ExportKind } from '@shared/types'
import { copyMarkdown, exportFiles, KIND_NAME } from '@/lib/export'
import { Button } from '@/components/ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'

const trigger = (label: string) => <Button size="icon" variant="ghost" className="data-[state=open]:bg-accent size-7 [&_svg:not([class*=size-])]:size-3.5" aria-label={label}><Download /></Button>

/** 笔记页的：和预览页同一个按钮、同一种菜单 */
export function NoteExportMenu({ onCopy, onSave }: { onCopy(): void; onSave(): void }) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>{trigger('导出笔记')}</DropdownMenuTrigger>
      <DropdownMenuContent align="end" onCloseAutoFocus={(e) => e.preventDefault()}>
        <DropdownMenuItem className="pl-2" onSelect={onCopy}><Copy className="text-muted-foreground size-4" /> 复制 Markdown</DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem className="pl-2" onSelect={onSave}><FileDown className="text-muted-foreground size-4" /> 导出 Markdown…</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

/** 顶栏的导出按钮。没有译文时只有原文，就不必再写是哪一种。before：先把没落盘的修改写完。 */
export function ExportMenu({ doc, translated, before }: { doc: DocRecord; translated: boolean; before(): Promise<unknown> }) {
  const kinds: ExportKind[] = translated ? ['source', 'translated'] : ['source']
  const name = (kind: ExportKind) => (translated ? KIND_NAME[kind] : ' Markdown')
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>{trigger('导出')}</DropdownMenuTrigger>
      <DropdownMenuContent align="end" onCloseAutoFocus={(e) => e.preventDefault()}>
        {kinds.map((kind) => (
          <DropdownMenuItem key={kind} className="pl-2" onSelect={() => void before().then(() => copyMarkdown(doc, kind))}><Copy className="text-muted-foreground size-4" /> 复制{name(kind)}</DropdownMenuItem>
        ))}
        <DropdownMenuSeparator />
        {kinds.map((kind) => (
          <DropdownMenuItem key={kind} className="pl-2" onSelect={() => void before().then(() => exportFiles([doc], kind))}><FileDown className="text-muted-foreground size-4" /> 导出{name(kind)}…</DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
