/**
 * 笔记编辑器的「排好版直接写」：标题、粗体、引用、列表照样式显示，Markdown 记号平时藏着，
 * 光标走到哪里才露出哪里的。表格、公式、图片显示成渲染结果，就地改（note-block.tsx）；Markdown 本身不换写法。
 */
import katex from 'katex'
import { ensureSyntaxTree, syntaxTree } from '@codemirror/language'
import { EditorState, RangeSet, StateEffect, StateField, type Range } from '@codemirror/state'
import { Decoration, EditorView, ViewPlugin, WidgetType, showTooltip, type DecorationSet, type Tooltip } from '@codemirror/view'
import type { SyntaxNode } from '@lezer/common'
import { isLooseMark, textAlign, type Align } from '@shared/captions'
import { imageLookOf, markerOf } from '@shared/columns'
import { citesIn, type CiteLink } from '@shared/cite'
import { mathBlocks } from '@shared/notes'
import { widgetOf } from '@shared/widget'
import { mountBlock, unmountBlock, updateBlock, type NoteHost } from '@/components/note-block'
import { assetUrl } from '@/lib/asset-version'
import { citeInfo, onCites } from '@/lib/cites'
import { flashAt, flashField } from '@/lib/flash-line'

/** 渲染好的一块：表格、独立公式、图片。换内容时留着原来的元素，正在改的那一格才不会丢焦点。 */
class Block extends WidgetType {
  constructor(readonly text: string, readonly host: NoteHost) { super() }
  eq(o: Block) { return o.text === this.text && o.host === this.host }
  toDOM(view: EditorView) { return mountBlock(view, this.host, this.text, 'yi-note-block', true) }
  updateDOM(dom: HTMLElement) { return updateBlock(dom, this.text, true) }
  ignoreEvent() { return true }
  destroy(dom: HTMLElement) { unmountBlock(dom) }
}
/** 正在改源码的公式、图片：底下照样显示排好的样子，跟着变。 */
class Peek extends WidgetType {
  constructor(readonly text: string, readonly host: NoteHost) { super() }
  eq(o: Peek) { return o.text === this.text }
  toDOM(view: EditorView) { return mountBlock(view, this.host, this.text, 'yi-note-peek') }
  updateDOM(dom: HTMLElement) { return updateBlock(dom, this.text) }
  destroy(dom: HTMLElement) { unmountBlock(dom) }
}
/** AI 正在写的内容，跟着变长。 */
class Draft extends WidgetType {
  constructor(readonly text: string, readonly host: NoteHost) { super() }
  eq(o: Draft) { return o.text === this.text }
  toDOM(view: EditorView) { const dom = mountBlock(view, this.host, this.text, 'yi-note-draft'); dom.dataset.noteDraft = ''; return dom }
  updateDOM(dom: HTMLElement) { return updateBlock(dom, this.text) }
  destroy(dom: HTMLElement) { unmountBlock(dom) }
}
class Tex extends WidgetType {
  constructor(readonly tex: string) { super() }
  eq(o: Tex) { return o.tex === this.tex }
  toDOM() {
    const el = document.createElement('span')
    el.className = 'yi-note-tex'
    katex.render(this.tex, el, { throwOnError: false })
    return el
  }
  ignoreEvent() { return false }
}
/** 夹在文字里的图 */
class Picture extends WidgetType {
  constructor(readonly src: string, readonly alt: string, readonly host: NoteHost) { super() }
  eq(o: Picture) { return o.src === this.src && o.alt === this.alt }
  toDOM(view: EditorView) {
    const img = document.createElement('img')
    img.className = 'yi-note-pic'
    img.alt = this.alt
    img.src = this.src
    img.onload = img.onerror = () => view.requestMeasure()
    img.onclick = () => { if (img.naturalWidth) this.host.onView(img.src) }
    return img
  }
  ignoreEvent(e: Event) { return e.type === 'mousedown' }
}
/** 只认本篇的相对路径、网络图片和内嵌图片，和预览一致 */
const pictureUrl = (docId: string, url: string): string | null => {
  const path = url.replace(/^<|>$/g, '')
  if (/^(?:https?:|data:image\/)/i.test(path)) return path
  if (/^[a-z][a-z0-9+.-]*:|^[/#]/i.test(path)) return null
  try { return assetUrl(docId, decodeURIComponent(path)) } catch { return assetUrl(docId, path) }
}
/** 出处：正文后面的小页码，或引用块末尾的一行。停上去、点一下由 cite.tsx 管 */
class Cite extends WidgetType {
  constructor(readonly cite: CiteLink, readonly docId: string) { super() }
  eq(o: Cite) { return o.cite.kind === this.cite.kind && o.cite.label === this.cite.label && o.cite.href === this.cite.href && o.cite.quote === this.cite.quote }
  toDOM(view: EditorView) {
    const { kind, href, quote, label } = this.cite
    const el = document.createElement('span')
    el.className = kind === 'chip' ? 'yi-cite' : 'yi-cite-from'
    Object.assign(el.dataset, { cite: kind, href, quote: quote ?? '', label })
    const show = () => {
      const info = citeInfo(this.docId, this.cite)
      const text = kind === 'chip' ? info.label : info.where || '原文'
      if (el.textContent === text) return
      el.textContent = text
      view.requestMeasure()
    }
    show()
    stops.set(el, onCites(show))
    return el
  }
  ignoreEvent() { return true }
  destroy(dom: HTMLElement) { stops.get(dom)?.(); stops.delete(dom) }
}
const stops = new WeakMap<HTMLElement, () => void>()
class Bullet extends WidgetType {
  eq() { return true }
  toDOM() { const el = document.createElement('span'); el.className = 'yi-note-bullet'; el.textContent = '•'; return el }
  ignoreEvent() { return false }
}
/** 脚注的号：正文里是角标，注释开头是同一个号。号可以是数字，也可以是字（[^test1]） */
class NoteLabel extends WidgetType {
  constructor(readonly label: string, readonly def: boolean, readonly tip: string) { super() }
  eq(o: NoteLabel) { return o.label === this.label && o.def === this.def && o.tip === this.tip }
  toDOM(view: EditorView) {
    const el = document.createElement('span')
    el.className = this.def ? 'yi-note-fn yi-note-fn-def' : 'yi-note-fn'
    el.textContent = this.label
    if (this.tip) el.title = this.tip
    // 点一下跳到另一头；要改号，用方向键移过去
    el.onmousedown = (e) => {
      if (e.button) return
      const to = footnotesIn(view.state.doc.toString()).find((f) => f.label.toLowerCase() === this.label.toLowerCase() && f.def !== this.def)
      if (!to) return
      e.preventDefault()
      e.stopPropagation()
      flashAt(view, to.from, 'center')
    }
    return el
  }
  ignoreEvent() { return true }
}
interface Footnote { from: number; to: number; label: string; def: boolean; /** 注释写了什么 */ text: string }
const FOOTNOTE = /\[\^([^\]\s]+)\](?:([:：])[ \t]*)?/g
export function footnotesIn(text: string): Footnote[] {
  if (!text.includes('[^')) return []
  return [...text.matchAll(FOOTNOTE)].map((m) => {
    const def = !!m[2] && (m.index === 0 || /\n {0,3}$/.test(text.slice(Math.max(0, m.index - 4), m.index)))
    const size = def ? m[0].length : m[1].length + 3
    const end = text.indexOf('\n', m.index)
    return { from: m.index, to: m.index + size, label: m[1], def, text: def ? text.slice(m.index + size, end < 0 ? undefined : end).trim() : '' }
  })
}
const bullet = Decoration.replace({ widget: new Bullet() })
const hide = Decoration.replace({})
const line = (cls: string, style?: string) => Decoration.line({ class: cls, ...(style ? { attributes: { style } } : {}) })

const setFocus = StateEffect.define<boolean>()
const focused = StateField.define<boolean>({ create: () => false, update: (v, tr) => tr.effects.reduce((x, e) => (e.is(setFocus) ? e.value : x), v) })

const ONLY_IMAGES = /^(?:!\[[^\]\n]*\]\([^)\n]+\)\s*)+$/
const HTML = /^\s*<(?:table|img|svg|figure|div|p|center|details)\b/i

