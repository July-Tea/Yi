/**
 * 笔记编辑器的「排好版直接写」：标题、粗体、引用、列表照样式显示，Markdown 记号平时藏着，
 * 光标走到哪里才露出哪里的。表格、公式、图片显示成渲染结果，点一下回到源码。
 */
import { createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import katex from 'katex'
import { ensureSyntaxTree, syntaxTree } from '@codemirror/language'
import { EditorState, RangeSet, StateEffect, StateField, type Range } from '@codemirror/state'
import { Decoration, EditorView, WidgetType, type DecorationSet } from '@codemirror/view'
import type { SyntaxNode } from '@lezer/common'
import { Markdown } from '@/components/markdown'

const roots = new WeakMap<HTMLElement, { root: Root; size: ResizeObserver }>()
function mount(view: EditorView, className: string, docId: string, text: string) {
  const dom = document.createElement('div')
  dom.className = className
  const root = createRoot(dom)
  // 渲染完才有高度：告诉编辑器重新量
  const size = new ResizeObserver(() => view.requestMeasure())
  size.observe(dom)
  roots.set(dom, { root, size })
  root.render(createElement(Markdown, { docId, children: text, className: 'yi-note' }))
  return dom
}
function unmount(dom: HTMLElement) {
  const held = roots.get(dom)
  held?.size.disconnect()
  if (held) queueMicrotask(() => held.root.unmount())
}

/** 渲染好的一块：表格、独立公式、图片。 */
class Block extends WidgetType {
  constructor(readonly text: string, readonly docId: string) { super() }
  eq(o: Block) { return o.text === this.text && o.docId === this.docId }
  toDOM(view: EditorView) {
    const dom = mount(view, 'yi-note-block', this.docId, this.text)
    dom.addEventListener('mousedown', (e) => {
      if (e.button || (e.target as Element).closest('a')) return
      e.preventDefault()
      view.dispatch({ selection: { anchor: view.posAtDOM(dom) } })
      view.focus()
    })
    return dom
  }
  ignoreEvent() { return true }
  destroy(dom: HTMLElement) { unmount(dom) }
}
/** AI 正在写的内容，跟着变长。 */
class Draft extends WidgetType {
  constructor(readonly text: string, readonly docId: string) { super() }
  eq(o: Draft) { return o.text === this.text }
  toDOM(view: EditorView) { const dom = mount(view, 'yi-note-draft', this.docId, this.text); dom.dataset.noteDraft = ''; return dom }
  updateDOM(dom: HTMLElement) {
    const held = roots.get(dom)
    held?.root.render(createElement(Markdown, { docId: this.docId, children: this.text, className: 'yi-note' }))
    return !!held
  }
  destroy(dom: HTMLElement) { unmount(dom) }
}
class Tex extends WidgetType {
  constructor(readonly tex: string) { super() }
  eq(o: Tex) { return o.tex === this.tex }
  toDOM() {
    const el = document.createElement('span')
    katex.render(this.tex, el, { throwOnError: false })
    return el
  }
  ignoreEvent() { return false }
}
class Bullet extends WidgetType {
  eq() { return true }
  toDOM() { const el = document.createElement('span'); el.className = 'yi-note-bullet'; el.textContent = '•'; return el }
  ignoreEvent() { return false }
}
const bullet = Decoration.replace({ widget: new Bullet() })
const hide = Decoration.replace({})
const line = (cls: string, style?: string) => Decoration.line({ class: cls, ...(style ? { attributes: { style } } : {}) })

const setFocus = StateEffect.define<boolean>()
const focused = StateField.define<boolean>({ create: () => false, update: (v, tr) => tr.effects.reduce((x, e) => (e.is(setFocus) ? e.value : x), v) })

function build(state: EditorState, docId: string): DecorationSet {
  const out: Range<Decoration>[] = []
  const { doc } = state
  const on = state.field(focused, false)
  const near = (from: number, to: number) => !!on && state.selection.ranges.some((r) => r.from <= to && r.to >= from)
  const nearLines = (from: number, to: number) => near(doc.lineAt(from).from, doc.lineAt(to).to)
  const cover = (from: number, to: number) => { if (to > from) out.push(hide.range(from, to)) }
  const tree = ensureSyntaxTree(state, doc.length, 80) ?? syntaxTree(state)
  let done = 0 // 前面的块（连同表格下面的版式注释）已经排到这里
  /** 整块换成渲染结果；光标在里面时显示源码 */
  const block = (from: number, to: number) => {
    const a = doc.lineAt(from).from
    const b = doc.lineAt(to).to
    done = b
    if (nearLines(a, b)) return
    out.push(Decoration.replace({ widget: new Block(doc.sliceString(a, b), docId), block: true }).range(a, b))
  }
  tree.iterate({
    enter(ref) {
      const { name, from, to } = ref
      if (name !== 'Document' && to <= done) return false
      const node: SyntaxNode = ref.node
      const heading = /^(?:ATX|Setext)Heading(\d)$/.exec(name)
      if (heading) {
        out.push(line(`yi-note-h yi-note-h${heading[1]}`).range(doc.lineAt(from).from))
        const mark = node.getChild('HeaderMark')
        if (name.startsWith('ATX') && mark && !nearLines(from, to)) cover(mark.from, Math.min(to, mark.to + (/\s/.test(doc.sliceString(mark.to, mark.to + 1)) ? 1 : 0)))
        return
      }
      switch (name) {
        case 'Table': {
          // 合并单元格的注释写在表格下一行，跟着表格走
          const next = doc.lineAt(to).number + 1
          const layout = next <= doc.lines && /^\s*<!--\s*table:/.test(doc.line(next).text)
          block(from, layout ? doc.line(next).to : to)
          return false
        }
        case 'HorizontalRule': block(from, to); return false
        case 'Paragraph': {
          const text = doc.sliceString(from, to).trim()
          if (/^\$\$[^]+\$\$$/.test(text) || /^!\[[^\]]*\]\([^)]+\)$/.test(text)) { block(from, to); return false }
          return
        }
        case 'FencedCode': {
          for (let n = doc.lineAt(from).number; n <= doc.lineAt(to).number; n++) out.push(line('yi-note-code').range(doc.line(n).from))
          return false
        }
        case 'Blockquote': {
          for (let n = doc.lineAt(from).number; n <= doc.lineAt(to).number; n++) out.push(line('yi-note-quote').range(doc.line(n).from))
          return
        }
        case 'QuoteMark': {
          const l = doc.lineAt(from)
          if (!near(l.from, l.to)) cover(from, Math.min(l.to, to + (doc.sliceString(to, to + 1) === ' ' ? 1 : 0)))
          return
        }
        case 'ListItem': {
          let depth = 0
          for (let p = node.parent; p; p = p.parent) if (p.name === 'ListItem') depth++
          out.push(line('yi-note-li', `--d:${depth}`).range(doc.lineAt(from).from))
          return
        }
        case 'ListMark': {
          const l = doc.lineAt(from)
          const end = Math.min(l.to, to + 1)
          if (near(l.from, to)) return
          if (l.text.slice(0, from - l.from).trim() === '') cover(l.from, from)
          if (/[-*+]/.test(doc.sliceString(from, to))) out.push(bullet.range(from, end))
          return
        }
        case 'EmphasisMark': case 'StrikethroughMark': case 'CodeMark':
          if (node.parent && !near(node.parent.from, node.parent.to)) cover(from, to)
          return
        case 'InlineMath': {
          if (near(from, to)) return false
          const tex = doc.sliceString(from, to).replace(/^\$\$?|\$\$?$/g, '')
          if (!tex.includes('\n')) out.push(Decoration.replace({ widget: new Tex(tex) }).range(from, to))
          return false
        }
        case 'Link': {
          const marks = node.getChildren('LinkMark')
          const url = node.getChild('URL')
          if (marks.length < 2 || !url) return
          out.push(Decoration.mark({ class: 'yi-note-link', attributes: { 'data-href': doc.sliceString(url.from, url.to) } }).range(from, to))
          if (!near(from, to)) { cover(marks[0].from, marks[0].to); cover(marks[1].from, to) }
          return
        }
      }
      return
    }
  })
  // 两段之间的空行收窄，看起来就是段距；要在那里写新的一段时（旁边还有空行、或在末尾）保持整行高
  for (let n = 2; n < doc.lines; n++) {
    const l = doc.line(n)
    if (l.from >= l.to && doc.line(n - 1).length && doc.line(n + 1).length) out.push(line('yi-note-gap').range(l.from))
  }
  return Decoration.set(out, true)
}

