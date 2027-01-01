/**
 * 对话 Agent 写网页的工具：像写代码一样写源码、改几处、看真实效果，满意了再放进笔记。长什么样全由它定。
 * 依赖都从外面传入，不碰 Electron，方便测试。
 */
import { createHash } from 'node:crypto'
import { embedLink, embedName, embedOf, isEmbedPath } from '@shared/embed'
import { editNote, noteEditOf, type NoteEdit } from '@shared/notes'
import type { AgentTool } from './run'

const text = (t: string) => ({ content: [{ type: 'text' as const, text: t }], details: {} })
const str = (v: unknown) => (typeof v === 'string' ? v : '').trim()
const list = (v: unknown): unknown[] => { if (typeof v === 'string') { try { const p = JSON.parse(v); return Array.isArray(p) ? p : [] } catch { return [] } } return Array.isArray(v) ? v : [] }

/** 没放进笔记的草稿。from：从笔记里哪一份改起的 */
export interface HtmlDraft { html: string; from?: string }
export interface HtmlDeps {
  notes(): Promise<string>
  editNotes(edit: NoteEdit): Promise<void>
  changeNotes(change: (text: string) => string): Promise<void>
  addHtml(title: string, html: string): Promise<string>
  readHtml(path: string): Promise<string>
  draft(name: string): Promise<HtmlDraft | null>
  saveDraft(name: string, draft: HtmlDraft | null): Promise<void>
  check(html: string, act?: string): Promise<{ broken: string[]; flaws: string[]; shots: { name: string; height: number; image: string }[] }>
}

const linkTo = (note: string, path: string) => note.split('\n').map((l) => ({ line: l.trim(), link: embedOf(l) })).find((l) => l.link?.path === path)

