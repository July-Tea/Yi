/** 对话 Agent 的批注、笔记与 PDF 截图工具。依赖都从外面传入，不碰 Electron，方便测试。 */
import type { PdfRect } from '@shared/pdf-location'
import type { Capture } from '@shared/types'
import { noteEditOf, type NoteEdit } from '@shared/notes'
import { COLORS, anchorOf, haystack, locateMark, plainQuote, type Mark, type MarkColor } from '@shared/marks'
import type { AgentTool } from './run'

const text = (t: string) => ({ content: [{ type: 'text' as const, text: t }], details: {} })
const str = (v: unknown) => (typeof v === 'string' ? v : '').trim()

export interface StudyDeps {
  /** 稿子现在的全文 */
  doc(): Promise<string>
  marks(): Promise<Mark[]>
  /** doc 是原文还是译文；不给就是原文 */
  side?(): Mark['side']
  addMark(mark: Mark): Promise<void>
  notes(): Promise<string>
  editNotes(edit: NoteEdit): Promise<void>
  id(): string
}

const COLOR_NAME: Record<MarkColor, string> = { yellow: '黄', green: '绿', blue: '蓝', pink: '粉' }

/** 给模型看的批注清单。 */
export function describeMarks(marks: Mark[]): string {
  if (!marks.length) return '用户还没有划过重点，也没有写过评论。'
  return [...marks].sort((a, b) => a.pos - b.pos).map((m, i) => [
    `${i + 1}. ${m.color ? COLOR_NAME[m.color] + '色高亮' : '评论'}${m.by === 'ai' ? '（你标的）' : ''}：「${m.quote}」`,
    ...m.comments.map((c) => `   ${c.by === 'me' ? '用户' : '你'}：${c.text}`)
  ].join('\n')).join('\n')
}

/** 在稿子里找到这句原话，做成一条批注；找不到返回 null。 */
export function markFor(doc: string, quote: string, extra: Pick<Mark, 'id' | 'color' | 'comments'>, side: Mark['side'] = 'source'): Mark | null {
  const shown = plainQuote(doc)
  const clean = plainQuote(quote)
  const at = clean ? locateMark(haystack(shown), { quote: clean, prefix: '', suffix: '', pos: 0 }) : null
  return at && { ...anchorOf(shown, at.start, at.end), ...extra, side, by: 'ai', at: new Date().toISOString() }
}

export function studyTools(d: StudyDeps): AgentTool[] {
  return [
    {
      name: 'read_marks',
      label: '看你的批注',
      description: '列出用户在这篇论文上划的高亮和写的评论（含你之前的回复）。用户说「我划的」「我的评论」「重点」时先看这里。',
      parameters: { type: 'object', properties: {} },
      execute: async () => text(describeMarks(await d.marks()))
    },
    {
      name: 'add_mark',
      label: '在原文上批注',
      description: '在论文原文上划一处高亮，可附一句评论。只在用户要你划重点、标注或评论时用。quote 是 doc.md 里的一句原话，原样摘抄、不跨段。',
      parameters: { type: 'object', properties: { quote: { type: 'string' }, comment: { type: 'string', description: '可选，简短' }, color: { type: 'string', enum: [...COLORS] } }, required: ['quote'] },
      execute: async (_id, params) => {
        const p = params as Record<string, unknown>
        const comment = str(p.comment)
        const now = new Date().toISOString()
        const color = COLORS.includes(p.color as MarkColor) ? (p.color as MarkColor) : 'yellow'
        const mark = markFor(await d.doc(), str(p.quote), { id: d.id(), color, comments: comment ? [{ id: d.id(), by: 'ai', text: comment, at: now }] : [] }, d.side?.())
        if (!mark) throw new Error('在稿子里没有找到这句话，请从 doc.md 原样摘抄一小段再试')
        await d.addMark(mark)
        return text('已标注。')
      }
    },
    {
      name: 'read_notes',
      label: '看笔记',
      description: '读这篇论文的笔记（用户和你共用的一份 Markdown）。改笔记之前先读。',
      parameters: { type: 'object', properties: {} },
      execute: async () => text((await d.notes()).trim() || '（笔记还是空的）')
    },
    {
      name: 'write_notes',
      label: '写笔记',
      description: '写进笔记，能精确到某一处：find 换掉那段原文（text 留空就是删掉）；after、before 把 text 作为新的一段插在那段文字所在段落的后面、前面；三个都不填才追加到末尾。三个里最多填一个，都从笔记原样摘抄，短而唯一即可。改几处就调用几次，不要整篇重写；用户自己写的内容不要删改，除非用户要求。',
      parameters: { type: 'object', properties: { find: { type: 'string', description: '要替换掉的那段笔记' }, after: { type: 'string', description: '插在这段笔记后面，可以是标题' }, before: { type: 'string', description: '插在这段笔记前面' }, text: { type: 'string', description: 'Markdown。最后再填它' } }, required: ['text'] },
      execute: async (_id, params) => {
        await d.editNotes(noteEditOf(params as Record<string, unknown>))
        return text('已写进笔记。')
      }
    }
  ]
}

