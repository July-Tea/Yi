/** 笔记的排版和组件工具：模型只说哪几段、要什么样子，标记由程序写，正文一个字不动。 */
import { endOf, removeRows, sectionOf, moveTo, setImageLook, isImage, type ImageAlign } from '@shared/columns'
import { captionOf, setCaption, setTextAlign, type Align } from '@shared/captions'
import { kindOf, noteBlocks, rearrange, renumber, turnInto, type BlockKind } from '@shared/note-blocks'
import { noteEditOf, type NoteEdit } from '@shared/notes'
import { alignColumn, layoutProblems, parseLayout, pipeGrid, setLayout, shownLayout, sortRows, type CellAlign } from '@shared/table-layout'
import { widgetLink, widgetOf } from '@shared/widget'
import { findBlock, layoutTools, type Change } from './layout-tools'
import type { AgentTool } from './run'

const text = (t: string) => ({ content: [{ type: 'text' as const, text: t }], details: {} })
const str = (v: unknown) => (typeof v === 'string' ? v : '').trim()
/** 有的模型把数组写成字符串 */
const list = (v: unknown): unknown[] => { if (typeof v === 'string') { try { const p = JSON.parse(v); return Array.isArray(p) ? p : [v] } catch { return v.trim() ? [v] : [] } } return Array.isArray(v) ? v : v === undefined || v === null ? [] : [v] }
const oneOf = <T extends string>(v: unknown, all: readonly T[], name: string): T | undefined => {
  if (v === undefined || v === null || v === '') return undefined
  if (!all.includes(v as T)) throw new Error(`${name} 只能是 ${all.join('、')}`)
  return v as T
}

const KINDS = ['text', 'h1', 'h2', 'h3', 'bullet', 'ordered', 'quote', 'caption', 'note'] as const
const ALIGNS = ['left', 'center', 'right'] as const

