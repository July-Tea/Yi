/** 提示词：用户存下来反复用的话。空写成 {{名字}}，发送前再填；存成什么样、怎么认空、怎么搜都在这里。 */
import type { ChatMode } from './types'

export interface Prompt {
  id: string
  name: string
  text: string
  /** 用在哪：研究（笔记页、划词问 AI 也算）、修改，至少有一处 */
  ask: boolean
  edit: boolean
}

const BLANK = /\{\{([^{}\n]+)\}\}/g

/** 切成文字和空，拼起来还是原文 */
export function splitBlanks(text: string): { text: string; blank: boolean }[] {
  const out: { text: string; blank: boolean }[] = []
  let at = 0
  for (const m of text.matchAll(BLANK)) {
    if (m.index > at) out.push({ text: text.slice(at, m.index), blank: false })
    out.push({ text: m[1], blank: true })
    at = m.index + m[0].length
  }
  if (at < text.length) out.push({ text: text.slice(at), blank: false })
  return out
}

/** 从 from 往后的第一个空，后面没有了就从头找 */
export function nextBlank(text: string, from = 0): { from: number; to: number } | null {
  const all = [...text.matchAll(BLANK)].map((m) => ({ from: m.index, to: m.index + m[0].length }))
  return all.find((b) => b.from >= from) ?? all[0] ?? null
}

const isEmpty = (p: Pick<Prompt, 'name' | 'text'>) => !p.name.trim() && !p.text.trim()
/** 没起名字的，用内容的头几个字 */
export const promptTitle = (p: Pick<Prompt, 'name' | 'text'>) => p.name.trim() || nameFrom(p.text) || '未命名'
/** 从一句话里取个名字 */
export const nameFrom = (text: string) => { const s = [...text.trim().split('\n')[0]]; return s.slice(0, 12).join('').trim() }
/** 什么都没写的不留 */
export const tidyPrompts = (list: Prompt[]) => (list.some(isEmpty) ? list.filter((p) => !isEmpty(p)) : list)

export const searchPrompts = (list: Prompt[], query: string) => {
  const q = query.trim().toLowerCase()
  return q ? list.filter((p) => (p.name + '\n' + p.text).toLowerCase().includes(q)) : list
}
/** 这里能用、有内容的 */
export const promptsFor = (list: Prompt[], mode: ChatMode) => list.filter((p) => p[mode] && p.text.trim())

export function movePrompt(list: Prompt[], id: string, to: number): Prompt[] {
  const at = list.findIndex((p) => p.id === id)
  if (at < 0 || to < 0 || to >= list.length || at === to) return list
  const next = list.filter((p) => p.id !== id)
  next.splice(to, 0, list[at])
  return next
}

/** 读盘、存盘前的清洗：文件被手改坏时不拖垮界面 */
export function parsePrompts(raw: unknown): Prompt[] {
  if (!Array.isArray(raw)) return []
  const seen = new Set<string>()
  return raw.flatMap((r: Partial<Prompt> | null) => {
    if (!r || typeof r.id !== 'string' || seen.has(r.id)) return []
    const p = { id: r.id, name: typeof r.name === 'string' ? r.name : '', text: typeof r.text === 'string' ? r.text : '', ask: r.ask !== false || r.edit !== true, edit: r.edit === true }
    if (isEmpty(p)) return []
    seen.add(p.id)
    return [p]
  })
}
