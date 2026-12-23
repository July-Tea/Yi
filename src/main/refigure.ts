/** 已经整理好的稿子里，把误认成表格的图换回原页截图。不调用模型；只给出改好的全文，由用户决定要不要采纳。 */
import { mkdir, readdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { Refigured } from '@shared/types'
import { docLogger } from './doclog'
import { PageFinder, restoreFigures } from './figures'
import { docPath } from './library'
import { ms } from './log'
import { PdfPages } from './pdfpages'

const running = new Set<string>()

export async function refigure(id: string, text: string): Promise<Refigured> {
  if (running.has(id)) throw new Error('这篇正在找图，请稍等')
  running.add(id)
  const t = performance.now()
  let pages: PdfPages | null = null
  try {
    const assets = join(await docPath(id), 'assets')
    const opened = (pages = await PdfPages.open(id))
    await mkdir(assets, { recursive: true })
    const taken = new Set(await readdir(assets))
    const files: string[] = []
    const finder = new PageFinder({ pages: opened.pages, layout: (n) => opened.layout(n).catch(() => ({ width: 0, height: 0, runs: [] })) })
    const { markdown, restored, missed } = await restoreFigures(text, finder, async ({ page, rect }) => {
      const png = await opened.crop(page, rect)
      if (!png) return null
      let n = 1
      while (taken.has(`pdf-p${page}-${n}.png`)) n++
      const name = `pdf-p${page}-${n}.png`
      taken.add(name)
      await writeFile(join(assets, name), png, { flag: 'wx' })
      files.push('assets/' + name)
      return 'assets/' + name
    })
    docLogger(id, 'convert').info(`换回原图 ${ms(t)}ms：截回 ${restored} 张，没找准 ${missed} 处`)
    return { after: markdown, restored, missed, files }
  } finally {
    running.delete(id)
    await pages?.close().catch(() => {})
  }
}
