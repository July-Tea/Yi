/** 跳转后让目标短暂亮一下，免得到了地方还要找。 */
const timers = new WeakMap<Element, number>()
export function flash(el: Element) {
  window.clearTimeout(timers.get(el))
  el.removeAttribute('data-flash')
  void (el as HTMLElement).offsetWidth // 连续跳到同一处时让动画重新开始
  el.setAttribute('data-flash', '')
  timers.set(el, window.setTimeout(() => el.removeAttribute('data-flash'), 1800))
}

/** 滚过去并点亮。屏外段落是懒排版的，排出来后再对一次。 */
export function jumpTo(el: Element, block: ScrollLogicalPosition = 'center') {
  el.scrollIntoView({ block })
  requestAnimationFrame(() => el.scrollIntoView({ block }))
  flash(el)
}
