/** 笔记页开着没有，由 App 管；别处（对话、批注、划字）只管请它打开。 */
import { useSyncExternalStore } from 'react'

let open = false
let show: (open: boolean) => void = () => {}
const listeners = new Set<() => void>()

export const notesOpen = () => open
export const openNotes = () => { if (!open) show(true) }
export const useNotesOpen = () => useSyncExternalStore((l) => (listeners.add(l), () => void listeners.delete(l)), notesOpen)
/** App 用：登记开合的办法，并报告现在的状态 */
export function bindNotes(now: boolean, handler: (open: boolean) => void) {
  show = handler
  if (now === open) return
  open = now
  listeners.forEach((l) => l())
}
