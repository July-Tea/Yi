/** 全局快捷键归谁：正在输入框里打字、或有弹窗 / 菜单开着时，文档不接手。 */
export function documentOwnsKeys(): boolean {
  // 选区代理（textarea[data-selection]）就是文档本身
  if (document.activeElement?.matches('input, select, textarea:not([data-selection])')) return false
  if (document.activeElement?.closest('[data-note-page]')) return false // 笔记有自己的撤销和全选
  return !document.querySelector('[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"]')
}

/** 按下查找时选中的文字，用来预填；跨行或太长的不算。 */
export function pickedText(): string {
  // 跨段选区的文字在代理框里
  const held = document.activeElement
  const picked = held instanceof HTMLTextAreaElement && 'selection' in held.dataset ? held.value : (window.getSelection()?.toString() ?? '')
  return picked.includes('\n') || picked.length > 200 ? '' : picked
}

export const isSelectAll = (e: KeyboardEvent) => (e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'a'

/** 右键；macOS 上 Control + 点按也算。 */
export const isSecondary = (e: { button: number; ctrlKey: boolean }) => e.button === 2 || (e.button === 0 && e.ctrlKey && navigator.platform.startsWith('Mac'))

/** 焦点是被菜单借走的，关掉就会还回来。 */
export const lentToMenu = (e: { relatedTarget: EventTarget | null }) => !!(e.relatedTarget as Element | null)?.closest?.('[role="menu"]')
