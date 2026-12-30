/** 翻原页的工具和步骤的说法：转录和对话都用。 */
import type { PdfRect } from '@shared/pdf-location'
import type { AgentTool } from './run'

export function imagesReply(urls: string[], said?: string) {
  const content = urls.flatMap((url) => { const m = /^data:([^;]+);base64,(.*)$/s.exec(url); return m ? [{ type: 'image' as const, data: m[2], mimeType: m[1] }] : [] })
  if (!content.length) throw new Error('图片没有生成出来')
  return { content: [...content, ...(said ? [{ type: 'text' as const, text: said }] : [])], details: {} }
}

export interface PageSource {
  pages: number
  text(n: number): Promise<string>
  /** data:image/...;base64,… */
  image(n: number, width?: number): Promise<string>
  /** 截一块放大看；data URL，整块空白时是 null */
  photo?(n: number, rect: PdfRect): Promise<string | null>
  /** 用到时才打开的 PDF：先等它开好，pages 才有数 */
  ready?(): Promise<unknown>
}

const text = (t: string) => ({ content: [{ type: 'text' as const, text: t }], details: {} })

export function pageTools(pdf: PageSource, cache: Map<number, Promise<string>>): AgentTool[] {
  const pageText = (n: number) => cache.get(n) ?? cache.set(n, pdf.text(n)).get(n)!
  const squash = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '')
  return [
    {
      name: 'find_page',
      label: '查页码',
      description: '按原文里的一小段文字查它在 PDF 第几页',
      parameters: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] },
      execute: async (_id, params) => {
        const needle = squash(String((params as { text: string }).text)).slice(0, 60)
        const hits: number[] = []
        await pdf.ready?.()
        if (needle.length >= 8) for (let n = 1; n <= pdf.pages; n++) if (squash(await pageText(n)).includes(needle)) hits.push(n)
        return text(hits.length ? `第 ${hits.join('、')} 页` : `没找到（全文共 ${pdf.pages} 页，扫描件没有文本层）`)
      }
    },
    {
      name: 'view_page',
      label: '看页面',
      description: pdf.pages ? `查看 PDF 某一页的图片（1–${pdf.pages}）` : '查看 PDF 某一页的图片（页码从 1 数起）',
      parameters: { type: 'object', properties: { n: { type: 'integer' } }, required: ['n'] },
      execute: async (_id, params) => {
        const n = Number((params as { n: number }).n)
        await pdf.ready?.()
        if (!Number.isInteger(n) || n < 1 || n > pdf.pages) throw new Error(`页码应在 1–${pdf.pages}`)
        const m = /^data:([^;]+);base64,(.*)$/s.exec(await pdf.image(n))
        if (!m) throw new Error('页面图片渲染失败')
        return { content: [{ type: 'image' as const, data: m[2], mimeType: m[1] }], details: {} }
      }
    },
    ...(pdf.photo ? [{
      name: 'zoom_page',
      label: '放大原页',
      description: '把 PDF 某一页的一块放大了看，用来看清小字、上下标、细线。x、y、width、height 都是占整页的比例（0–1），左上角是 0,0。',
      parameters: { type: 'object', properties: { n: { type: 'integer' }, x: { type: 'number' }, y: { type: 'number' }, width: { type: 'number' }, height: { type: 'number' } }, required: ['n', 'x', 'y', 'width', 'height'] },
      execute: async (_id: string, params: unknown) => {
        const p = params as Record<'n' | 'x' | 'y' | 'width' | 'height', number>
        await pdf.ready?.()
        if (!Number.isInteger(p.n) || p.n < 1 || p.n > pdf.pages) throw new Error(`页码应在 1–${pdf.pages}`)
        const [x, y] = [Math.min(0.98, Math.max(0, Number(p.x) || 0)), Math.min(0.98, Math.max(0, Number(p.y) || 0))]
        const rect = { x, y, w: Math.min(1 - x, Math.max(0.02, Number(p.width) || 1)), h: Math.min(1 - y, Math.max(0.02, Number(p.height) || 1)) }
        const shot = await pdf.photo!(p.n, rect)
        return shot ? imagesReply([shot]) : text('这一块是空白的。')
      }
    } as AgentTool] : [])
  ]
}

/** 给界面看的一句话；只带页码和次数。 */
export function describeStep(tool?: string, args?: unknown): string {
  const a = (args ?? {}) as { n?: number; edits?: unknown[] }
  if (tool === 'read') return '阅读稿子'
  if (tool === 'edit') return `修改 ${a.edits?.length ?? 1} 处`
  if (tool === 'find_page') return '查找对应页码'
  if (tool === 'view_page') return `查看第 ${a.n} 页`
  if (tool === 'compare_page') return `对照第 ${a.n} 页`
  if (tool === 'check') return '自检'
  if (tool === 'zoom_page') return `放大第 ${a.n} 页`
  if (tool === 'view_original') return '看原页上的表格'
  if (tool === 'view_render') return '看排出来的样子'
  if (tool === 'dispatch') return '交给别的 Agent 修改'
  if (tool === 'create_goal') return '定目标'
  if (tool === 'yi_enable_tasks' || tool === 'task_plan') return '拆分步骤'
  if (tool === 'hand_over') return '交给下一部分'
  if (tool === 'find_figure') return '在 PDF 里找图'
  if (tool === 'capture_figure') return '从 PDF 截图'
  if (tool === 'find_breaks') return '找疑似断段'
  if (tool === 'arrange') return '并排图文'
  if (tool === 'unarrange') return '取消并排'
  if (tool === 'set_image_width') return '调图片大小'
  if (tool === 'read_marks') return '看你的批注'
  if (tool === 'add_mark') return '在原文上批注'
  if (tool === 'read_notes') return '看笔记'
  if (tool === 'write_notes') return '写笔记'
  if (tool === 'web_search') return `上网查${[(args as { queries?: unknown } | null)?.queries ?? []].flat().map((q) => `「${String(q).slice(0, 60)}」`).join('')}`
  if (tool === 'fetch_content') return `读网页 ${[(args as { urls?: unknown } | null)?.urls ?? []].flat().map((u) => (URL.canParse(String(u)) ? new URL(String(u)).hostname.replace(/^www\./, '') : '')).join('、')}`.trim()
  if (tool === 'get_search_content') return '接着读网页'
  return '思考中'
}
