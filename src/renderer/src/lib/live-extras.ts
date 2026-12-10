import { syntaxTree } from '@codemirror/language'
import { StateField, type EditorState, type Range } from '@codemirror/state'
import { Decoration, EditorView, WidgetType } from '@codemirror/view'
import { renderMath, shouldShowSource } from 'codemirror-live-markdown'

/**
 * 补足 codemirror-live-markdown，让实时编辑与「预览」页的版式一致：
 *  1. 公式：库只渲染 `$…$`（反引号包裹），而 Markdown 里通用的是 $…$ 与 $$…$$；
 *  2. 「#」「>」符号隐藏后，符号后的空格还在，标题/引用会多缩进一点；
 *  3. 引用：给每一行加上竖线（含嵌套层级）；
 *  4. 列表：把「- 」「1. 」换成圆点/序号，任务列表换成可点击的勾选框，并按层级缩进；
 *  5. 分隔线 --- 渲染成横线；<sup>、<sub> 渲染成上下标。
 * 光标不在的地方渲染/隐藏，光标进入则还原为源码（列表符号除外，始终以圆点显示）。
 */

class MathWidget extends WidgetType {
  constructor(readonly source: string, readonly display: boolean, readonly from: number) { super() }
  eq(o: MathWidget) { return o.source === this.source && o.display === this.display && o.from === this.from }
  toDOM(view: EditorView) {
    const el = document.createElement(this.display ? 'div' : 'span')
    el.className = this.display ? 'cm-math-block' : 'cm-math-inline'
    el.innerHTML = renderMath(this.source, this.display)
    el.addEventListener('mousedown', (e) => { e.preventDefault(); view.dispatch({ selection: { anchor: this.from } }); view.focus() })
    return el
  }
  ignoreEvent() { return false }
}

class BulletWidget extends WidgetType {
  constructor(readonly label: string, readonly ordered: boolean) { super() }
  eq(o: BulletWidget) { return o.label === this.label && o.ordered === this.ordered }
  toDOM() {
    const el = document.createElement('span')
    el.className = this.ordered ? 'cm-li-mark cm-li-ordered' : 'cm-li-mark cm-li-bullet'
    if (this.ordered) el.textContent = this.label
    return el
  }
}

class CheckWidget extends WidgetType {
  constructor(readonly checked: boolean, readonly boxFrom: number) { super() }
  eq(o: CheckWidget) { return o.checked === this.checked && o.boxFrom === this.boxFrom }
  toDOM(view: EditorView) {
    const el = document.createElement('span')
    el.className = 'cm-li-mark cm-li-task' + (this.checked ? ' cm-li-task-done' : '')
    el.setAttribute('role', 'checkbox')
    el.setAttribute('aria-checked', String(this.checked))
    el.addEventListener('mousedown', (e) => {
      e.preventDefault()
      view.dispatch({ changes: { from: this.boxFrom + 1, to: this.boxFrom + 2, insert: this.checked ? ' ' : 'x' } })
    })
    return el
  }
  ignoreEvent() { return true }
}

class RuleWidget extends WidgetType {
  toDOM() { const el = document.createElement('div'); el.className = 'cm-hr'; return el }
  eq() { return true }
}

class ScriptWidget extends WidgetType {
  constructor(readonly tag: 'sup' | 'sub', readonly text: string) { super() }
  eq(o: ScriptWidget) { return o.tag === this.tag && o.text === this.text }
  toDOM() { const el = document.createElement(this.tag); el.textContent = this.text; return el }
}

