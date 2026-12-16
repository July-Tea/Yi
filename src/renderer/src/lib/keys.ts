/** 全局快捷键归谁：正在输入框里打字、或有弹窗 / 菜单开着时，文档不接手。 */
export function documentOwnsKeys(): boolean {
  // 选区代理（textarea[data-selection]）就是文档本身
  if (document.activeElement?.matches('input, select, textarea:not([data-selection])')) return false
  return !document.querySelector('[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"]')
}

export const isSelectAll = (e: KeyboardEvent) => (e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'a'
