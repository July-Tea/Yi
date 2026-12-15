/** 自动归档：只在用户已有的文件夹里挑最合适的一个；没有明显合适的就不动，也不会新建文件夹。 */
import type { FolderRecord, PaperCard } from '@shared/types'
import { Llm, parseJson } from './llm'

const SYSTEM = `你是文献管理员。用户有一些文件夹（带编号和完整路径），现在要归档一篇新文献。
只有当某个已有文件夹明显适合这篇文献的主题时才选它；拿不准就不选。不能新建文件夹。
只输出 JSON：{"folder":"文件夹编号"} 或 {"folder":null}`

/** 文件夹的完整路径，如「论文 / 机器学习 / 综述」。 */
export function folderPaths(folders: FolderRecord[]): Map<string, string> {
  const byId = new Map(folders.map((f) => [f.id, f]))
  const path = (f: FolderRecord, seen = new Set<string>()): string => {
    if (!f.parent || !byId.has(f.parent) || seen.has(f.id)) return f.name
    return path(byId.get(f.parent)!, seen.add(f.id)) + ' / ' + f.name
  }
  return new Map(folders.map((f) => [f.id, path(f)]))
}

export async function chooseFolder(llm: Llm, folders: FolderRecord[], title: string, paper: PaperCard, markdown: string): Promise<string | null> {
  if (!folders.length) return null
  const paths = folderPaths(folders)
  const list = [...paths].map(([id, p]) => `${id}\t${p}`).join('\n')
  const abstract = /^#[ \t]*(?:Abstract|摘要)[^\n]*\n+([\s\S]{0,1200})/im.exec(markdown)?.[1] ?? markdown.slice(0, 1200)
  const user = `文件夹：\n${list}\n\n新文献：\n标题：${title}\n${paper.venue ? '期刊：' + paper.venue + '\n' : ''}摘要：${abstract}`
  try {
    const reply = parseJson<{ folder?: string | null }>(await llm.chat({ system: SYSTEM, user, maxTokens: 100, tag: 'filing' }))
    return typeof reply.folder === 'string' && paths.has(reply.folder) ? reply.folder : null // 编号必须真实存在
  } catch {
    return null
  }
}
