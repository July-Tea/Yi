/** 对话 Agent 的图片工具。只能动当前文档 assets 下的图片，改前自动备份。依赖都从外面传入，不碰 Electron，方便测试。 */
import type { ImageEdit } from '@shared/types'
import type { AgentTool } from './run'

export interface ImageDeps {
  list(): Promise<string>
  view(file: string): Promise<{ data: string; mimeType: string; note: string }>
  edit(file: string, op: unknown): Promise<ImageEdit>
  undo(file: string): Promise<ImageEdit>
  onEdited(edit: ImageEdit): void
}

const text = (t: string) => ({ content: [{ type: 'text' as const, text: t }], details: {} })
const file = { type: 'string', description: '图片，如 assets/x.png' }

const summary = (e: ImageEdit) => `已${e.action}：${e.file}，${e.beforeWidth}×${e.beforeHeight} → ${e.width}×${e.height}。原图已备份，用户可以在对话里点「还原」。建议用 view_image 看一眼结果；不对就 undo_image 撤销重来。`

export function imageTools(d: ImageDeps): AgentTool[] {
  const edit = (name: string, label: string, description: string, properties: Record<string, unknown>, required: string[], build: (p: Record<string, unknown>) => unknown): AgentTool => ({
    name,
    label,
    description,
    parameters: { type: 'object', properties: { file, ...properties }, required: ['file', ...required] },
    execute: async (_id, params) => {
      const p = params as Record<string, unknown>
      const e = await d.edit(String(p.file ?? ''), build(p))
      d.onEdited(e)
      return text(summary(e))
    }
  })
  return [
    {
      name: 'list_images',
      label: '查看图片清单',
      description: '列出这篇文档 assets 里的图片，以及它们在稿子里第几行被引用、紧跟的图注。',
      parameters: { type: 'object', properties: {} },
      execute: async () => text(await d.list())
    },
    {
      name: 'view_image',
      label: '看图片',
      description: '查看一张图片（返回图片本身和它的像素尺寸）。裁切、旋转之前先看，改完也要看。',
      parameters: { type: 'object', properties: { file }, required: ['file'] },
      execute: async (_id, params) => {
        const v = await d.view(String((params as { file?: unknown }).file ?? ''))
        return { content: [{ type: 'text' as const, text: v.note }, { type: 'image' as const, data: v.data, mimeType: v.mimeType }], details: {} }
      }
    },
    edit('crop_image', '裁切图片', '裁切出一块矩形区域，其余丢掉。x、y 是左上角，width、height 是宽高；unit 为 px（默认，按原图像素）或 ratio（0 到 1 的比例，不依赖尺寸，估不准像素时用它）。', {
      x: { type: 'number' }, y: { type: 'number' }, width: { type: 'number' }, height: { type: 'number' }, unit: { type: 'string', enum: ['px', 'ratio'] }
    }, ['x', 'y', 'width', 'height'], (p) => ({ op: 'crop', x: p.x, y: p.y, width: p.width, height: p.height, unit: p.unit })),
    edit('trim_image', '裁掉空白边', '自动裁掉图片四周的空白（白色或透明）边。tolerance 是容差（0–255，默认 10），padding 是四周保留的像素数（默认 0）。', {
      tolerance: { type: 'number' }, padding: { type: 'number' }
    }, [], (p) => ({ op: 'trim', tolerance: p.tolerance, padding: p.padding })),
    edit('rotate_image', '旋转图片', '顺时针旋转 degrees 度（负数为逆时针）。90 的倍数不改变画质；其它角度会放大画布，空出的角落填白色（PNG 为透明）。', {
      degrees: { type: 'number' }
    }, ['degrees'], (p) => ({ op: 'rotate', degrees: p.degrees })),
    edit('flip_image', '翻转图片', '左右（horizontal）或上下（vertical）翻转。', {
      axis: { type: 'string', enum: ['horizontal', 'vertical'] }
    }, ['axis'], (p) => ({ op: 'flip', axis: p.axis })),
    edit('resize_image', '缩放图片', '缩放。给 scale（倍数），或给 width / height（只给一个时保持宽高比）。', {
      width: { type: 'number' }, height: { type: 'number' }, scale: { type: 'number' }
    }, [], (p) => ({ op: 'resize', width: p.width, height: p.height, scale: p.scale })),
    {
      name: 'undo_image',
      label: '撤销图片修改',
      description: '撤销对这张图的最近一次修改（还原到修改前）。再调用一次就是重做。',
      parameters: { type: 'object', properties: { file }, required: ['file'] },
      execute: async (_id, params) => {
        const e = await d.undo(String((params as { file?: unknown }).file ?? ''))
        d.onEdited(e)
        return text(`已撤销，${e.file} 现在是 ${e.width}×${e.height}。`)
      }
    }
  ]
}
