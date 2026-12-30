/** 原文/译文按段落配对与译文校验（纯函数，不依赖 Electron）。 */
import { createHash } from 'node:crypto'
import type { PairRow } from '@shared/types'
import { followCaption, stripCaption } from '@shared/captions'
import { copyNoteMarks } from '@shared/footnotes'
import { markerOf, stripSize } from '@shared/columns'
import { copyLayout, stripLayout } from '@shared/table-layout'
import { splitParagraphs } from '@shared/paragraphs'

export interface Entry {
  hash: string
  text: string
  manual?: boolean
  /** 重试后仍保留英文、被接受的短段落（参考文献条目、人名等） */
  kept?: boolean
}
export interface PairRecord {
  language: string
  model: string
  /** 需要翻译的段落总数（不含代码/公式/图片） */
  total?: number
  entries: (Entry | null)[]
}

/** 版式注释不算内容：改了合并方式、题注的对齐，译文照样有效。 */
export const hashOf = (text: string) => createHash('sha256').update(stripCaption(stripLayout(text))).digest('hex').slice(0, 16)

/** 一段是什么、怎么排，只由原文定：表格的版式、题注、脚注的记号都照原文，模型写走样了也不影响显示和切页时的位置。 */
export const copyMarks = (from: string, to: string) => copyNoteMarks(from, followCaption(from, from.includes('|') ? copyLayout(from, to) : to))

/** 译文文件与配对记录的文件名：<原文名去掉 _cleaned>_translated.md / .yi.json */
export function pairFiles(sourceFile: string) {
  const base = sourceFile.replace(/(?:_cleaned)?\.(?:md|markdown)$/i, '')
  return { translated: base + '_translated.md', record: base + '.yi.json' }
}

/** 代码、独立公式、纯图片：原样保留。 */
export function isVerbatim(block: string): boolean {
  const t = stripSize(block.trim())
  return !!markerOf(t) || t.startsWith('```') || t.startsWith('~~~') || t.startsWith('$$') || /^!\[[^\]]*\]\([^)\n]+\)$/.test(t)
}

/**
 * 译文与当前原文配对：先按同位置哈希，再按哈希跨位置（段落增删后仍能对上），
 * 最后同位置但内容已变的标为 stale（保留旧译文供参考）。
 * check 为假时不校验译文（全局查找只要文字，不看状态）。
 */
export function buildRows(sourceText: string, record: PairRecord | null, check = true): PairRow[] {
  return pairRows(sourceText, record, check).map((r) => (r.translation && !r.verbatim ? { ...r, translation: copyMarks(r.source, r.translation) } : r))
}

function pairRows(sourceText: string, record: PairRecord | null, check: boolean): PairRow[] {
  const paragraphs = splitParagraphs(sourceText)
  const entries = record?.entries ?? []
  const used = new Set<number>()
  const matched = new Map<number, Entry>()
  const hashes = paragraphs.map(hashOf)
  hashes.forEach((h, i) => {
    if (entries[i]?.hash === h) (used.add(i), matched.set(i, entries[i]!))
  })
  hashes.forEach((h, i) => {
    if (matched.has(i)) return
    const j = entries.findIndex((e, k) => e && !used.has(k) && e.hash === h)
    if (j >= 0) (used.add(j), matched.set(i, entries[j]!))
  })
  return paragraphs.map((source, index) => {
    const verbatim = isVerbatim(source)
    if (verbatim) return { index, source, translation: source, status: 'done', verbatim }
    const hit = matched.get(index)
    // 校验规则升级后，旧译文里不合格的段落（手工改过的除外）自动回到待译，不用整篇重来。
    const problem = check && hit && !hit.manual ? validateTranslation(source, hit.text, record?.language) : null
    // 短段落保留英文（参考文献条目、人名、题注）是被接受的，不因软性问题回到待译。
    const softOk = !!problem && !!hit?.kept && /没有翻译|混入了英文原文/.test(problem)
    if (hit && problem && !softOk) return { index, source, translation: hit.text, status: 'stale', verbatim }
    if (hit) return { index, source, translation: hit.text, status: 'done', verbatim, manual: hit.manual, kept: hit.kept }
    const old = entries[index]
    if (old && !used.has(index)) return { index, source, translation: old.text, status: 'stale', verbatim, ...(old.manual ? { manual: true } : {}) }
    return { index, source, translation: null, status: 'pending', verbatim }
  })
}

export function toRecord(rows: PairRow[], language: string, model: string): PairRecord {
  return {
    language,
    model,
    total: rows.filter((r) => !r.verbatim).length,
    entries: rows.map((r) =>
      !r.verbatim && r.status === 'done' && r.translation != null
        ? { hash: hashOf(r.source), text: r.translation, manual: r.manual, kept: r.kept }
        : null
    )
  }
}

export function toTranslatedMarkdown(rows: PairRow[]): string {
  const parts = rows.filter((r) => r.translation != null && r.status !== 'pending').map((r) => r.translation!)
  return parts.length ? parts.join('\n\n') + '\n' : ''
}

const mathOf = (t: string) =>
  [...t.matchAll(/\$\$[\s\S]*?\$\$|(?<!\\)\$(?!\$)[^\n$]+?\$/g)].map((m) => m[0].replace(/\s+/g, '')).sort()
