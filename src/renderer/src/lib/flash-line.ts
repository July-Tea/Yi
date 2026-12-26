/** 编辑器里跳到一处：滚过去，那一行亮一下，和预览里跳转后一个样。 */
import { RangeSet, StateEffect, StateField } from '@codemirror/state'
import { Decoration, EditorView, type DecorationSet } from '@codemirror/view'

const light = StateEffect.define<number | null>()
export const flashField = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(set, tr) {
    let next = set.map(tr.changes)
    for (const e of tr.effects) if (e.is(light)) next = e.value === null ? Decoration.none : RangeSet.of(Decoration.line({ attributes: { 'data-flash': '' } }).range(tr.state.doc.lineAt(e.value).from))
    return next
  },
  provide: (f) => EditorView.decorations.from(f)
})
const timers = new WeakMap<EditorView, number>()
export function flashAt(view: EditorView, pos: number, y: 'start' | 'center' = 'start') {
  const go = () => EditorView.scrollIntoView(pos, { y, yMargin: y === 'start' ? 16 : 5 })
  window.clearTimeout(timers.get(view))
  view.dispatch({ effects: [light.of(null), go()] }) // 连续跳到同一处时让动画重新开始
  // 远处的行高是估的，排出来以后再对一次
  requestAnimationFrame(() => { if (view.dom.isConnected && pos <= view.state.doc.length) view.dispatch({ effects: [light.of(pos), go()] }) })
  timers.set(view, window.setTimeout(() => { if (view.dom.isConnected) view.dispatch({ effects: light.of(null) }) }, 1900))
}
