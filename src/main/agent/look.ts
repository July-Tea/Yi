/** 看图的工具：原页上的表格、稿子排出来的样子。都只看不改。 */
import { readFile } from 'node:fs/promises'
import { groupsOf, isImage } from '@shared/columns'
import type { PdfRect } from '@shared/pdf-location'
import { splitParagraphs } from '@shared/paragraphs'
import { findBlock } from './layout-tools'
import type { AgentTool } from './run'

/** 照预览的样子排好，从上到下切成几张图（data URL） */
export type Render = (markdown: string) => Promise<string[]>

export function imagesReply(urls: string[], said?: string) {
  const content = urls.flatMap((url) => { const m = /^data:([^;]+);base64,(.*)$/s.exec(url); return m ? [{ type: 'image' as const, data: m[2], mimeType: m[1] }] : [] })
  if (!content.length) throw new Error('图片没有生成出来')
  return { content: [...content, ...(said ? [{ type: 'text' as const, text: said }] : [])], details: {} }
}

export function originalTool(spots: { page: number; rect: PdfRect }[], photo: (n: number, rect: PdfRect) => Promise<string | null>): AgentTool {
  return {
    name: 'view_original',
    label: '看原页上的表格',
    description: '看这张表在 PDF 原页上的高清截图；跨页的表每页一张。截得不全时用 zoom_page 自己截。',
    parameters: { type: 'object', properties: {} },
    execute: async () => imagesReply((await Promise.all(spots.map((s) => photo(s.page, s.rect)))).filter((x): x is string => !!x), `原页第 ${spots.map((s) => s.page).join('、')} 页`)
  }
}

/** 一屏放多少：太多了缩得看不清 */
const SCREEN = 3500
/** 从第 from 段起取一屏，不拆开并排的一组。返回到哪一段为止（不含）。 */
export function screenEnd(blocks: string[], from: number): number {
  const groups = groupsOf(blocks)
  let size = 0
  let i = from
  while (i < blocks.length) {
    const group = groups.find((g) => g.open === i)
    const end = group ? group.close + 1 : i + 1
    const cost = blocks.slice(i, end).reduce((n, b) => n + (isImage(b) ? 900 : b.length), 0)
    if (i > from && size + cost > SCREEN) break
    size += cost
    i = end
  }
  return i
}

const headOf = (b: string) => b.replace(/<!--[\s\S]*?-->/g, '').replace(/^[>*_#|\s]+/, '').split('\n')[0].slice(0, 40)

export function renderTool(file: string, render: Render): AgentTool {
  return {
    name: 'view_render',
    label: '看排出来的样子',
    description: '把稿子排成用户最后看到的样子，截图给你看。一次看一屏：start 填从哪一段看起（那一段开头的几个字，或图片路径），不填就从头看；返回里会说下一屏从哪里开始。用它和原页对照，检查表头、合并、横线、图的大小、并排、公式有没有排对。字体和换行本来就和 PDF 不一样，不算问题。',
    parameters: { type: 'object', properties: { start: { type: 'string' } } },
    execute: async (_id, params) => {
      const blocks = splitParagraphs(await readFile(file, 'utf8'))
      if (!blocks.length) throw new Error('稿子是空的')
      const ref = String((params as { start?: unknown }).start ?? '').trim()
      let from = ref ? findBlock(blocks, ref) : 0
      const group = groupsOf(blocks).find((g) => from > g.open && from <= g.close)
      if (group) from = group.open
      const end = screenEnd(blocks, from)
      const next = blocks.slice(end).find((b) => headOf(b))
      return imagesReply(await render(blocks.slice(from, end).join('\n\n') + '\n'), next ? `下一屏从「${headOf(next)}」开始。` : '已经到末尾。')
    }
  }
}