function build(state: EditorState) {
  const text = state.doc.toString()
  const out: Range<Decoration>[] = []

  const code: [number, number][] = []
  syntaxTree(state).iterate({ enter: (n) => { if (n.name === 'FencedCode' || n.name === 'InlineCode' || n.name === 'CodeBlock') code.push([n.from, n.to]) } })
  const inCode = (a: number, b: number) => code.some(([f, t]) => a < t && b > f)

  const taken: [number, number][] = []
  const place = (from: number, to: number, source: string, display: boolean) => {
    if (inCode(from, to) || taken.some(([f, t]) => from < t && to > f)) return
    taken.push([from, to])
    if (shouldShowSource(state, from, to)) {
      out.push(Decoration.mark({ class: 'cm-math-source' }).range(from, to))
      return
    }
    const startsLine = state.doc.lineAt(from).from === from
    const endsLine = state.doc.lineAt(to).to === to
    const block = display && startsLine && endsLine
    out.push(Decoration.replace({ widget: new MathWidget(source, display, from), block }).range(from, to))
  }

  for (const m of text.matchAll(/\$\$([\s\S]+?)\$\$/g)) place(m.index, m.index + m[0].length, m[1].trim(), true)
  for (const m of text.matchAll(/(?<![\\$])\$(?![\s$])([^\n$]+?)(?<![\s\\])\$(?![$\d])/g)) place(m.index, m.index + m[0].length, m[1], false)

  // 隐藏标题/引用符号后的空格（该行未被光标触及时）
  const active = new Set<number>()
  for (const r of state.selection.ranges) for (let l = state.doc.lineAt(r.from).number; l <= state.doc.lineAt(r.to).number; l++) active.add(l)
  syntaxTree(state).iterate({
    enter: (n) => {
      if ((n.name === 'HeaderMark' || n.name === 'QuoteMark') && state.doc.sliceString(n.to, n.to + 1) === ' ' && !active.has(state.doc.lineAt(n.from).number))
        out.push(Decoration.replace({}).range(n.to, n.to + 1))
    }
  })

  const doc = state.doc
  const lineActive = (pos: number) => active.has(doc.lineAt(pos).number)

  // 引用：每行按「>」个数加竖线
  const quoteDepth = new Map<number, number>()
  syntaxTree(state).iterate({
    enter: (n) => {
      if (n.name === 'QuoteMark') {
        const line = doc.lineAt(n.from).number
        quoteDepth.set(line, (quoteDepth.get(line) ?? 0) + 1)
      }
    }
  })
  for (const [line, depth] of quoteDepth) out.push(Decoration.line({ class: `cm-bq cm-bq-${Math.min(depth, 4)}` }).range(doc.line(line).from))

  // 列表：圆点/序号/勾选框 + 层级缩进
  syntaxTree(state).iterate({
    enter: (n) => {
      if (n.name === 'ListMark') {
        let depth = 0
        for (let p = n.node.parent; p; p = p.parent) if (p.name === 'BulletList' || p.name === 'OrderedList') depth++
        const line = doc.lineAt(n.from)
        const label = doc.sliceString(n.from, n.to)
        const ordered = /\d/.test(label)
        const after = doc.sliceString(n.to, Math.min(n.to + 5, line.to))
        const task = /^ \[( |x|X)\](?= |$)/.exec(after)
        out.push(Decoration.line({ class: task ? 'cm-li cm-li-taskline' : 'cm-li', attributes: { style: `--d:${depth}` } }).range(line.from))
        if (n.from > line.from) out.push(Decoration.replace({}).range(line.from, n.from)) // 缩进空白由 CSS 接管
        const spaceAfter = doc.sliceString(n.to, n.to + 1) === ' ' ? 1 : 0
        if (task) {
          const boxFrom = n.to + 1
          const end = boxFrom + 3 + (doc.sliceString(boxFrom + 3, boxFrom + 4) === ' ' ? 1 : 0)
          out.push(Decoration.replace({ widget: new BulletWidget(label, false) }).range(n.from, n.to + spaceAfter))
          out.push(Decoration.replace({ widget: new CheckWidget(task[1] !== ' ', boxFrom) }).range(boxFrom, end))
        } else {
          out.push(Decoration.replace({ widget: new BulletWidget(label, ordered) }).range(n.from, n.to + spaceAfter))
        }
      }
      // 分隔线
      if (n.name === 'HorizontalRule' && !lineActive(n.from)) out.push(Decoration.replace({ widget: new RuleWidget() }).range(n.from, n.to))
    }
  })

  // <sup>…</sup> / <sub>…</sub>
  for (const m of text.matchAll(/<(sup|sub)>([^<\n]{1,40})<\/\1>/g)) {
    const from = m.index
    const to = from + m[0].length
    if (inCode(from, to) || shouldShowSource(state, from, to)) continue
    out.push(Decoration.replace({ widget: new ScriptWidget(m[1] as 'sup' | 'sub', m[2]) }).range(from, to))
  }
  return Decoration.set(out, true)
}

export const liveExtras = StateField.define({
  create: build,
  update: (value, tr) => (tr.docChanged || tr.selection || tr.startState.facet(EditorView.editable) !== tr.state.facet(EditorView.editable) ? build(tr.state) : value),
  provide: (f) => EditorView.decorations.from(f)
})
