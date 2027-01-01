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

const PAGE = /(\]\([ \t]*<?)(?:\.\/)?((?:html|widgets)\/[^)\s"'<>/]+\.html)/gi
/** 把 assets/x.png 改指到 folder/x.png，并列出用到的图片；笔记里的网页同样处理，pages 是原来的路径。 */
export function relinkImages(text: string, folder: string): { text: string; images: string[]; pages: string[] } {
  const pages = new Set<string>()
  const images = new Set<string>()
  const to = folder.replace(/[%\s()#?<>"']/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase().padStart(2, '0'))
  const out = text.replace(IMAGE, (_all, before: string, name: string) => { images.add(decode(name)); return `${before}${to}/${name}` })
    .replace(PAGE, (_all, before: string, path: string) => { pages.add(decode(path)); return `${before}${to}/${path.replace(/^widgets\//i, '')}` })
  return { text: out, images: [...images], pages: [...pages] }
}

const REFERENCE = /(!?\[[^\]]*\]\([ \t]*)(<?)(?:\.\/)?((?:assets|html|widgets)\/[^)\s"'<>]+)(>?)|(<(?:img|a)\b[^>]*?\b(?:src|href)=["'])(?:\.\/)?(assets\/[^"'>]+)/gi
/** 复制到别处用：assets/x.png 写成完整路径。路径里有空格、括号的按 Markdown 的写法加尖括号。 */
export const absolutePaths = (text: string, folder: string) => text.replace(REFERENCE, (_all, md: string | undefined, _open, name: string, _close, html: string, other: string) => {
  const path = `${folder}/${decode(md ? name : other)}`
  return md ? md + (/[\s()]/.test(path) ? `<${path}>` : path) : html + path
})
/** 上面的反过来：贴回这篇稿子时用。 */
export function relativePaths(text: string, folder: string): string {
  return ['assets', 'html', 'widgets'].reduce((all, kind) => {
    const at = `${folder}/${kind}/`
    if (!all.includes(at)) return all
    const name = (s: string) => kind + '/' + s.replace(/[\s()]/g, (c) => encodeURIComponent(c).replace('(', '%28').replace(')', '%29'))
    return all.split('<' + at).map((part, i) => { const end = part.indexOf('>'); return i && end >= 0 ? name(part.slice(0, end)) + part.slice(end + 1) : (i ? '<' + at : '') + part }).join('').split(at).join(kind + '/')
  }, text)
}

export function exportName(title: string, kind: ExportKind): string {
  const clean = title.replace(/[\\/:*?"<>|\x00-\x1f]/g, ' ').replace(/\s+/g, ' ').trim().replace(/^\.+/, '').slice(0, 80).trim() || '未命名'
  return kind === 'translated' ? clean + '（译文）' : clean
}
