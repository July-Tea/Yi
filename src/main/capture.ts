/** 从 PDF 原页截图存进 assets：一律存成新文件，不覆盖已有的。「修改」和终审共用。 */
import { mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { PdfRect } from '@shared/pdf-location'
import type { Capture } from '@shared/types'
import type { CaptureDeps } from './agent/study-tools'
import { figureAbove, type PageFinder } from './figures'
import { imageEngine } from './image-engine'

export function captureFrom(folder: string, src: { finder(): Promise<PageFinder>; crop(page: number, rect: PdfRect): Promise<Buffer | null> }): Pick<CaptureDeps, 'find' | 'shoot'> {
  return {
    find: async (caption) => {
      const finder = await src.finder()
      const hit = await finder.caption(caption)
      if (!hit) return null
      return { page: hit.page, rect: figureAbove((await finder.page(hit.page)).layout, hit.y) ?? undefined }
    },
    shoot: async (page, rect) => {
      const png = await src.crop(page, rect)
      if (!png) return null
      await mkdir(join(folder, 'assets'), { recursive: true })
      for (let n = 1; ; n++) {
        const file = `assets/pdf-p${page}-${n}.png`
        const taken = await writeFile(join(folder, file), png, { flag: 'wx' }).then(() => false, (e: NodeJS.ErrnoException) => { if (e.code === 'EEXIST') return true; throw e })
        if (taken) continue
        const seen = await imageEngine.run(png, '.png', { op: 'view', maxEdge: 1200 })
        const capture: Capture = { file, page, width: seen.srcWidth, height: seen.srcHeight }
        return { capture, data: seen.data.toString('base64') }
      }
    }
  }
}

const CAPTURED = /^assets\/pdf-p\d+-\d+\.png$/
/** 截了却没用上的图删掉；只认自己起的文件名，文件夹里哪份 Markdown 还引用着的都不动。 */
export async function dropUnused(folder: string, files: string[], keep = '') {
  const names = (await readdir(folder)).filter((n) => n.toLowerCase().endsWith('.md'))
  const texts = [keep, ...(await Promise.all(names.map((n) => readFile(join(folder, n), 'utf8').catch(() => ''))))]
  for (const file of Array.isArray(files) ? files : []) if (CAPTURED.test(file) && !texts.some((t) => t.includes(file))) await rm(join(folder, file), { force: true })
}

/** 复核时截过哪些图。存在复核的工作目录里：取消后接着做，还知道以前截过什么。 */
export async function captureLog(dir: string) {
  const file = join(dir, 'captures.json')
  const files: string[] = await readFile(file, 'utf8').then(JSON.parse).catch(() => [])
  let saving: Promise<unknown> = Promise.resolve()
  return {
    // 几段同时在截：排队写，免得互相盖掉
    async add(name: string) {
      files.push(name)
      const job = saving.then(async () => { await mkdir(dir, { recursive: true }); await writeFile(file, JSON.stringify(files)) })
      saving = job.catch(() => {})
      await job
    },
    /** 试截的、没用进稿子的不留着 */
    clean: (folder: string, markdown: string) => dropUnused(folder, files, markdown)
  }
}