/** AI 新写的部分淡淡标出。 */
export const markFresh = StateEffect.define<{ from: number; to: number } | null>()
const freshMark = Decoration.mark({ class: 'yi-note-fresh' })
const fresh = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(set, tr) {
    let next = set.map(tr.changes)
    for (const e of tr.effects) if (e.is(markFresh)) next = !e.value ? Decoration.none : e.value.to > e.value.from ? next.update({ add: [freshMark.range(e.value.from, e.value.to)] }) : next
    return next
  },
  provide: (f) => EditorView.decorations.from(f)
})

export const setDraft = StateEffect.define<{ text: string; from: number; to: number; /** 插在这一行上面 */ above?: boolean } | null>()
const draftField = (docId: string) => StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(set, tr) {
    let next = set.map(tr.changes)
    for (const e of tr.effects) if (e.is(setDraft)) {
      next = !e.value ? Decoration.none : RangeSet.of([
        ...(e.value.to > e.value.from ? [Decoration.mark({ class: 'yi-note-replaced' }).range(e.value.from, e.value.to)] : []),
        Decoration.widget({ widget: new Draft(e.value.text, docId), block: true, side: e.value.above ? -1 : 1 }).range(e.value.above ? tr.state.doc.lineAt(e.value.to).from : tr.state.doc.lineAt(e.value.to).to)
      ], true)
    }
    return next
  },
  provide: (f) => EditorView.decorations.from(f)
})

export function livePreview(docId: string) {
  const field = StateField.define<DecorationSet>({
    create: (state) => build(state, docId),
    update: (set, tr) => (tr.docChanged || tr.selection || tr.effects.some((e) => e.is(setFocus)) || syntaxTree(tr.state) !== syntaxTree(tr.startState) ? build(tr.state, docId) : set),
    provide: (f) => EditorView.decorations.from(f)
  })
  return [focused, EditorView.focusChangeEffect.of((_s, focusing) => setFocus.of(focusing)), field, fresh, draftField(docId)]
}
