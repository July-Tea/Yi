import type { DocRecord, FolderRecord } from './types'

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

// ── 排序 ──
export type SortMode = 'manual' | 'updated' | 'title' | 'year'

const ranks = (order: string[]) => new Map(order.map((id, i) => [id, i]))
const byName = (a: string, b: string) => a.localeCompare(b, 'zh', { numeric: true })

/** 手动排序时，没排过的（新导入、刚移进来的）按更新时间放在最前。 */
export function sortDocs(docs: DocRecord[], mode: SortMode, order: string[]): DocRecord[] {
  const recent = (a: DocRecord, b: DocRecord) => b.updated.localeCompare(a.updated)
  if (mode === 'title') return [...docs].sort((a, b) => byName(a.title, b.title))
  if (mode === 'year') return [...docs].sort((a, b) => Number(b.paper?.year ?? 0) - Number(a.paper?.year ?? 0) || recent(a, b))
  if (mode === 'updated') return [...docs].sort(recent)
  const rank = ranks(order)
  return [...docs].sort((a, b) => (rank.get(a.id) ?? -1) - (rank.get(b.id) ?? -1) || recent(a, b))
}

/** 文件夹没有时间和年份：手动排序之外都按名称。没排过的放在最后。 */
export function sortFolders(folders: FolderRecord[], mode: SortMode, order: string[]): FolderRecord[] {
  const rank = mode === 'manual' ? ranks(order) : new Map<string, number>()
  return [...folders].sort((a, b) => (rank.get(a.id) ?? order.length) - (rank.get(b.id) ?? order.length) || byName(a.name, b.name))
}

/** 把 moving 放到 before 之前（null 为末尾），返回这一层的新顺序。 */
export function insertBefore(siblings: string[], moving: string[], before: string | null): string[] {
  const rest = siblings.filter((id) => !moving.includes(id))
  const at = before === null ? -1 : rest.indexOf(before)
  return at < 0 ? [...rest, ...moving] : [...rest.slice(0, at), ...moving, ...rest.slice(at)]
}

/** 更新总顺序：moved 换了位置，level 是它们所在那一层的新顺序（不给则当作没排过）。 */
export function reorder(order: string[], moved: string[], level: string[] = []): string[] {
  const gone = new Set([...moved, ...level])
  return [...order.filter((id) => !gone.has(id)), ...new Set(level)]
}
