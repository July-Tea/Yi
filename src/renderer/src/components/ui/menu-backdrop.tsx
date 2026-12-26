/**
 * 菜单一律用 modal={false}：modal 会禁用整个页面的点击并锁住滚动，长文里每个元素都要重算样式，开关各卡近一秒。
 * 点外面只该关掉菜单、不落到下面的内容上，由这层透明垫片吸收。
 */
export const MenuBackdrop = () => (
  <div data-menu-backdrop="" className="fixed inset-0 z-40" onMouseDown={(e) => e.preventDefault()} onContextMenu={(e) => { e.preventDefault(); e.stopPropagation() }} />
)