/** 换位置、换样子、表格版式。suffix 是工具名后面加的，where 是给模型看的说法。 */
export function styleTools(change: Change, suffix = '', where = '稿子'): AgentTool[] {
  return [
    {
      name: 'move_blocks' + suffix, label: '挪位置', executionMode: 'sequential',
      description: `把${where}里的几段挪到别处，字不变。blocks 每一项指一段：图片填路径，别的填那一段开头的几个字（列表一条算一段）。section 为 true 时，标题带着它下面整节一起走。before、after 填一个：挪到那一段的前面或后面；都不填就挪到末尾。图和表的题注要一起挪时也写进 blocks。`,
      parameters: { type: 'object', properties: { blocks: { type: 'array', items: { type: 'string' } }, section: { type: 'boolean' }, before: { type: 'string' }, after: { type: 'string' } }, required: ['blocks'] },
      execute: async (_id, params) => change((blocks) => {
        const p = params as Record<string, unknown>
        const named = list(p.blocks).map((b) => findBlock(blocks, String(b)))
        if (!named.length) throw new Error('blocks 至少写一段')
        const rows = [...new Set(p.section ? named.flatMap((i) => sectionOf(blocks, i)) : named)].sort((a, b) => a - b)
        const ref = str(p.before) || str(p.after)
        const at = ref ? findBlock(blocks, ref) : endOf(blocks)
        if (rows.includes(at)) { if (!ref) return { next: blocks, said: '' }; throw new Error('不能挪到自己旁边') }
        const target = str(p.before) || !ref ? at : p.section ? sectionOf(blocks, at).at(-1)! : at
        const next = moveTo(blocks, rows, target, str(p.before) ? 'before' : 'after')
        return { next: next ?? blocks, said: `已挪好 ${rows.length} 段。` }
      })
    },
    {
      name: 'style_blocks' + suffix, label: '调样式', executionMode: 'sequential',
      description: `改${where}里几段的样子，字不变。blocks 同上。as 换成：text 正文、h1/h2/h3 标题、bullet 列表、ordered 编号列表、quote 引用、caption 题注、note 附注。align 是文字或图片的对齐。width 是图片宽度（占所在那一栏的百分比，10–100，0 恢复默认）。只填要改的。`,
      parameters: { type: 'object', properties: { blocks: { type: 'array', items: { type: 'string' } }, as: { type: 'string', enum: [...KINDS] }, align: { type: 'string', enum: [...ALIGNS] }, width: { type: 'number' } }, required: ['blocks'] },
      execute: async (_id, params) => change((blocks) => {
        const p = params as Record<string, unknown>
        const as = oneOf(p.as, KINDS, 'as')
        const align = oneOf(p.align, ALIGNS, 'align')
        const width = p.width === undefined || p.width === null ? undefined : Number(p.width)
        if (width !== undefined && !(width >= 0 && width <= 100)) throw new Error('width 是 10 到 100 之间的百分比，0 恢复默认')
        const rows = list(p.blocks).map((b) => findBlock(blocks, String(b)))
        const next = blocks.map((b, i) => {
          if (!rows.includes(i)) return b
          if (isImage(b)) { if (as) throw new Error('图片不能换成文字'); return setImageLook(b, { ...(align && { align: align as ImageAlign }), ...(width !== undefined && { width: width ? Math.max(10, width) : null }) }) ?? b }
          if (width !== undefined) throw new Error('width 只管图片；表格的列宽用 style_table' + suffix)
          if (widgetOf(b)) throw new Error('组件的样子用 edit_widget 改')
          if (pipeGrid(b)) throw new Error('表格的样子用 style_table' + suffix)
          if (as === 'caption' || as === 'note') return setCaption(b, { kind: as, align: align as Align | undefined })
          if (as && !kindOf(b)) throw new Error('这一段是公式、代码或别的，换不成 ' + as)
          let out = as ? turnInto(captionOf(b) ? setCaption(b, null) : b, as as BlockKind) : b
          const said = captionOf(out)
          if (align) out = said ? setCaption(out, { kind: said.kind, align }) : setTextAlign(out, align)
          return out
        })
        return { next, said: `已改好 ${rows.length} 段。` }
      })
    },
    {
      name: 'style_table' + suffix, label: '调表格', executionMode: 'sequential',
      description: `改${where}里一张表的版式，格子里的字不变。table 填表头里头几个字，或它题注的开头。只填要改的：align 是各列对齐（left/center/right，按列依次写，空字符串不改）；widths 是各列宽度的百分比，[] 恢复按内容排；lines 是 grid 完整网格、cols 只有竖线、none 三线表；bold_header 表头加粗；header_rows 前几行是表头；merge 是合并的格子，像 A1:A2、B1:C1，行从表头数起，被盖住的格子要先留空，[] 全部拆开；sort 按某一列排序。要增删行列、改内容，直接改那段 Markdown。`,
      parameters: { type: 'object', properties: { table: { type: 'string' }, align: { type: 'array', items: { type: 'string' } }, widths: { type: 'array', items: { type: 'number' } }, lines: { type: 'string', enum: ['grid', 'cols', 'none'] }, bold_header: { type: 'boolean' }, header_rows: { type: 'integer' }, merge: { type: 'array', items: { type: 'string' } }, sort: { type: 'object', properties: { column: { type: 'integer', description: '第几列，从 1 数起' }, descending: { type: 'boolean' } }, required: ['column'] } }, required: ['table'] },
      execute: async (_id, params) => change((blocks) => {
        const p = params as Record<string, unknown>
        const i = tableNear(blocks, str(p.table))
        let out = blocks[i]
        const grid = pipeGrid(out)!
        const width = grid[0].length
        list(p.align).slice(0, width).forEach((a, c) => { const to = oneOf(a, ALIGNS, 'align'); if (to) out = alignColumn(out, c, to as CellAlign) ?? out })
        const look = { ...(shownLayout(out) ?? { header: 1, merges: [] }) }
        if (p.widths !== undefined && p.widths !== null) {
          const w = list(p.widths).map(Number)
          if (w.length && (w.length !== width || w.some((n) => !(n > 0)))) throw new Error(`widths 要正好 ${width} 个，都大于 0`)
          look.widths = w.length ? w.map((n) => (n / w.reduce((a, b) => a + b, 0)) * 100) : undefined
        }
        const lines = oneOf(p.lines, ['grid', 'cols', 'none'] as const, 'lines')
        if (lines) look.lines = lines === 'none' ? undefined : lines
        if (typeof p.bold_header === 'boolean') look.bold = p.bold_header
        if (Number.isInteger(p.header_rows)) look.header = Math.min(grid.length, Math.max(1, Number(p.header_rows)))
        if (p.merge !== undefined && p.merge !== null) look.merges = parseLayout('merge=' + list(p.merge).join(',')).merges
        out = setLayout(out, look)
        const sort = (typeof p.sort === 'string' ? JSON.parse(p.sort) : p.sort) as { column?: number; descending?: boolean } | undefined
        if (sort?.column) { const s = sortRows(out, sort.column - 1, sort.descending ? -1 : 1); if (!s) throw new Error('这张表有合并的行或分组，不能排序'); out = s }
        const bad = layoutProblems(out)
        if (bad.length) throw new Error('没有改：' + bad.join('；'))
        return { next: blocks.map((b, k) => (k === i ? out : b)), said: '表格已改好。' }
      })
    }
  ]
}
/** 用题注说的表，是它旁边那张 */
function tableNear(blocks: string[], ref: string): number {
  const i = findBlock(blocks, ref)
  const at = [i, i + 1, i - 1, i + 2, i - 2].find((k) => blocks[k] !== undefined && pipeGrid(blocks[k]))
  if (at === undefined) throw new Error('这里没有 Markdown 表格')
  return at
}

