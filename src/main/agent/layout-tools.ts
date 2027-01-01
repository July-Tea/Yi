/** 排版面的工具：模型只说哪几段并排、各占多宽，标记由程序写进工作副本，写不坏正文。 */
import { embedOf } from '@shared/embed'
import { readFile, writeFile } from 'node:fs/promises'
import { withFileMutationQueue } from 'pi-tools/file-mutation-queue.js'
import { captionOf } from '@shared/captions'
import { MAX_COLUMNS, arrange, dissolve, groupAt, imageWidth, isImage, markerOf, setImageWidth, wholeOf } from '@shared/columns'
import { splitParagraphs } from '@shared/paragraphs'
import { joinBlocks } from '@shared/rows'
import type { AgentTool } from './run'

const text = (t: string) => ({ content: [{ type: 'text' as const, text: t }], details: {} })
const squash = (s: string) => s.normalize('NFKC').replace(/<!--[\s\S]*?-->/g, ' ').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '')
const pathOf = (block: string) => /!\[[^\]]*\]\(([^)\s]+)/.exec(block)?.[1] ?? ''

/** 按图片路径或开头几个字找一段；找不到、不唯一时把话说清楚，让模型改了再来。 */
export function findBlock(blocks: string[], ref: string): number {
  const name = (/\(([^)\s]+)\)/.exec(ref)?.[1] ?? ref).trim().replace(/^\.\//, '')
  if (/\.(?:png|jpe?g|gif|webp|svg|bmp|tiff?)$/i.test(name)) {
    const base = name.split('/').at(-1)!
    const hit = blocks.findIndex((b) => isImage(b) && pathOf(b) === name)
    const any = hit >= 0 ? hit : blocks.findIndex((b) => isImage(b) && pathOf(b).split('/').at(-1) === base)
    if (any < 0) throw new Error(`稿子里没有单独成段的图片 ${name}`)
    return any
  }
  // 笔记里的网页：用链接的路径说
  if (/^(?:html|widgets)\/.+\.html$/i.test(name)) { const at = blocks.findIndex((b) => embedOf(b)?.path === name); if (at >= 0) return at }
  const want = squash(ref)
  const same = want ? blocks.flatMap((b, i) => (!markerOf(b) && squash(b) === want ? [i] : [])) : []
  if (same.length === 1) return same[0] // 整段就这几个字
  if (want.length < 2) throw new Error('每一栏填图片路径，或那一段开头的几个字')
  const list = blocks.map((b) => (markerOf(b) ? '' : squash(b)))
  let hits = list.flatMap((b, i) => (b.startsWith(want) ? [i] : []))
  if (!hits.length && want.length >= 8) hits = list.flatMap((b, i) => (b.includes(want) ? [i] : []))
  // 没抄行首的 #、-、>
  if (!hits.length) hits = blocks.flatMap((b, i) => (!markerOf(b) && squash(b.replace(/^\s*(?:#{1,6}|[-*+>]|\d{1,9}[.)])\s+/, '')).startsWith(want) ? [i] : []))
  // 「Table 1」既是题注又是正文里的一句：说的是那张表
  if (hits.length > 1) { const own = hits.filter((i) => blocks[i].startsWith('>') || captionOf(blocks[i]) || /^\s*(?:\||<table\b)/i.test(blocks[i])); if (own.length === 1) hits = own }
  if (!hits.length) throw new Error(`没找到以「${ref.slice(0, 40)}」开头的段落，请从稿子原样摘抄开头几个字`)
  if (hits.length > 1) throw new Error(`有 ${hits.length} 段都以「${ref.slice(0, 40)}」开头，请多抄几个字`)
  return hits[0]
}

/** 把模型给的各栏排成一组。 */
export function arrangeBlocks(blocks: string[], columns: unknown, widths?: unknown, valign?: unknown, headings = false): string[] {
  // 有的模型把参数写成字符串
  const parse = (v: unknown) => { if (typeof v !== 'string') return v; try { return JSON.parse(v) as unknown } catch { return v } }
  const cols = parse(columns)
  if (!Array.isArray(cols)) throw new Error('columns 要是一个数组，每一项是一栏')
  if (cols.length < 2 || cols.length > MAX_COLUMNS) throw new Error(`一行要有 2 到 ${MAX_COLUMNS} 栏；更多的图分成几行，每行调用一次`)
  const named = cols.map((c) => (Array.isArray(c) ? c : [c]).map((ref) => findBlock(blocks, String(ref ?? ''))))
  const flat = named.flat()
  if (new Set(flat).size !== flat.length) throw new Error('同一段不能放进两栏')
  if (!headings && flat.some((i) => /^#{1,6}\s/.test(blocks[i]))) throw new Error('标题不能放进栏里')
  const taken = new Set<number>()
  const sets = named.map((c) => c.flatMap((i) => wholeOf(blocks, i).filter((k) => k === i || !flat.includes(k)).filter((k) => !taken.has(k) && !!taken.add(k))))
  if (sets.some((c) => !c.length)) throw new Error('有两栏指的是同一个图或表')
  // 隔得远的不放到一起：中间的正文会被越过去
  const all = sets.flat()
  const between = blocks.slice(Math.min(...all), Math.max(...all)).filter((b, k) => !all.includes(k + Math.min(...all)) && !markerOf(b))
  if (between.some((b) => /^#{1,6}\s/.test(b)) || between.length > 6) throw new Error('这几段在稿子里隔得太远。先用 edit 把它们挪到一起，再排')
  const w = parse(widths)
  const ratio = Array.isArray(w) ? w.map(Number) : undefined
  if (ratio && (ratio.length !== sets.length || ratio.some((n) => !(n > 0)))) throw new Error('widths 要和栏数一样多，都大于 0')
  return arrange(blocks, sets, ratio, valign === 'middle' || valign === 'bottom' ? valign : undefined)
}

/** 按段改一份文字：fn 拿到各段，给出改好的各段和一句话 */
export type Change = (fn: (blocks: string[]) => { next: string[]; said: string }) => Promise<ReturnType<typeof text>>
/** file 是这个 Agent 唯一能改的那份工作副本。 */
export const changeFile = (file: string): Change => (fn) => withFileMutationQueue(file, async () => {
    const before = splitParagraphs(await readFile(file, 'utf8'))
    const { next, said } = fn(before)
    if (next.length === before.length && next.every((b, i) => b === before[i])) return text('已经是这样了，没有改动。')
    await writeFile(file, joinBlocks(next), 'utf8')
    return text(said)
  })
/** to 是哪一份：工作副本的路径，或笔记（suffix 加在工具名后面）。 */
export function layoutTools(to: string | Change, suffix = '', headings = false): AgentTool[] {
  const change = typeof to === 'string' ? changeFile(to) : to
  return [
    {
      name: 'arrange' + suffix,
      label: '并排',
      description: `把几段内容左右并排成一行：图和图、图和表、文字和图都可以。columns 从左到右每项是一栏，只填用户要并排的那几样：图片填路径，如 assets/a.png；表格填它题注的开头，如 Table 3. Results（没有题注就填表头第一行）；文字填那一段的开头一句。例：两张表并排写 ["Table 3. Results", "Table 4. Tests"]。一栏要上下放几段时，那一项写成数组。widths 是各栏宽度比例，如 [2, 1]，不填就等宽。图和表自己的题注、注释会自动跟着走；几张图共用的图注不用填，会留在整行下面。一行 2–${MAX_COLUMNS} 栏，更多的图分几行，每行调用一次。已经并排的再调用一次就是重排。不要用 edit 手写 <!-- columns --> 标记。`,
      parameters: { type: 'object', properties: { columns: { type: 'array', items: { anyOf: [{ type: 'string' }, { type: 'array', items: { type: 'string' } }] } }, widths: { type: 'array', items: { type: 'number' } }, valign: { type: 'string', enum: ['top', 'middle', 'bottom'], description: '各栏高矮不一时怎么对齐，不填是顶端' } }, required: ['columns'] },
      executionMode: 'sequential',
      execute: async (_id, params) => {
        const p = params as { columns?: unknown; widths?: unknown; valign?: unknown }
        return change((blocks) => ({ next: arrangeBlocks(blocks, p.columns, p.widths, p.valign, headings), said: '已并排。' }))
      }
    },
    {
      name: 'unarrange' + suffix,
      label: '取消并排',
      description: '取消一组并排，恢复成上下排。block 填组里任意一段：图片路径，或那一段开头的几个字。',
      parameters: { type: 'object', properties: { block: { type: 'string' } }, required: ['block'] },
      executionMode: 'sequential',
      execute: async (_id, params) => change((blocks) => {
        const i = findBlock(blocks, String((params as { block?: unknown }).block ?? ''))
        if (!groupAt(blocks, i)) throw new Error('这一段没有和别的并排')
        return { next: dissolve(blocks, i), said: '已恢复成上下排。' }
      })
    },
    {
      name: 'set_image_width' + suffix,
      label: '调图片大小',
      description: '调图片在版面上显示多宽，不改图片文件。width 是占页面宽度（并排时是所在那一栏）的百分比，10–100；填 0 恢复默认大小。',
      parameters: { type: 'object', properties: { image: { type: 'string', description: '图片路径' }, width: { type: 'number' } }, required: ['image', 'width'] },
      executionMode: 'sequential',
      execute: async (_id, params) => change((blocks) => {
        const p = params as { image?: unknown; width?: unknown }
        const i = findBlock(blocks, String(p.image ?? ''))
        if (!isImage(blocks[i])) throw new Error('这一段不是图片')
        const width = Number(p.width)
        if (!Number.isFinite(width) || width < 0 || width > 100) throw new Error('width 是 10 到 100 之间的百分比，0 恢复默认')
        const next = blocks.map((b, k) => (k === i ? setImageWidth(b, width ? Math.max(10, width) : null)! : b))
        return { next, said: width ? `已设为 ${imageWidth(next[i])}%。` : '已恢复默认大小。' }
      })
    }
  ]
}
