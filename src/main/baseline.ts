/** 复核（或整理）完成时的稿子快照：之后用户手改了什么，就是和它比出来的。不依赖 Electron。 */
import { readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

const file = (folder: string) => join(folder, 'review-baseline.txt') // 不用 .md 结尾，免得文档库把它当文档列出来

export const writeBaseline = (folder: string, text: string) => writeFile(file(folder), text, 'utf8')
export const clearBaseline = (folder: string) => rm(file(folder), { force: true })
export async function readBaseline(folder: string): Promise<string | null> {
  try {
    return await readFile(file(folder), 'utf8')
  } catch {
    return null
  }
}
