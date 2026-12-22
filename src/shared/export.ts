/** 导出 Markdown 的拼装（纯函数）。 */
import type { ExportKind, PairRow } from './types'

/** 没译的段落用原文顶上，与预览页的译文一致。 */
const translatedOf = (r: PairRow) => (r.status !== 'pending' && r.translation) || r.source

export const missingCount = (rows: PairRow[]) => rows.filter((r) => !r.verbatim && translatedOf(r) === r.source && !r.kept).length

export function translatedMarkdown(rows: PairRow[]): string {
  return rows.length ? rows.map(translatedOf).join('\n\n') + '\n' : ''
}

const IMAGE = /(!\[[^\]]*\]\([ \t]*|<img\b[^>]*?\bsrc=["'])(?:\.\/)?assets\/([^)\s"'>]+)/gi

const decode = (s: string) => { try { return decodeURIComponent(s) } catch { return s } }

/** 把 assets/x.png 改指到 folder/x.png，并列出用到的图片。 */
export function relinkImages(text: string, folder: string): { text: string; images: string[] } {
  const images = new Set<string>()
  const to = folder.replace(/[%\s()#?<>"']/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase().padStart(2, '0'))
  const out = text.replace(IMAGE, (_all, before: string, name: string) => { images.add(decode(name)); return `${before}${to}/${name}` })
  return { text: out, images: [...images] }
}

export function exportName(title: string, kind: ExportKind): string {
  const clean = title.replace(/[\\/:*?"<>|\x00-\x1f]/g, ' ').replace(/\s+/g, ' ').trim().replace(/^\.+/, '').slice(0, 80).trim() || '未命名'
  return kind === 'translated' ? clean + '（译文）' : clean
}
