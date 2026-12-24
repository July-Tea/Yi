/** 看图的工具：原页上的表格、稿子排出来的样子。都只看不改。 */
import { readFileSync, writeFileSync } from 'node:fs'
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
  /** 这份稿子只占这几页（分段用）；不给就是全文 */
  pages?: number[]
  /** 要看完的是哪几页，用来报还剩多少；不给就是 pages */
  focus?: number[]
  /** 这一步还能不能再看一页：一口气打开十几页会看漏 */
  room?(): boolean
  /** 打开之前先改稿子；给了就能把「改」和「看」合成一步 */
  edit?(edits: unknown): Promise<unknown>
  /** 看到第几页了，给界面 */
  onLook?(n: number, seen: number, total: number): void
  image(n: number): Promise<string>
  render: Render
}

/** 这份工作副本已经对照过哪几页 */
export const pagesSeen = (file: string): number[] => {
  try { return Object.keys(JSON.parse(readFileSync(join(dirname(file), 'pages.json'), 'utf8'))).map(Number) } catch { return [] }
}

/** 停下时正在看的那一页：可能看到了问题还没来得及改，退回没看过，接手的人重看。是哪一页落盘记着，退出重开后也认得 */
export function unsee(file: string) {
  const log = join(dirname(file), 'pages.json')
  try { const n = readFileSync(join(dirname(file), 'page.txt'), 'utf8'); const { [n]: _, ...rest } = JSON.parse(readFileSync(log, 'utf8')) as Record<string, number>; writeFileSync(log, JSON.stringify(rest)) } catch { /* 还没记过 */ }
}

/** 终审逐页用的：原页、这一页的内容排出来的样子、源码，一次都给它。 */
export function comparePageTool(file: string, { texts, image, render, pages = texts.map((_, i) => i + 1), focus = pages, onLook, edit, room }: ComparePages): AgentTool {
  const span = ranges(pages.map((n) => n - 1))
  // 看过哪些页记在工作副本旁边：断开后接着做、对话压缩之后都还知道看到哪了
  const log = join(dirname(file), 'pages.json')
  return {
    name: 'compare_page',
    label: '逐页对照',
    description: `对照 PDF 的某一页（${pages.length === texts.length ? `1–${texts.length}` : `你这份在第 ${span} 页`}）：先给原页截图，再给稿子里对应的内容排出来的样子和源码。改过之后再调用一次同一页，看到的就是改后的样子。看不清用 zoom_page 放大。${edit ? '要改的写进 edits（和 edit 工具一样，每处给 oldText、newText），会先改好再打开第 n 页，不用另外调用 edit。' : ''}`,
    parameters: { type: 'object', properties: { n: { type: 'integer' }, ...(edit ? { edits: { type: 'array', items: { type: 'object', properties: { oldText: { type: 'string' }, newText: { type: 'string' } }, required: ['oldText', 'newText'] } } } : {}) }, required: ['n'] },
    execute: async (_id, params) => {
      const n = Number((params as { n?: unknown }).n)
      if (!pages.includes(n)) throw new Error(pages.length === texts.length ? `页码应在 1–${texts.length}` : `你这份稿子在第 ${span} 页；别的页用 view_page 看`)
      if (room && !room()) throw new Error('一步最多看 2 页，这一页没有打开。先看完手上的，下一步再开它。')
      let edits = (params as { edits?: unknown }).edits
      if (typeof edits === 'string') try { edits = JSON.parse(edits) } catch { /* 下面会报 */ }
      const changed = !edit || !edits || (Array.isArray(edits) && !edits.length) ? '' : await edit(edits).then(() => '改动已写进稿子，下面是改后的样子。', (e) => `改动没写进去，稿子没变：${e instanceof Error ? e.message : e}`)
      const markdown = await readFile(file, 'utf8')
      const blocks = splitParagraphs(markdown)
      const { rows, guessed } = matchPages(markdown, pages.map((p) => texts[p - 1]))[pages.indexOf(n)]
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
      await writeFile(join(dirname(file), 'page.txt'), String(n))
      await writeFile(log, JSON.stringify(times))
      const left = focus.filter((p) => !times[p]).map((p) => p - 1)
      onLook?.(n, focus.length - left.length, focus.length)
      return imagesReply([await image(n), ...shots], [
        changed,
        `第 1 张图是原页第 ${n} 页，${shots.length ? `后面 ${shots.length} 张是稿子里对应的内容排出来的样子` : '稿子里没有找到对应的内容：可能是封面、目录这类不留的，也可能整页漏了，看原页定'}。`,
        guessed ? '这一页没法按文字精确对上，段落是按前后位置估的，前后各多带了一些：有别的页的内容是正常的，不是错；一段都对不上，可能是封面、目录这类不留的，也可能整页漏了，看原页定。还缺的用 view_render 往前后找。' : '跨页的段落、图表会带上另一页的部分；段落归页是程序对出来的，个别可能归错，原页上有、这里没有的，先用 read 在文件里找，确实没有才是漏了。' + (pages.length < texts.length ? '这一页开头或结尾的内容也可能归前后那一部分管，不算漏。' : '') + '',
        shown < mine.length ? `内容太多没排完，用 view_render 从「${headOf(mine[shown])}」接着看。` : '',
        mine.length ? `对应的源码（第 ${ranges(rows)} 段）：\n\n${mine.join('\n\n')}` : '',
        left.length ? `还没看过的页：${ranges(left)}` : (focus.length ? `要看的 ${focus.length} 页都看过了。` : '')
      ].filter(Boolean).join('\n\n'))
    }
  }
}
