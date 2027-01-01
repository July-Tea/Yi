/** 导出 Markdown：交给界面复制，或连同用到的图片写到用户选的位置。 */
import { copyFile, mkdir, readFile, stat, writeFile } from 'node:fs/promises'
import { basename, dirname, extname, join } from 'node:path'
import type { ExportKind, ExportResult } from '@shared/types'
import { exportName, missingCount, relinkImages, translatedMarkdown } from '@shared/export'
import { atomicWrite, docPath, readMeta } from './library'
import { isEmbedPath } from '@shared/embed'
import { standalone } from './embeds'
import { logger } from './log'
import { load } from './translator'

const log = logger('export')

export async function exportText(id: string, file: string, kind: ExportKind): Promise<{ text: string; missing: number }> {
  if (kind === 'source') return { text: await readFile(await docPath(id, file), 'utf8'), missing: 0 }
  const { rows } = await load(id, file)
  return { text: translatedMarkdown(rows), missing: missingCount(rows) }
}

export const defaultName = async (id: string, kind: ExportKind) => exportName((await readMeta(id))?.title ?? id, kind) + '.md'

const exists = (path: string) => stat(path).then(() => true, () => false)

/** 写出一篇；图片放进同名的「xxx.assets」文件夹，几篇导到一起也不会混。 */
export async function exportTo(path: string, id: string, file: string, kind: ExportKind): Promise<ExportResult> {
  const { text, missing } = await exportText(id, file, kind)
  return { ...(await writeOut(path, id, text, kind)), missing }
}

/** 笔记：界面给的是去掉了站内链接的那一份 */
export const exportNote = async (path: string, id: string, text: string): Promise<ExportResult> => ({ ...(await writeOut(path, id, text, 'notes')), missing: 0 })
export const noteName = async (id: string) => exportName((await readMeta(id))?.title ?? id, 'source') + ' 笔记.md'

async function writeOut(path: string, id: string, text: string, kind: string): Promise<{ path: string; lost: number }> {
  const folder = basename(path, extname(path)) + '.assets'
  const linked = relinkImages(text, folder)
  let lost = 0
  const files = [...linked.images.map((name) => 'assets/' + name), ...linked.pages]
  if (files.length) await mkdir(join(dirname(path), folder), { recursive: true })
  for (const from of files) {
    const name = from.replace(/^(?:assets|widgets)\//i, '')
    try {
      const to = join(dirname(path), folder, name)
      if (!to.startsWith(join(dirname(path), folder) + '/')) throw new Error('非法图片路径')
      await mkdir(dirname(to), { recursive: true })
      if (isEmbedPath(from)) await writeFile(to, await standalone(id, from)) // 带上用到的库和图片，离开 Yi 也能打开
      else await copyFile(await docPath(id, from), to)
    } catch (e) {
      lost++
      log.warn(`导出时有文件没复制成 ${id}: ${(e as NodeJS.ErrnoException).code ?? '路径不对'}`) // 网页的文件名是笔记里的标题，不记
    }
  }
  await atomicWrite(path, linked.text)
  log.info(`导出 ${id} ${kind} → ${path}（${linked.text.length} 字符，${files.length - lost} 个文件）`)
  return { path, lost }
}

/** 批量导出到一个文件夹：不覆盖已有文件，重名的加序号。 */
export async function exportAll(dir: string, docs: { id: string; file: string }[], kind: ExportKind): Promise<ExportResult[]> {
  const out: ExportResult[] = []
  for (const { id, file } of docs) {
    const stem = (await defaultName(id, kind)).slice(0, -3)
    let name = stem
    for (let n = 2; (await exists(join(dir, name + '.md'))) || (await exists(join(dir, name + '.assets'))); n++) name = `${stem} ${n}`
    out.push(await exportTo(join(dir, name + '.md'), id, file, kind))
  }
  return out
}
