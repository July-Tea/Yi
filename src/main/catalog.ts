/** 稿子定下来之后的收尾：文献卡片（原题、作者、年份、期刊、DOI）→ 命名；查重；归档到已有的合适文件夹。都是锦上添花，出错不影响文档。 */
import { join } from 'node:path'
import type { PaperCard, Settings } from '@shared/types'
import { docLogger } from './doclog'
import { chooseFolder } from './filing'
import { docPath, findDuplicate, listFolders, readMeta } from './library'
import { Llm, type ModelConf } from './llm'
import { extractCard } from './title'

export interface Cataloged { title: string; paper: PaperCard; duplicateOf?: string; folder?: string }

export async function catalog(id: string, text: string, stem: string, settings: Settings, worker: ModelConf, signal: AbortSignal, scope: string): Promise<Cataloged> {
  const dlog = docLogger(id, scope)
  const llm = new Llm(worker, { signal, cacheDir: join(await docPath(id), '.ai-cache') })
  const card = await extractCard(text, llm, stem)
  const latest = await readMeta(id)
  const title = latest?.titleLocked ? (latest.title ?? stem) : card.title
  const duplicateOf = await findDuplicate(id, card.title, card.paper.doi).catch(() => undefined)
  let filed: string | undefined
  if (settings.autoFile && !latest?.folder) {
    try {
      filed = (await chooseFolder(llm, await listFolders(), card.title, card.paper, text)) ?? undefined
    } catch (e) {
      if (signal.aborted) throw e
      dlog.warn(`自动归档跳过：${e instanceof Error ? e.message : e}`)
    }
  }
  dlog.info(`文献卡片：作者 ${card.paper.authors.length} 位，年份=${card.paper.year ?? '-'}，期刊=${card.paper.venue ? '有' : '-'}，DOI=${card.paper.doi ? '有' : '-'}；重复=${duplicateOf ? '是' : '否'}；归档=${filed ? '已放入文件夹' : '未归档'}`)
  signal.throwIfAborted()
  return { title, paper: card.paper, duplicateOf, ...(filed ? { folder: filed } : {}) }
}