export interface CaptureDeps {
  ready(): Promise<{ pages: number }>
  /** 按题注找：在第几页、图大致占哪一块 */
  find(caption: string): Promise<{ page: number; rect?: PdfRect } | null>
  /** 截下一块存进 assets，返回图片本身给模型核对；整块空白返回 null */
  shoot(page: number, rect: PdfRect): Promise<{ capture: Capture; data: string } | null>
  onCaptured(c: Capture): void | Promise<void>
}

const share = (v: unknown, name: string) => {
  const n = typeof v === 'string' && v.trim() ? Number(v) : v
  if (typeof n !== 'number' || !Number.isFinite(n)) throw new Error(`${name} 要是 0 到 1 之间的数字`)
  if (n < 0 || n > 1) throw new Error(`${name} 要在 0 到 1 之间：它是占整页宽（高）的比例，不是像素`)
  return n
}
const fixed = (n: number) => Number(n.toFixed(3))

export function captureTools(d: CaptureDeps, doc = 'doc.md'): AgentTool[] {
  return [
    {
      name: 'find_figure',
      label: '在 PDF 里找图',
      description: '按图注找图在 PDF 第几页、大致占哪一块。caption 填图注的开头，如「Figure 3. Mean scores by group」。',
      parameters: { type: 'object', properties: { caption: { type: 'string' } }, required: ['caption'] },
      execute: async (_id, params) => {
        const hit = await d.find(str((params as { caption?: unknown }).caption))
        if (!hit) return text('没找到这条图注。用 find_page 按正文里提到它的句子查页码，再用 view_page 看图在哪里。')
        const r = hit.rect
        return text(`在第 ${hit.page} 页。` + (r ? `估计范围 x=${fixed(r.x)} y=${fixed(r.y)} width=${fixed(r.w)} height=${fixed(r.h)}，可以直接拿去 capture_figure；截完看一眼，不对就按 view_page 看到的位置重截。` : '位置估不出来，用 view_page 看一下再截。'))
      }
    },
    {
      name: 'capture_figure',
      label: '从 PDF 截图',
      description: `从 PDF 页面截下一块，存成 assets 里的新图片，返回路径和截出来的样子。x、y 是左上角，width、height 是宽高，都是占整页的比例（0–1）。范围只圈图本身，不要圈进图注和正文；四周的空白会自动裁掉。截完看返回的图：缺边、多了文字就调整范围重截。确认后用 edit 把 ![图注](路径) 写进 ${doc}：补漏掉的图就插进去，换掉截坏的图就替换旧路径。`,
      parameters: { type: 'object', properties: { page: { type: 'integer' }, x: { type: 'number' }, y: { type: 'number' }, width: { type: 'number' }, height: { type: 'number' } }, required: ['page', 'x', 'y', 'width', 'height'] },
      execute: async (_id, params) => {
        const p = params as Record<string, unknown>
        const { pages } = await d.ready()
        const page = Number(p.page)
        if (!Number.isInteger(page) || page < 1 || page > pages) throw new Error(`页码应在 1–${pages}`)
        const [x, y] = [share(p.x, 'x'), share(p.y, 'y')]
        const rect = { x, y, w: Math.min(share(p.width, 'width'), 1 - x), h: Math.min(share(p.height, 'height'), 1 - y) }
        if (rect.w < 0.02 || rect.h < 0.01) throw new Error('范围太小了')
        const shot = await d.shoot(page, rect)
        if (!shot) return text('这一块是空白的，请用 view_page 看清楚图在哪里再截。')
        await d.onCaptured(shot.capture)
        const { capture: c } = shot
        return { content: [{ type: 'text' as const, text: `已存为 ${c.file}（${c.width}×${c.height} 像素）。看看下面的图对不对；对了就在 ${doc} 里写上 ![](${c.file})。` }, { type: 'image' as const, data: shot.data, mimeType: 'image/png' }], details: {} }
      }
    }
  ]
}
