/** 每篇文档的状态：主进程推来的，加上只有界面知道的两样——改动等着采纳、做完了还没看。 */
import { useSyncExternalStore } from 'react'
import type { DocRecord } from '@shared/types'
import type { DocStatus } from '@shared/status'

const live = new Map<string, DocStatus | null>()
const unseen = new Map<string, string>()
const pending = new Set<string>()
let viewing: string | null = null
let version = 0
const listeners = new Set<() => void>()
const changed = () => { version++; listeners.forEach((l) => l()) }

let wired = false
function subscribe(listener: () => void) {
  if (!wired) {
    wired = true
    window.yi.status.onEvent(({ id, status, finished }) => {
      live.set(id, status)
      if (status) unseen.delete(id)
      else if (finished && id !== viewing) unseen.set(id, finished)
      changed()
    })
  }
  listeners.add(listener)
  return () => void listeners.delete(listener)
}

export function setViewing(id: string | null) {
  viewing = id
  if (id && unseen.delete(id)) changed()
}
export function setPending(id: string, on: boolean) {
  if (on === pending.has(id)) return
  if (on) pending.add(id)
  else pending.delete(id)
  changed()
}

function read(doc: DocRecord): { status?: DocStatus; fresh?: string } {
  let status = (live.has(doc.id) ? live.get(doc.id) : doc.status) ?? undefined
  if (pending.has(doc.id) && status?.kind !== 'need') {
    const rest = status ? [status.text, ...(status.more ?? [])] : []
    status = { kind: 'need', text: '改动待采纳', ...(rest.length ? { more: rest } : {}) }
  }
  return { status, fresh: unseen.get(doc.id) }
}

export function useDocStatus(doc: DocRecord) {
  useSyncExternalStore(subscribe, () => version)
  return read(doc)
}

/** 一批里最要紧的是哪一类 */
export function useUrgent(docs: DocRecord[]) {
  useSyncExternalStore(subscribe, () => version)
  const found = new Set(docs.map(read).map(({ status, fresh }) => status?.kind ?? (fresh ? 'new' : undefined)))
  return (['need', 'bad', 'new', 'run'] as const).find((k) => found.has(k))
}
