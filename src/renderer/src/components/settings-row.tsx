import type { ReactNode } from 'react'
import { Label } from '@/components/ui/label'
import { cn } from '@/lib/utils'

/* ── 版式：分组列表。组标题在上，组内每行「说明在左，控件在右」，行与行之间一条细线 ── */

export function Group({ title, note, children }: { title?: string; note?: string; children: ReactNode }) {
  return (
    <section className="grid gap-2">
      {title && (
        <div className="px-1">
          <h4 className="text-sm font-medium">{title}</h4>
          {note && <p className="text-muted-foreground mt-0.5 text-xs">{note}</p>}
        </div>
      )}
      <div className="bg-card divide-y overflow-hidden rounded-xl border">{children}</div>
    </section>
  )
}

export function Row({ label, hint, htmlFor, children, className }: { label: string; hint?: string; htmlFor?: string; children: ReactNode; className?: string }) {
  return (
    <div className={cn('flex min-h-14 items-center justify-between gap-6 px-4 py-3', className)}>
      <div className="min-w-0">
        <Label htmlFor={htmlFor} className="text-sm font-normal">{label}</Label>
        {hint && <p className="text-muted-foreground mt-0.5 text-xs leading-relaxed">{hint}</p>}
      </div>
      <div className="flex shrink-0 items-center gap-2">{children}</div>
    </div>
  )
}
