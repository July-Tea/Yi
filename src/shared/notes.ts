import { citeBlock, citeLink } from './cite'
/** 笔记：每篇文档一份 Markdown，用户和 AI 都能写。AI 改哪里由一段原样写出的文字认：换掉它，或插在它所在那一段的后面、前面；都不给就追加到末尾。 */
export type NoteEdit = { type: 'append'; text: string } | /** 排版：整份从 from 变成 text */ { type: 'layout'; from: string; text: string } | { type: 'replace' | 'after' | 'before'; find: string; text: string }
/** AI 正在写的一段，和要写到哪里 */
export type NoteDraft = NoteEdit
/** 用户在笔记页说话时眼前的笔记；from、to 是选区，相等就是光标，没点进去过就没有 */
export interface NoteView { text: string; from?: number; to?: number }

/** 笔记的一个历史版本：谁写成这样的、从什么时候起 */
export interface NoteVersion { at: string; by: 'me' | 'ai'; text: string }

const ME_MS = 10 * 60_000
const AI_MS = 2 * 60_000
const MAX_VERSIONS = 100
const MAX_CHARS = 1_500_000
const WEEK_MS = 7 * 24 * 60 * 60_000

/** 越旧留得越稀：今天的全留，一周内每小时留最后一版，更早的每天留最后一版；最新一版总在。 */
export function thinVersions(list: NoteVersion[], now: number): NoteVersion[] {
  const today = new Date(now).toDateString()
  const slot = (v: NoteVersion) => {
    const at = new Date(v.at)
    const day = at.toDateString()
    return day === today ? null : now - at.getTime() < WEEK_MS ? `${day} ${at.getHours()}` : day
  }
  return list.filter((v, i) => {
    const own = slot(v)
    return own === null || i === list.length - 1 || slot(list[i + 1]) !== own
  })
}

/**
 * 笔记从 before 变成 next 时，历史该怎么记；返回 null 表示还算在最后一版里，不用落盘。
 * 最后一版的文字以「下一版开始前」的内容为准，所以连续打字时不必每次都写历史。
 */
export function nextVersions(list: NoteVersion[], before: string, next: string, by: NoteVersion['by'], now: number, fresh = false): NoteVersion[] | null {
  if (before === next) return null
  const last = list.at(-1)
  const same = last && !fresh && last.by === by && now - Date.parse(last.at) < (by === 'me' ? ME_MS : AI_MS)
  // 一下删掉大半：单独留一版，删错了能找回来
  if (same && next.trim().length >= before.trim().length / 2) return null
  const kept: NoteVersion[] = last ? [...list.slice(0, -1), { ...last, text: before }] : before.trim() ? [{ at: new Date(now).toISOString(), by: 'me', text: before }] : []
  const out = thinVersions([...kept.filter((v) => v.text.trim()), { at: new Date(now).toISOString(), by, text: next }], now).slice(-MAX_VERSIONS)
  let size = out.reduce((n, v) => n + v.text.length, 0)
  while (out.length > 2 && size > MAX_CHARS) size -= out.shift()!.text.length
  return out
}

/** 在光标所在那一段后面插一段；没有光标就放末尾。返回新的全文和插入处的末尾。 */
export function insertBlock(note: string, add: string, cursor?: number): { text: string; end: number } {
  const block = add.trim()
  const gap = cursor === undefined ? -1 : note.indexOf('\n\n', Math.min(cursor, note.length))
  const head = (gap < 0 ? note : note.slice(0, gap)).trimEnd()
  const tail = gap < 0 ? '' : note.slice(gap).trim()
  const start = head ? head + '\n\n' : ''
  return { text: start + block + '\n' + (tail ? '\n' + tail + '\n' : ''), end: start.length + block.length }
}

