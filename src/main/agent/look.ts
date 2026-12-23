/** 看图的工具：原页上的表格、稿子排出来的样子。都只看不改。 */
import { readFile, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { groupsOf, isImage } from '@shared/columns'
import type { PdfRect } from '@shared/pdf-location'
import { splitParagraphs } from '@shared/paragraphs'
import { matchPages } from '../page-match'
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

/** 一页最多排几屏；再多的让它用 view_render 接着看 */
const SCREENS = 3
const ranges = (rows: number[]) => rows.reduce<number[][]>((out, r) => { const last = out.at(-1); if (last && r === last[1] + 1) last[1] = r; else out.push([r, r]); return out }, []).map(([a, b]) => (a === b ? `${a + 1}` : `${a + 1}–${b + 1}`)).join('、')

export interface ComparePages {
  /** 每一页的文字，用来找对应的段落 */
  texts: string[]
  image(n: number): Promise<string>
  render: Render
}

/** 终审逐页用的：原页、这一页的内容排出来的样子、源码，一次都给它。 */
export function comparePageTool(file: string, { texts, image, render }: ComparePages): AgentTool {
  const total = texts.length
  // 看过哪些页记在工作副本旁边：断开后接着做、对话压缩之后都还知道看到哪了
  const log = join(dirname(file), 'pages.json')
  return {
    name: 'compare_page',
    label: '逐页对照',
    description: `对照 PDF 的某一页（1–${total}）：先给原页截图，再给稿子里对应的内容排出来的样子和源码。改过之后再调用一次同一页，看到的就是改后的样子。看不清用 zoom_page 放大。`,
    parameters: { type: 'object', properties: { n: { type: 'integer' } }, required: ['n'] },
    execute: async (_id, params) => {
      const n = Number((params as { n?: unknown }).n)
      if (!Number.isInteger(n) || n < 1 || n > total) throw new Error(`页码应在 1–${total}`)
      const markdown = await readFile(file, 'utf8')
      const blocks = splitParagraphs(markdown)
      const { rows, guessed } = matchPages(markdown, texts)[n - 1]
      const mine = rows.map((i) => blocks[i])
      const shots: string[] = []
      let shown = 0
      for (let k = 0; k < SCREENS && shown < mine.length; k++) {
        const end = screenEnd(mine, shown)
        shots.push(...await render(mine.slice(shown, end).join('\n\n') + '\n'))
        shown = end
      }
      const before: Record<string, number> = await readFile(log, 'utf8').then(JSON.parse).catch(() => ({}))
      const times: Record<string, number> = { ...before, [n]: (before[n] ?? 0) + 1 }
      await writeFile(log, JSON.stringify(times))
      const left = Array.from({ length: total }, (_, i) => i).filter((i) => !times[i + 1])
      return imagesReply([await image(n), ...shots], [
        `第 1 张图是原页第 ${n} 页，${shots.length ? `后面 ${shots.length} 张是稿子里对应的内容排出来的样子` : '稿子里没有找到对应的内容：可能是封面、目录这类不留的，也可能整页漏了，看原页定'}。`,
        guessed ? '这一页没有文字层，对应的段落是按篇幅估的，可能偏前或偏后；对不上时用 view_render 往前后找。' : '跨页的段落、图表会带上另一页的部分；段落归页是程序对出来的，个别可能归错，原页上有、这里没有的，先用 read 在 full.md 里找，确实没有才是漏了。',
        shown < mine.length ? `内容太多没排完，用 view_render 从「${headOf(mine[shown])}」接着看。` : '',
        mine.length ? `对应的源码（第 ${ranges(rows)} 段）：\n\n${mine.join('\n\n')}` : '',
        left.length ? `还没看过的页：${ranges(left)}` : `${total} 页都看过了。看过不止一次的有 ${Object.values(times).filter((k) => k > 1).length} 页。`
      ].filter(Boolean).join('\n\n'))
    }
  }
}