export interface NoteDeps {
  notes(): Promise<string>
  editNotes(edit: NoteEdit): Promise<void>
  changeNotes(change: (text: string) => string): Promise<void>
  addWidget(title: string, html: string): Promise<string>
  readWidget(path: string): Promise<string>
}
/** 只有「研究」有：笔记归它管。 */
export function noteTools(d: NoteDeps): AgentTool[] {
  const change: Change = async (fn) => {
    let said = '已经是这样了，没有改动。'
    await d.changeNotes((note) => {
      const spans = noteBlocks(note)
      const before = spans.map((s) => note.slice(s.from, s.to))
      const r = fn(before)
      const next = renumber(r.next, before)
      if (next.length === before.length && next.every((b, i) => b === before[i])) return note
      said = r.said
      return rearrange(note, spans, next).text
    })
    return text(said)
  }
  const place = { after: { type: 'string', description: '放在笔记里这段文字所在的段落后面，原样摘抄' }, before: { type: 'string', description: '放在这段前面' } }
  return [
    ...layoutTools(change, '_notes', true).filter((t) => !t.name.startsWith('set_image_width')),
    ...styleTools(change, '_notes', '笔记'),
    {
      name: 'delete_blocks_notes', label: '删掉几段', executionMode: 'sequential',
      description: '删掉笔记里的几段。用户明确要删、或你自己刚写的才删。blocks 同 move_blocks_notes。',
      parameters: { type: 'object', properties: { blocks: { type: 'array', items: { type: 'string' } } }, required: ['blocks'] },
      execute: async (_id, params) => change((blocks) => { const rows = list((params as { blocks?: unknown }).blocks).map((b) => findBlock(blocks, String(b))); return { next: removeRows(blocks, rows), said: `已删掉 ${rows.length} 段。` } })
    },
    {
      name: 'make_widget', label: '做组件', executionMode: 'sequential',
      description: `在笔记里放一个能操作的小组件：可以拖的参数、可切换的图、流程演示、自测卡片等。组件是独立的 HTML 文件，笔记里只多一行链接。before、after 最多填一个，都不填就放末尾。
html 只写 body 里的内容（<style>、标签、<script> 都写在里面）。规矩：
- 不能联网：不引用任何外部脚本、字体、图片，图用 SVG 或 canvas 自己画；论文里的数据直接写进去，不编数字，推算的要在组件里注明。
- 颜色只用这几个变量：var(--fg)、var(--muted)、var(--line)、var(--card)、var(--accent)，深浅色会自动换；背景留透明，不套外框，不写大标题。
- 宽度自适应（窄到 300px 也能用），高度由内容撑开，不用 100vh。控件都有 <label>，能用键盘操作。数字随手显示出来。
- 一打开就有一个有意义的样子，不用先点什么。`,
      parameters: { type: 'object', properties: { title: { type: 'string', description: '短标题，也是笔记里的链接文字' }, html: { type: 'string' }, ...place }, required: ['title', 'html'] },
      execute: async (_id, params) => {
        const p = params as Record<string, unknown>
        const title = str(p.title) || '组件'
        const edit = noteEditOf({ after: p.after, before: p.before, text: '-' })
        const path = await d.addWidget(title, str(p.html))
        await d.editNotes({ ...edit, text: widgetLink(title, path) })
        return text(`已放进笔记：${path}`)
      }
    },
    {
      name: 'read_widget', label: '看组件',
      description: '读一个组件的源码。path 是笔记里链接的路径，如 widgets/学习率-1.html。',
      parameters: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] },
      execute: async (_id, params) => text(await d.readWidget(str((params as { path?: unknown }).path)))
    },
    {
      name: 'edit_widget', label: '改组件', executionMode: 'sequential',
      description: '改一个组件：先用 read_widget 看源码，再用 edits 换掉几处（find 从源码原样摘抄、只出现一次），或用 html 整个重写（规矩同 make_widget）。改完另存成新文件，笔记里的链接自动换过去。',
      parameters: { type: 'object', properties: { path: { type: 'string' }, title: { type: 'string', description: '要改标题时才填' }, edits: { type: 'array', items: { type: 'object', properties: { find: { type: 'string' }, replace: { type: 'string' } }, required: ['find', 'replace'] } }, html: { type: 'string' } }, required: ['path'] },
      execute: async (_id, params) => {
        const p = params as Record<string, unknown>
        const path = str(p.path).replace(/^\.\//, '')
        const note = await d.notes()
        const link = [...note.matchAll(/\[([^\]\n]*)\]\(<?(?:\.\/)?([^)\s<>]+)>?\)/g)].find((m) => { try { return decodeURIComponent(m[2]) === path } catch { return m[2] === path } })
        if (!link) throw new Error('笔记里没有这个组件的链接')
        const old = await d.readWidget(path)
        const title = str(p.title) || link[1]
        let next = str(p.html)
        if (!next) {
          next = old
          for (const e of list(p.edits) as { find?: unknown; replace?: unknown }[]) {
            const find = typeof e?.find === 'string' ? e.find : ''
            const n = find ? next.split(find).length - 1 : 0
            if (n !== 1) throw new Error(n ? `「${find.slice(0, 40)}」不止一处，请多抄几个字` : `源码里没有「${find.slice(0, 40)}」`)
            next = next.replace(find, () => String(e.replace ?? ''))
          }
          if (next === old && title === link[1]) throw new Error('没有要改的内容')
        }
        const to = await d.addWidget(title, next)
        await d.changeNotes((now) => now.replace(link[0], () => widgetLink(title, to)))
        return text(`已改好：${to}`)
      }
    }
  ]
}
