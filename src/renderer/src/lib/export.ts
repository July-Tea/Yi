import { toast } from 'sonner'
import type { DocRecord, ExportKind } from '@shared/types'

export const KIND_NAME: Record<ExportKind, string> = { source: '原文', translated: '译文' }

const fail = (what: string, e: unknown) => toast.error(what, { description: String(e instanceof Error ? e.message : e).replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '') })
const untranslated = (n: number) => (n ? `有 ${n} 段还没翻译，保留了原文` : undefined)

export async function copyMarkdown(doc: DocRecord, kind: ExportKind) {
  try {
    const { text, missing } = await window.yi.export.text(doc.id, doc.primary!, kind)
    await navigator.clipboard.writeText(text)
    toast.success(`已复制${KIND_NAME[kind]}`, { description: untranslated(missing) })
  } catch (e) { fail('没有复制成', e) }
}

export async function exportNote(id: string, text: string) {
  try {
    const done = await window.yi.notes.export(id, text)
    if (!done) return
    const options = { description: done.lost ? `${done.lost} 张图片没找到` : undefined, action: { label: '在访达中显示', onClick: () => void window.yi.export.reveal() } }
    if (done.lost) toast.warning('已导出笔记', options)
    else toast.success('已导出笔记', options)
  } catch (e) { fail('没有导出成', e) }
}

/** 一篇时选文件名，多篇时选文件夹。 */
export async function exportFiles(docs: DocRecord[], kind: ExportKind) {
  try {
    const done = await window.yi.export.save(docs.map((d) => ({ id: d.id, file: d.primary! })), kind)
    if (!done) return
    const lost = done.reduce((n, r) => n + r.lost, 0)
    const missing = done.reduce((n, r) => n + r.missing, 0)
    const options = { description: [lost && `${lost} 张图片没找到`, untranslated(missing)].filter(Boolean).join('；') || undefined, action: { label: '在访达中显示', onClick: () => void window.yi.export.reveal() } }
    const title = done.length > 1 ? `已导出 ${done.length} 篇` : '已导出'
    if (lost) toast.warning(title, options)
    else toast.success(title, options)
  } catch (e) { fail('没有导出成', e) }
}