export function htmlTools(d: HtmlDeps): AgentTool[] {
  /** 看过的结果：源码没变就不用再排一遍 */
  const checked = new Map<string, { broken: string[]; flaws: string[] }>()
  const keyOf = (html: string) => createHash('sha1').update(html).digest('hex')
  const keyName = (v: unknown) => { const s = str(v).replace(/^\.\//, ''); if (!s) throw new Error('要写 name'); return s }
  /** name 可以是草稿的名字，也可以是笔记里那份的路径 */
  const load = async (v: unknown): Promise<{ name: string; draft: HtmlDraft }> => {
    const given = keyName(v)
    const placed = isEmbedPath(given)
    const name = embedName(placed ? given.slice(given.indexOf('/') + 1, -5) : given)
    const draft = await d.draft(name)
    if (draft && (!placed || draft.from === given)) return { name, draft }
    if (!placed) throw new Error(`没有叫「${given}」的草稿。新的用 write_html 写；笔记里已有的用链接里的路径，如 html/学习率-1.html`)
    return { name, draft: { html: await d.readHtml(given).catch(() => { throw new Error(`找不到 ${given}`) }), from: given } }
  }
  const lines = (r: { broken: string[]; flaws: string[] }) => [...(r.broken.length ? ['坏了，必须修：', ...r.broken.map((b) => '- ' + b)] : []), ...(r.flaws.length ? ['看着不对，逐条核对：', ...r.flaws.map((f) => '- ' + f)] : [])].join('\n')
  const name = { type: 'string', description: '草稿的名字；改笔记里已有的，写链接里的路径，如 html/学习率-1.html' }
  return [
    {
      name: 'write_html', label: '写网页', executionMode: 'sequential',
      description: `写一份网页草稿，之后放进笔记里就地显示。内容、形式、结构、配色全由你定：图解、动画推导、可操作的模拟、数据图、对照、时间线、自测……按这段内容最好懂的方式来，不套模板。写一段 HTML 或整页都行，<style>、<script>、SVG、canvas 随便用。写完用 preview_html 看效果，改到满意再 place_html。
环境：
- 宽度跟着笔记栏（约 300 到 900px，会变），高度由内容撑开，不用 vh、不在里面竖着滚。背景透明，和笔记正文接在一起，不必再套外框、不重复标题。
- 明暗两种模式都会用到，随时会切换。现成的变量会自动换：--bg --fg --muted --line --card --soft --accent --good --warn --bad，数据系列 --c1…--c6，字体 --font（笔记正文）--ui（控件和图上的字）--mono，正文字号 --size。自己配色时用 light-dark(亮, 暗) 给两套。canvas 画的东西在 window 的 yi:theme 事件里重画，颜色用 getComputedStyle 取。
- 常见标签已有和笔记一致的基本样式，你写的任何样式都能盖过它。
- 不能联网。自带的库写 <script src="lib/d3.js"></script>（D3 7）、<script src="lib/katex.js"></script>（KaTeX，正文里的 $…$、$$…$$ 自动排好，脚本里用 katex.render）。这篇论文的图直接用 <img src="assets/…">。
- 不能存 localStorage；表单控件填的值会自动记住。
做好它：
- 一打开就有内容，不用先点什么。能操作的马上有反应，说清现在看到的是什么；能用键盘，有 <label>。动画要能停，不要没完没了地动。
- 层次靠字号、留白、对齐，少用框和阴影；图上的字不小于 11px，窄栏时重排而不是整张缩小（SVG 按实际宽度画，别只靠 viewBox 缩）。
- 数字、说法来自论文，不编；推算的、示意的在网页里注明。`,
      parameters: { type: 'object', properties: { name: { type: 'string', description: '短名字，之后靠它指这份草稿' }, html: { type: 'string' } }, required: ['name', 'html'] },
      execute: async (_id, params) => {
        const p = params as Record<string, unknown>
        const html = str(p.html)
        if (!html) throw new Error('html 是空的')
        const given = keyName(p.name)
        const key = embedName(isEmbedPath(given) ? given.slice(given.indexOf('/') + 1, -5) : given)
        const from = isEmbedPath(given) ? given : (await d.draft(key))?.from
        await d.saveDraft(key, { html, ...(from && { from }) })
        return text(`草稿「${key}」写好了。用 preview_html 看效果。`)
      }
    },
    {
      name: 'edit_html', label: '改网页', executionMode: 'sequential',
      description: '改网页的几处：find 从源码原样摘抄、只出现一次。改笔记里已有的也用它，改的是一份草稿，place_html 以后才换上去。',
      parameters: { type: 'object', properties: { name, edits: { type: 'array', items: { type: 'object', properties: { find: { type: 'string' }, replace: { type: 'string' } }, required: ['find', 'replace'] } } }, required: ['name', 'edits'] },
      execute: async (_id, params) => {
        const p = params as Record<string, unknown>
        const { name: key, draft } = await load(p.name)
        let next = draft.html
        for (const e of list(p.edits) as { find?: unknown; replace?: unknown }[]) {
          const find = typeof e?.find === 'string' ? e.find : ''
          const n = find ? next.split(find).length - 1 : 0
          if (n !== 1) throw new Error(n ? `「${find.slice(0, 40)}」不止一处，请多抄几个字` : `源码里没有「${find.slice(0, 40)}」`)
          next = next.replace(find, () => String(e.replace ?? ''))
        }
        if (next === draft.html) throw new Error('没有要改的内容')
        await d.saveDraft(key, { ...draft, html: next })
        return text(`草稿「${key}」改好了。用 preview_html 看效果。`)
      }
    },
    {
      name: 'read_html', label: '看网页源码',
      description: '读一份网页的源码：草稿，或笔记里已有的。',
      parameters: { type: 'object', properties: { name }, required: ['name'] },
      execute: async (_id, params) => text((await load((params as { name?: unknown }).name)).draft.html)
    },
    {
      name: 'preview_html', label: '看网页效果',
      description: '把网页真的排出来：返回亮色、暗色各自在宽栏（680px）和窄栏（320px）里的截图，和自动查出的报错、溢出、看不清的字。要亲眼看截图：排版匀不匀、重点清不清楚、两种颜色都好不好看，不满意就改了再看。act 是拍之前在网页里跑的脚本，用来看操作以后的样子，如 document.querySelector("#next").click()。',
      parameters: { type: 'object', properties: { name, act: { type: 'string' } }, required: ['name'] },
      execute: async (_id, params) => {
        const p = params as Record<string, unknown>
        const { draft } = await load(p.name)
        const r = await d.check(draft.html, str(p.act) || undefined)
        if (!str(p.act)) checked.set(keyOf(draft.html), { broken: r.broken, flaws: r.flaws })
        return { content: [
          { type: 'text' as const, text: lines(r) || '没有查出问题。再看看截图：排版和重点是不是你想要的。' },
          ...r.shots.flatMap((s) => [{ type: 'text' as const, text: `${s.name}，高 ${s.height}px` }, { type: 'image' as const, data: s.image, mimeType: 'image/jpeg' }])
        ], details: {} }
      }
    },
    {
      name: 'place_html', label: '把网页放进笔记', executionMode: 'sequential',
      description: '把草稿放进笔记。before、after 最多填一个，写笔记里那一段的原文，都不填就放末尾。从笔记里已有的改来的，不填位置就原地换上。查出的问题都要先修；确认是误报时，在 ignore 里写明理由。',
      parameters: { type: 'object', properties: { name, title: { type: 'string', description: '短标题，也是笔记里的链接文字' }, after: { type: 'string', description: '放在笔记里这段文字所在的段落后面，原样摘抄' }, before: { type: 'string', description: '放在这段前面' }, ignore: { type: 'string' } }, required: ['name'] },
      execute: async (_id, params) => {
        const p = params as Record<string, unknown>
        const { name: key, draft } = await load(p.name)
        const r = checked.get(keyOf(draft.html)) ?? await d.check(draft.html)
        if (r.broken.length || (r.flaws.length && !str(p.ignore))) throw new Error('还没放进笔记。\n' + lines(r))
        const old = draft.from ? linkTo(await d.notes(), draft.from) : undefined
        const title = str(p.title) || old?.link?.title || key
        const where = str(p.after) || str(p.before)
        // 位置写错了要在存文件之前就说
        const edit = noteEditOf({ after: p.after, before: p.before, text: '-' })
        const spot = where ? editNote(await d.notes(), edit) : undefined
        if (spot && 'error' in spot) throw new Error(spot.error)
        const path = await d.addHtml(title, draft.html)
        const link = embedLink(title, path)
        if (old && !where) await d.changeNotes((now) => now.split('\n').map((l) => (l.trim() === old.line ? l.replace(old.line, () => link) : l)).join('\n'))
        else await d.editNotes({ ...edit, text: link })
        await d.saveDraft(key, null)
        return text(`已放进笔记：${path}`)
      }
    }
  ]
}
