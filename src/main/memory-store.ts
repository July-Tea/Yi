/** 偏好的纯逻辑：不碰文件和 Electron，便于测试。 */
import { randomUUID } from 'node:crypto'
import type { Preference } from '@shared/types'

const norm = (s: string) => s.replace(/\s+/g, ' ').trim()
const key = (s: string) => norm(s).toLowerCase().replace(/[。.！!；;，,\s]+$/u, '')

export type AddResult = { list: Preference[]; added?: Preference; reason?: 'empty' | 'duplicate' }

export function addPreference(list: Preference[], text: string, source: Preference['source']): AddResult {
  const clean = norm(text)
  if (!clean) return { list, reason: 'empty' }
  if (list.some((p) => key(p.text) === key(clean))) return { list, reason: 'duplicate' }
  const added: Preference = { id: randomUUID(), text: clean, enabled: true, createdAt: new Date().toISOString(), source }
  return { list: [...list, added], added }
}

export const updatePreference = (list: Preference[], id: string, patch: Partial<Pick<Preference, 'text' | 'enabled'>>): Preference[] =>
  list.map((p) => {
    if (p.id !== id) return p
    const text = patch.text === undefined ? p.text : norm(patch.text) || p.text
    return { ...p, text, enabled: patch.enabled ?? p.enabled }
  })

export const removePreference = (list: Preference[], id: string): Preference[] => list.filter((p) => p.id !== id)

/** 读盘后的清洗：文件被手改坏时不让它拖垮复核。 */
export function parsePreferences(raw: unknown): Preference[] {
  if (!Array.isArray(raw)) return []
  const out: Preference[] = []
  for (const r of raw as Partial<Preference>[]) {
    if (!r || typeof r.id !== 'string' || typeof r.text !== 'string' || !norm(r.text)) continue
    out.push({ id: r.id, text: norm(r.text), enabled: r.enabled !== false, createdAt: typeof r.createdAt === 'string' ? r.createdAt : '', source: r.source === 'manual' ? 'manual' : 'chat' })
  }
  return out
}

/** 拼进复核、整理、翻译、对话的系统提示词；没有启用的偏好时返回空串。 */
export function preferenceSection(list: Preference[]): string {
  const on = list.filter((p) => p.enabled)
  if (!on.length) return ''
  return `\n\n用户的个人偏好（用户在对话中提出的，在上述要求之外一并遵守；与当前任务无关的偏好直接忽略；若与「禁止」项或「完整保留原文」的要求冲突，以后者为准）：\n${on.map((p, i) => `${i + 1}. ${p.text}`).join('\n')}`
}