const imagesOf = (t: string) => [...t.matchAll(/!\[[^\]]*\]\(([^)\s]+)/g)].map((m) => m[1]).sort()
const urlsOf = (t: string) => [...t.matchAll(/\]\((https?:[^)\s]+)/g)].map((m) => m[1]).sort()
const same = (a: string[], b: string[]) => a.length === b.length && a.every((v, i) => v === b[i])

/**
 * 模型常把 $…$ / $$…$$ 改写成 \(…\) / \[…\]：内容没变，但应用只认 $，校验也会误判「公式被改动」。
 * 原文本身没用这种写法时，换回 $。
 */
export function restoreMathDelimiters(source: string, translation: string): string {
  let out = translation
  if (!source.includes('\\(')) out = out.replace(/\\\(\s*([^\n]+?)\s*\\\)/g, (_, m) => '$' + m + '$')
  if (!source.includes('\\[')) out = out.replace(/\\\[\s*([\s\S]+?)\s*\\\]/g, (m, body) => (source.includes('$$') ? '$$' + body + '$$' : m))
  return out
}

/** 去掉地址。`\S+@` 在没有 @ 的长串上会反复回溯，长表格一段要几十毫秒，所以先看有没有 @。 */
const dropLinks = (t: string) => t.replace(t.includes('@') ? /https?:\/\/\S+|\S+@\S+/g : /https?:\/\/\S+/g, ' ')

/** 结构完整性校验：返回问题描述，通过则返回 null。 */
export function validateTranslation(source: string, translation: string, language = ''): string | null {
  ;[source, translation] = [stripCaption(source), stripCaption(translation)]
  if (!translation.trim()) return '译文为空'
  const sh = /^(#{1,6})\s/.exec(source)
  if (sh && !new RegExp('^#{' + sh[1].length + '}\\s').test(translation)) return '标题级别被改动'
  const refsOf = (t: string) => [...t.matchAll(/\[\^[^\]\s]+\]/g)].map((m) => m[0]).sort()
  if (!same(refsOf(source), refsOf(translation))) return '脚注标记被改动'
  const headLines = (t: string) => t.split('\n').filter((l) => /^#{1,6}\s/.test(l)).length
  if (!source.trimStart().startsWith('```') && headLines(source) !== headLines(translation)) return '标题数量被改动'
  if (!same(imagesOf(source), imagesOf(translation))) return '图片路径被改动'
  if (!same(urlsOf(source), urlsOf(translation))) return '链接地址被改动'
  if (!same(mathOf(source), mathOf(translation))) return '公式被改动'
  if (source.trimStart().startsWith('>')) {
    const quoted = (t: string) => t.split('\n').filter((l) => l.trimStart().startsWith('>')).length
    if (quoted(translation) < quoted(source)) return '引用块的 > 被丢掉'
  }
  if (source.trimStart().startsWith('|')) {
    const rows = (t: string) => t.split('\n').filter((l) => l.trim().startsWith('|')).length
    if (rows(source) !== rows(translation)) return '表格行数不一致'
  }
  if (source.length > 80 && translation.length < source.length * 0.15) return '译文疑似被截断'
  // 模型有时把整段英文原样返回，或只用英文改写了一遍：英文长段落，目标是中文时译文里必须有汉字；其他语言至少不能与原文相同。
  const enWords = dropLinks(source).match(/\b[a-z]{3,}\b/g)?.length ?? 0
  if (source.length > 60 && enWords >= 8) {
    const flat = (t: string) => t.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '')
    if (/中文|汉语|Chinese/i.test(language) ? !/[\u4e00-\u9fff]/.test(translation) : flat(source) === flat(translation)) return '译文不是目标语言，没有翻译'
  }
  // 模型把提示词内容当译文返回（如「我打不开这个链接……source_markdown」）。
  const leak = /source_markdown|retry_note|translated_markdown|<\/?system-reminder>|the (?:entire )?user message|I can['’]t (?:access|open)|I['’]m treating|not the Markdown text|Thinking about this|the instruction is to translate|The output has to be|^```json/im
  if (leak.test(translation) && !leak.test(source)) return '译文里混入了模型自述或提示词内容'
  // 译文里并排保留了英文原文：原文里连续 10 个词（其中至少 6 个小写开头的普通英文词）在译文里原样出现，
  // 且这样被原样保留的普通英文词超过一半。参考文献标题、问卷题项、表里的英文名只占一小部分，不算。
  const toks = (t: string) => t.replace(t.includes('@') ? /\]\([^)\s]*\)|https?:\/\/\S+|mailto:\S+|\S+@\S+/g : /\]\([^)\s]*\)|https?:\/\/\S+|mailto:\S+/g, ' ').match(/[A-Za-z][A-Za-z'’-]*/g) ?? []
  const st = toks(source)
  const plain = (w: string) => /^[a-z]/.test(w) && w.length >= 3
  const total = st.filter(plain).length
  const left = st.length >= 14 && total >= 8 ? toks(translation) : []
  if (left.length >= 10) { // 译文里英文词不足 10 个，下面的比对不可能命中
    const hay = ' ' + left.join(' ').toLowerCase() + ' '
    const kept = new Set<number>()
    for (let i = 0; i + 10 <= st.length; i++) {
      const win = st.slice(i, i + 10)
      if (win.filter(plain).length >= 6 && hay.includes(' ' + win.join(' ').toLowerCase() + ' ')) for (let k = i; k < i + 10; k++) kept.add(k)
    }
    if ([...kept].filter((k) => plain(st[k])).length > total * 0.6) return '译文里混入了英文原文'
  }
  return null
}