function build(state: EditorState, host: NoteHost): DecorationSet {
  const out: Range<Decoration>[] = []
  const { doc } = state
  const on = state.field(focused, false)
  const near = (from: number, to: number) => !!on && state.selection.ranges.some((r) => r.from <= to && r.to >= from)
  const nearLines = (from: number, to: number) => near(doc.lineAt(from).from, doc.lineAt(to).to)
  const cover = (from: number, to: number) => { if (to > from) out.push(hide.range(from, to)) }
  const tree = ensureSyntaxTree(state, doc.length, 80) ?? syntaxTree(state)
  const shown: { from: number; to: number }[] = [] // 整块换掉的
  let done = 0 // 前面的块（连同表格下面的版式注释）已经排到这里
  /** 整块换成渲染结果；光标在里面时显示源码，peek 是源码底下再放一份排好的 */
  const block = (from: number, to: number, peek = false) => {
    const a = doc.lineAt(from).from
    const b = doc.lineAt(to).to
    done = b
    const text = doc.sliceString(a, b)
    if (/^\s*\$\$\s*\$\$\s*$/.test(text)) return // 公式还空着：没有可显示的
    if (!nearLines(a, b)) shown.push({ from: a, to: b }), out.push(Decoration.replace({ widget: new Block(text, host), block: true }).range(a, b))
    else if (peek) out.push(Decoration.widget({ widget: new Peek(text, host), block: true, side: 1 }).range(b))
  }
  /** 下一行是不是跟着这一段的注释 */
  const after = (to: number, is: (line: string) => boolean) => { const n = doc.lineAt(to).number + 1; return n <= doc.lines && is(doc.line(n).text) ? doc.line(n).to : null }
  /** 下一行写着「居中、靠右」：各行照着排，照样就地打字；那行注释收起来，光标到了才露出 */
  const aligned = (from: number, to: number): Align => {
    const end = after(to, isLooseMark)
    const align = end === null ? 'left' : textAlign('x\n' + doc.lineAt(end).text)
    if (align === 'left') return align
    for (let n = doc.lineAt(from).number; n <= doc.lineAt(to).number; n++) out.push(line(`yi-${align}`).range(doc.line(n).from))
    const mark = doc.lineAt(end!)
    done = mark.to
    if (!near(mark.from, mark.to)) out.push(Decoration.replace({ block: true }).range(mark.from, mark.to))
    return align
  }
  const maths = mathBlocks(doc.toString())
  const cites = new Map(citesIn(doc.toString()).map((c) => [c.from, c]))
  for (const m of maths) block(m.from, m.to, true)
  done = 0
  tree.iterate({
    enter(ref) {
      const { name, from, to } = ref
      if (name !== 'Document' && to <= done) return false
      if (maths.length && name !== 'Document' && maths.some((m) => from >= m.from && from <= m.to)) return false
      const node: SyntaxNode = ref.node
      const heading = /^(?:ATX|Setext)Heading(\d)$/.exec(name)
      if (heading) {
        out.push(line(`yi-note-h yi-note-h${heading[1]}`).range(doc.lineAt(from).from))
        const last = done
        if (aligned(from, to) !== 'left') done = last
        const mark = node.getChild('HeaderMark')
        if (name.startsWith('ATX') && mark && !nearLines(from, to)) cover(mark.from, Math.min(to, mark.to + (/\s/.test(doc.sliceString(mark.to, mark.to + 1)) ? 1 : 0)))
        return
      }
      switch (name) {
        case 'Table': {
          // 合并单元格的注释写在表格下一行，跟着表格走
          block(from, after(to, (l) => /^\s*<!--\s*table:/.test(l)) ?? to)
          return false
        }
        case 'HorizontalRule': block(from, to); return false
        case 'Paragraph': {
          const text = doc.sliceString(from, to).trim()
          if (/^\$\$[^]+\$\$$/.test(text)) { block(from, to, true); return false }
          if (ONLY_IMAGES.test(text)) { block(from, after(to, (l) => imageLookOf(l) !== null) ?? to, true); return false }
          if (widgetOf(text)) { block(from, to); return false }
          const caption = after(to, isLooseMark)
          if (caption !== null) {
            const last = done
            if (aligned(from, to) !== 'left') { done = last; return } // 里面的粗体、链接照常
            block(from, caption)
            return false
          }
          return
        }
        case 'CommentBlock': {
          // 并排的一组：从开头的标记到结尾的标记
          if (markerOf(doc.sliceString(from, to)) !== 'open') return false
          for (let n = doc.lineAt(to).number + 1; n <= doc.lines; n++) {
            const kind = markerOf(doc.line(n).text)
            if (kind === 'open') break
            if (kind === 'close') { block(from, doc.line(n).to); break }
          }
          return false
        }
        case 'HTMLBlock': if (HTML.test(doc.sliceString(from, to))) block(from, to); return false
        case 'Image': {
          const url = node.getChild('URL')
          const src = url && pictureUrl(host.docId, doc.sliceString(url.from, url.to))
          if (src && !near(from, to)) out.push(Decoration.replace({ widget: new Picture(src, /^!\[([^\]]*)/.exec(doc.sliceString(from, to))?.[1] ?? '', host) }).range(from, to))
          return false
        }
        case 'FencedCode': {
          if (/^\s*(?:`{3,}|~{3,})\s*(?:svg|html?)\s*$/i.test(doc.lineAt(from).text)) { block(from, to); return false }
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
        case 'Escape': // \* 就是一个星号：前面的反斜杠藏起来
          if (!near(from, to)) cover(from, from + 1)
          return
        case 'InlineMath': {
          if (near(from, to)) return false
          const tex = doc.sliceString(from, to).replace(/^\$\$?|\$\$?$/g, '')
          if (!tex.includes('\n')) out.push(Decoration.replace({ widget: new Tex(tex) }).range(from, to))
          return false
        }
        case 'Link': {
          const cite = cites.get(from)
          if (cite?.to === to) { out.push(Decoration.replace({ widget: new Cite(cite, host.docId), cite: true }).range(from, to)); return false }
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
  const feet = footnotesIn(doc.toString())
  if (feet.length) {
    const said = new Map(feet.filter((f) => f.def).map((f) => [f.label.toLowerCase(), f.text]))
    for (const f of feet) {
      if (shown.some((b) => f.from >= b.from && f.from <= b.to) || maths.some((m) => f.from >= m.from && f.from <= m.to)) continue
      let code = false
      for (let n: SyntaxNode | null = tree.resolveInner(f.from, 1); n; n = n.parent) if (/Code|Math/.test(n.name)) code = true
      if (code) continue
      if (f.def) out.push(line('yi-note-foot').range(doc.lineAt(f.from).from))
      if (!near(f.from, f.to)) out.push(Decoration.replace({ widget: new NoteLabel(f.label, f.def, f.def ? '' : said.get(f.label.toLowerCase()) ?? '') }).range(f.from, f.to))
    }
  }
  // 两段之间的空行收窄，看起来就是段距；要在那里写新的一段时（旁边还有空行、或在末尾）保持整行高
  for (let n = 2; n < doc.lines; n++) {
    const l = doc.line(n)
    if (l.from >= l.to && doc.line(n - 1).length && doc.line(n + 1).length) out.push(line('yi-note-gap').range(l.from))
  }
  return Decoration.set(out, true)
}

/** 从别处跳过来的那一段：亮一下；null 是收掉 */
export const flashNote = StateEffect.define<{ from: number; to: number } | null>()
const flashMark = Decoration.mark({ class: 'yi-note-flash' })
const flashed = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(set, tr) {
    let next = set.map(tr.changes)
    for (const e of tr.effects) if (e.is(flashNote)) next = e.value && e.value.to > e.value.from ? Decoration.set(flashMark.range(e.value.from, e.value.to)) : Decoration.none
    return next
  },
  provide: (f) => EditorView.decorations.from(f)
})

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
const draftField = (host: NoteHost) => StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(set, tr) {
    let next = set.map(tr.changes)
    for (const e of tr.effects) if (e.is(setDraft)) {
      next = !e.value ? Decoration.none : RangeSet.of([
        ...(e.value.to > e.value.from ? [Decoration.mark({ class: 'yi-note-replaced' }).range(e.value.from, e.value.to)] : []),
        Decoration.widget({ widget: new Draft(e.value.text, host), block: true, side: e.value.above ? -1 : 1 }).range(e.value.above ? tr.state.doc.lineAt(e.value.to).from : tr.state.doc.lineAt(e.value.to).to)
      ], true)
    }
    return next
  },
  provide: (f) => EditorView.decorations.from(f)
})

/** 光标在行内公式里：上方浮出排好的样子，边写边看。 */
const mathTip = StateField.define<Tooltip | null>({
  create: () => null,
  update(tip, tr) {
    if (!tr.docChanged && !tr.selection && !tr.effects.some((e) => e.is(setFocus))) return tip
    const { state } = tr
    if (!state.field(focused)) return null
    const { head } = state.selection.main
    for (const side of [-1, 1] as const) {
      for (let node: SyntaxNode | null = syntaxTree(state).resolveInner(head, side); node; node = node.parent) {
        if (node.name !== 'InlineMath') continue
        const tex = state.sliceDoc(node.from, node.to).replace(/^\$\$?|\$\$?$/g, '')
        return { pos: node.from, above: true, create: () => { const dom = document.createElement('div'); dom.className = 'yi-note-tip'; katex.render(tex, dom, { throwOnError: false }); return { dom } } }
      }
    }
    return null
  },
  provide: (f) => showTooltip.from(f)
})

/** 焦点刚回来、同一瞬间又接连改了内容（菜单里点「插入公式」）时，编辑器会漏发焦点变化：对不上就补一次 */
const settle = EditorView.updateListener.of((u) => {
  if (u.view.hasFocus === u.state.field(focused)) return
  setTimeout(() => { const on = u.view.hasFocus; if (u.view.dom.isConnected && on !== u.view.state.field(focused)) u.view.dispatch({ effects: setFocus.of(on) }) })
})

/** 行内公式里有一截比一行还宽、折不了行的：在自己的框里横滚 */
const wideTex = ViewPlugin.define((view) => {
  const key = {}
  const check = () => view.requestMeasure({
    key,
    read: () => { const room = view.contentDOM.clientWidth; return [...view.contentDOM.querySelectorAll('.yi-note-tex')].map((el) => [el, [...el.querySelectorAll('.katex-html > *')].some((b) => b.getBoundingClientRect().width > room)] as const) },
    write: (list) => { for (const [el, wide] of list) el.toggleAttribute('data-wide', wide) }
  })
  check()
  return { update: (u) => { if (u.docChanged || u.geometryChanged || u.viewportChanged || u.selectionSet || u.focusChanged) check() } }
})

export function livePreview(host: NoteHost) {
  const field = StateField.define<DecorationSet>({
    create: (state) => build(state, host),
    update: (set, tr) => (tr.docChanged || tr.selection || tr.effects.some((e) => e.is(setFocus)) || syntaxTree(tr.state) !== syntaxTree(tr.startState) ? build(tr.state, host) : set),
    provide: (f) => [EditorView.decorations.from(f), EditorView.atomicRanges.of((v) => {
      // 出处是一个整体：光标跳过去，删也整个删
      const set = v.state.field(f)
      return set.update({ filter: (_a, _b, d) => !!d.spec.cite })
    })]
  })
  return [focused, EditorView.focusChangeEffect.of((_s, focusing) => setFocus.of(focusing)), settle, field, wideTex, mathTip, fresh, flashField, flashed, draftField(host)]
}
