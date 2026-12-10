import type { FolderRecord } from './types'

/** 文件夹树工具（主进程与界面共用）。 */

/** 自身及全部子孙文件夹的 id。 */
export function subtreeIds(folders: FolderRecord[], id: string): Set<string> {
  const out = new Set<string>([id])
  let grew = true
  while (grew) {
    grew = false
    for (const f of folders) if (f.parent && out.has(f.parent) && !out.has(f.id)) (out.add(f.id), (grew = true))
  }
  return out
}

/** 「论文 / 机器学习」形式的完整路径。 */
export function folderPath(folders: FolderRecord[], id: string): string {
  const names: string[] = []
  const seen = new Set<string>()
  for (let cur = folders.find((f) => f.id === id); cur && !seen.has(cur.id); cur = folders.find((f) => f.id === cur!.parent)) {
    seen.add(cur.id)
    names.unshift(cur.name)
  }
  return names.join(' / ')
}

/** 修复磁盘上可能损坏的树：父节点不存在或成环的文件夹提升到顶层。 */
export function sanitize(folders: FolderRecord[]): FolderRecord[] {
  const ids = new Set(folders.map((f) => f.id))
  return folders.map((f) => {
    if (!f.parent) return { id: f.id, name: f.name }
    if (!ids.has(f.parent) || f.parent === f.id) return { id: f.id, name: f.name }
    const seen = new Set([f.id])
    for (let cur = folders.find((x) => x.id === f.parent); cur; cur = folders.find((x) => x.id === cur!.parent)) {
      if (seen.has(cur.id)) return { id: f.id, name: f.name } // 成环
      seen.add(cur.id)
    }
    return f
  })
}

export const nameTaken = (folders: FolderRecord[], parent: string | undefined, name: string, exceptId?: string) =>
  folders.some((f) => f.id !== exceptId && (f.parent ?? undefined) === (parent ?? undefined) && f.name === name)
