/** 笔记页开着没有、请它打开：别处（对话、批注、划字）不用知道它摆在哪。 */
import { isShown, showTab, useShown } from '@/lib/panel'

export const notesOpen = () => isShown('note')
export const openNotes = () => showTab('note')
export const useNotesOpen = () => useShown('note')
