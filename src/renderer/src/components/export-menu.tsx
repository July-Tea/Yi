import { Copy, Download, FileDown } from 'lucide-react'
import type { DocRecord, ExportKind } from '@shared/types'
import { copyMarkdown, exportFiles, KIND_NAME } from '@/lib/export'
import { Button } from '@/components/ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'

/** 顶栏的导出按钮。没有译文时只有原文，就不必再写是哪一种。before：先把没落盘的修改写完。 */
export function ExportMenu({ doc, translated, before }: { doc: DocRecord; translated: boolean; before(): Promise<unknown> }) {
  const kinds: ExportKind[] = translated ? ['source', 'translated'] : ['source']
  const name = (kind: ExportKind) => (translated ? KIND_NAME[kind] : ' Markdown')
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button size="icon" variant="outline" className="data-[state=open]:bg-accent size-7 [&_svg:not([class*=size-])]:size-3.5" aria-label="导出"><Download /></Button>
      </DropdownMenuTrigger>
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