export interface NoteSection { title: string; level: number; from: number; /** 这一节自己的内容到哪：下一个标题之前 */ end: number }
/** 笔记里的各个标题；代码块里的 # 不算。 */
export function noteSections(note: string): NoteSection[] {
  const out: NoteSection[] = []
  let fence = ''
  let at = 0
  for (const line of note.split('\n')) {
    const mark = /^\s*(```|~~~)/.exec(line)?.[1]
    if (mark) fence = fence ? (mark === fence ? '' : fence) : mark
    const head = !fence && /^(#{1,6})\s+(.+?)\s*#*\s*$/.exec(line)
    if (head) {
      if (out.length) out.at(-1)!.end = at
      out.push({ title: head[2].replace(/[*_`]/g, ''), level: head[1].length, from: at, end: note.length })
    }
    at += line.length + 1
  }
  return out
}
/** 放在某一节的末尾。笔记可能刚改过：按标题找，重名的取原来第几个，没了就放笔记末尾。 */
export function insertUnder(note: string, add: string, title: string, nth = 0): { text: string; end: number } {
  const same = noteSections(note).filter((s) => s.title === title)
  const hit = same[nth] ?? same.at(-1)
  if (!hit) return insertBlock(note, add)
  const start = note.slice(0, hit.end).trimEnd() + '\n\n'
  const tail = note.slice(hit.end).trim()
  return { text: start + add.trim() + '\n' + (tail ? '\n' + tail + '\n' : ''), end: start.length + add.trim().length }
}
const CURSOR = '⟦光标⟧'
const OPEN = '⟦选中⟧'
const CLOSE = '⟦/选中⟧'
/** 模型抄原文时可能把位置记号一起抄来 */
const unmarked = (s: string) => s.replace(/⟦(?:光标|\/?选中)⟧/g, '')
const AROUND = 6000
/** 给模型看的笔记：光标、选区用记号标在原处；太长时只给那附近和各节标题。 */
export function describeNote({ text, from, to }: NoteView): string {
  if (!text.trim()) return '（笔记还是空的）'
  const at = from === undefined ? undefined : Math.min(from, text.length)
  const end = Math.min(to ?? at ?? text.length, text.length)
  const [a, b] = text.length <= AROUND * 2 ? [0, text.length] : [Math.max(0, (at ?? text.length) - AROUND), Math.min(text.length, end + AROUND)]
  const body = at === undefined ? text.slice(a, b)
    : end > at ? text.slice(a, at) + OPEN + text.slice(at, end) + CLOSE + text.slice(end, b)
    : text.slice(a, at) + CURSOR + text.slice(at, b)
  if (!a && b === text.length) return body.trimEnd()
  const heads = text.split('\n').filter((l) => /^#{1,6} /.test(l)).join('\n')
  return `${heads ? `各节标题：\n${heads}\n\n` : ''}笔记很长，下面只是${at === undefined ? '末尾' : '用户所在处附近'}的一截，其余用 read_notes 看：\n${a ? '……' : ''}${body}${b < text.length ? '……' : ''}`
}

/** 原样找；找不到再放宽空白和换行。 */
function locate(note: string, find: string): { from: number; to: number } | { error: string } {
  const want = unmarked(find).trim()
  if (!want) return { error: '要找的那段文字不能为空' }
  let hits: { from: number; to: number }[] = []
  for (let at = note.indexOf(want); at >= 0 && hits.length < 2; at = note.indexOf(want, at + 1)) hits.push({ from: at, to: at + want.length })
  if (!hits.length) {
    const loose = new RegExp(want.split(/\s+/).map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('\\s+'), 'g')
    hits = [...note.matchAll(loose)].map((m) => ({ from: m.index, to: m.index + m[0].length }))
  }
  if (!hits.length) return { error: '笔记里没有这段文字，请先用 read_notes 看原文，再原样摘抄' }
  return hits.length > 1 ? { error: '这段文字在笔记里不止一处，请连同前后多抄几个字' } : hits[0]
}

const LIST = /^\s*(?:[-*+]|\d+[.)])\s/
/** 这一处所在的整段：代码块、公式块算一段，标题和列表项各算一段。 */
function blockAt(note: string, from: number, to: number) {
  for (const m of note.matchAll(/^(```|~~~|\$\$)[^\n]*\n[\s\S]*?^\1[^\n]*$/gm)) if (m.index < to && m.index + m[0].length > from) return { from: m.index, to: m.index + m[0].length, list: false }
  const lineFrom = note.lastIndexOf('\n', from - 1) + 1
  const lineEnd = (at: number) => { const n = note.indexOf('\n', at); return n < 0 ? note.length : n }
  const first = note.slice(lineFrom, lineEnd(lineFrom))
  const list = LIST.test(first)
  if (list || /^#{1,6} /.test(first)) return { from: lineFrom, to: lineEnd(to), list }
  const up = note.lastIndexOf('\n\n', from)
  const down = note.indexOf('\n\n', to)
  let start = up < 0 ? 0 : up + 2
  while (start < lineFrom && /^#{1,6} /.test(note.slice(start))) start = lineEnd(start) + 1 // 紧挨着的标题不算进这一段
  return { from: start, to: down < 0 ? note.trimEnd().length : down, list }
}

/** 一处改动落在笔记的哪里。改不成（找不到那段文字，或不止一处）时返回原因。 */
export function placeEdit(note: string, edit: NoteEdit): { from: number; to: number; insert: string } | { error: string } {
  if (edit.type === 'layout') {
    const { from: was, text } = edit
    let from = 0
    while (from < was.length && from < text.length && was[from] === text[from]) from++
    let end = 0
    while (end < was.length - from && end < text.length - from && was[was.length - 1 - end] === text[text.length - 1 - end]) end++
    const insert = text.slice(from, text.length - end)
    if (note === was) return { from, to: was.length - end, insert }
    // 用户同时改了别处：连着前后几个字去找，恰好一处才动
    const lead = was.slice(Math.max(0, from - 40), from)
    const span = lead + was.slice(from, was.length - end) + was.slice(was.length - end, was.length - end + 40)
    const at = span ? note.indexOf(span) : -1
    return at < 0 || note.indexOf(span, at + 1) >= 0 ? { error: '这里刚被改过' } : { from: at + lead.length, to: at + lead.length + (was.length - end - from), insert }
  }
  const add = unmarked(edit.text).trim()
  if (edit.type !== 'replace' && !add) return { error: '要写的内容是空的' }
  if (edit.type === 'append') { const end = note.trimEnd().length; return { from: end, to: note.length, insert: (end ? '\n\n' : '') + add + '\n' } }
  const hit = locate(note, edit.find)
  if ('error' in hit) return hit
  if (edit.type === 'replace') {
    // 整段删掉时，连它后面的空行一起
    const whole = !add && (hit.from === 0 || note.slice(0, hit.from).endsWith('\n\n')) && note.startsWith('\n\n', hit.to)
    return { from: hit.from, to: hit.to + (whole ? 2 : 0), insert: add }
  }
  const block = blockAt(note, hit.from, hit.to)
  const gap = block.list && LIST.test(add) ? '\n' : '\n\n' // 列表里加一条，不隔开
  if (edit.type === 'before') return { from: block.from, to: block.from, insert: add + gap }
  const rest = note.slice(block.to)
  const close = !rest.trim() ? (rest ? '' : '\n') : gap === '\n\n' && !rest.startsWith('\n\n') ? '\n' : ''
  return { from: block.to, to: block.to, insert: gap + add + close }
}
export function editNote(note: string, edit: NoteEdit): { text: string } | { error: string } {
  const p = placeEdit(note, edit)
  return 'error' in p ? p : { text: note.slice(0, p.from) + p.insert + note.slice(p.to) }
}
/** write_notes 的参数（可能还没收全）→ 一处改动。 */
export function noteEditOf(args: { text?: unknown; find?: unknown; after?: unknown; before?: unknown }): NoteEdit {
  const get = (v: unknown) => (typeof v === 'string' ? v.trim() : '')
  const text = get(args.text)
  for (const [type, find] of [['replace', get(args.find)], ['after', get(args.after)], ['before', get(args.before)]] as const) if (find) return { type, find, text }
  return { type: 'append', text }
}

/** 笔记里指回原文的链接：`[原文](#mark-<批注 id>)`，在别的软件里只是个普通锚点。 */
export const markLink = (id: string) => `#mark-${id}`
export const quoteNote = (quote: string, id: string, label = '原文') => citeBlock(label, markLink(id), quote)
/** 自己的话在前，原文收成末尾的出处；没写就只有原文。最后一行接不了字的（表格、公式、标题），原文另起一段。 */
export const noteWith = (mine: string, quote: string, id: string, label = '原文') => {
  const said = mine.trim()
  if (!said) return quoteNote(quote, id, label)
  return /^\s*(?:\||```|~~~|\$\$|<|#{1,6}\s)/.test(said.slice(said.lastIndexOf('\n') + 1)) ? `${said}\n\n${quoteNote(quote, id, label)}` : `${said} ${citeLink(label, markLink(id), quote)}`
}
/** 就地问过的，整理成笔记 */
export const noteOfTurns = (turns: { q: string; a: string }[], quote: string, id: string, label?: string) => [quoteNote(quote, id, label), ...turns.map((t) => `**${t.q.trim().replace(/\s*\n\s*/g, ' ')}**\n\n${t.a.trim()}`)].join('\n\n')

/** 在光标处放进单独的一块（图、表格、公式）：光标在空行就放这一行，在一段里就放这段后面。只动插入的那一处。start、end 是这一块放好后的位置。 */
export function placeBlock(note: string, add: string, at: number): { from: number; to: number; insert: string; start: number; end: number } {
  const lineEnd = (i: number) => { const n = note.indexOf('\n', i); return n < 0 ? note.length : n }
  let from = note.lastIndexOf('\n', at - 1) + 1
  if (at === 0) from = 0
  let to = lineEnd(from)
  if (note.slice(from, to).trim()) {
    while (to < note.length && note.slice(to + 1, lineEnd(to + 1)).trim()) to = lineEnd(to + 1)
    from = to
  }
  const lead = note.slice(0, from).trim() ? '\n'.repeat(Math.max(0, 2 - /\n*$/.exec(note.slice(0, from))![0].length)) : ''
  const tail = note.slice(to).trim() ? '\n'.repeat(Math.max(0, 2 - /^\n*/.exec(note.slice(to))![0].length)) : to === note.length ? '\n' : ''
  const start = from + lead.length
  return { from, to, insert: lead + add.trim() + tail, start, end: start + add.trim().length }
}

/** 独占几行的公式：$$ 自己一行开头、自己一行结尾。代码块里的不算，没写完（没有结尾）的也不算。 */
export function mathBlocks(note: string): { from: number; to: number }[] {
  if (!note.includes('$$')) return []
  const out: { from: number; to: number }[] = []
  let fence = ''
  let open = -1
  let at = 0
  for (const line of note.split('\n')) {
    const mark = open < 0 && /^\s*(`{3,}|~{3,})/.exec(line)?.[1]
    if (mark) { if (!fence) fence = mark; else if (mark[0] === fence[0] && mark.length >= fence.length) fence = '' }
    else if (!fence) {
      if (open >= 0) { if (/^ {0,3}\$\$\s*$/.test(line)) { out.push({ from: open, to: at + line.length }); open = -1 } }
      else if (/^ {0,3}\$\$[^$]*$/.test(line)) open = at
    }
    at += line.length + 1
  }
  return out
}

/** 贴进来的是单独一行图片路径：写成图片。 */
export const imageLines = (text: string): string => text.replace(/^[ \t]*<?(assets\/[^\n<>()]+\.(?:png|jpe?g|webp|gif|bmp|svg))>?[ \t]*$/gim, (_all, path: string) => `![](${path.trim().replace(/ /g, '%20')})`)

/** 笔记的一处改动，只记变了的几个字和前后文；之后别处又改过也找得回来 */
export interface NotePatch { at: number; lead: string; was: string; now: string; tail: string }
const NEARBY = 40
const TOUCHING = 12
export function patchOf(before: string, after: string): NotePatch {
  const short = Math.min(before.length, after.length)
  let at = 0
  while (at < short && before[at] === after[at]) at++
  let end = 0
  while (end < short - at && before[before.length - 1 - end] === after[after.length - 1 - end]) end++
  return { at, lead: after.slice(Math.max(0, at - NEARBY), at), was: before.slice(at, before.length - end), now: after.slice(at, after.length - end), tail: after.slice(after.length - end, after.length - end + NEARBY) }
}
/** 这处改动现在在笔记的哪里；undone 是撤销以后。那几个字又被改过、删掉了就是 null */
export function findPatch(note: string, patch: NotePatch, undone = false): { from: number; to: number } | null {
  const { at, lead, tail } = patch
  const mine = undone ? patch.was : patch.now
  // 后面又接着写了、前面改过一点：只对得上一边也算，两边都没有才放弃
  for (const [a, b] of [[lead, tail], [lead, ''], ['', tail]]) {
    if (!(a && b) && (a + mine + b).trim().length < 6 && note !== a + mine + b) continue // 剩下的太短，认错地方不如不认
    const want = a + mine + b
    let best = -1
    for (let i = note.indexOf(want); i >= 0; i = want ? note.indexOf(want, i + 1) : -1) if (best < 0 || Math.abs(i + a.length - at) < Math.abs(best + a.length - at)) best = i
    if (best >= 0) return { from: best + a.length, to: best + a.length + mine.length }
  }
  // 紧挨着的几处一起改过，前后文也变了：只看贴身的几个字，或这一处自己；笔记里得只有一个地方对得上
  for (const size of [TOUCHING, 8]) {
    const [near, next] = [lead.slice(-size), tail.slice(0, size)]
    for (const [a, b] of [[near, next], [near, ''], ['', next], ['', '']]) {
      const want = a + mine + b
      if (want.trim().length < 6 || (!a && !b && mine.trim().length < TOUCHING)) continue
      const i = note.indexOf(want)
      if (i >= 0 && note.indexOf(want, i + 1) < 0) return { from: i + a.length, to: i + a.length + mine.length }
    }
  }
  return null
}
/** 撤销这处改动，或者 undone 时恢复它 */
export function flipPatch(note: string, patch: NotePatch, undone = false): string | null {
  const spot = findPatch(note, patch, undone)
  return spot && note.slice(0, spot.from) + (undone ? patch.now : patch.was) + note.slice(spot.to)
}
/** 改动落在哪个标题下面 */
export function headingAt(note: string, patch: NotePatch): string | undefined {
  const at = patch.at + /^\s*/.exec(patch.now)![0].length
  const [here] = noteSections(note).filter((s) => s.from <= at).slice(-1)
  return here && !(here.level === 1 && !note.slice(0, here.from).trim()) ? here.title : undefined // 开头的大标题是整份笔记的名字，说了等于没说
}
/** 改动落在哪一大节里：包着它的最外层标题，开头的大标题不算 */
export function sectionAt(note: string, patch: NotePatch): string | undefined {
  const at = patch.at + /^\s*/.exec(patch.now)![0].length
  const open: NoteSection[] = []
  for (const s of noteSections(note)) {
    if (s.from > at) break
    if (s.level === 1 && !note.slice(0, s.from).trim()) continue
    while (open.length && open.at(-1)!.level >= s.level) open.pop()
    open.push(s)
  }
  return open[0]?.title
}
