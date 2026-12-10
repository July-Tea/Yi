/** 原文/译文按段落配对与译文校验（纯函数，不依赖 Electron）。 */
import { createHash } from 'node:crypto'
import type { PairRow } from '@shared/types'
import { splitParagraphs } from './cleaner'

export interface Entry {
  hash: string
  text: string
  manual?: boolean
}
export interface PairRecord {
  language: string
  model: string
  /** 需要翻译的段落总数（不含代码/公式/图片） */
  total?: number
  entries: (Entry | null)[]
}

export const hashOf = (text: string) => createHash('sha256').update(text).digest('hex').slice(0, 16)

/** 译文文件与配对记录的文件名：<原文名去掉 _cleaned>_translated.md / .yi.json */
export function pairFiles(sourceFile: string) {
  const base = sourceFile.replace(/(?:_cleaned)?\.(?:md|markdown)$/i, '')
  return { translated: base + '_translated.md', record: base + '.yi.json' }
}

/** 代码、独立公式、纯图片：原样保留。 */
export function isVerbatim(block: string): boolean {
  const t = block.trim()
  return t.startsWith('```') || t.startsWith('~~~') || t.startsWith('$$') || /^!\[[^\]]*\]\([^)\n]+\)$/.test(t)
}

/**
 * 译文与当前原文配对：先按同位置哈希，再按哈希跨位置（段落增删后仍能对上），
 * 最后同位置但内容已变的标为 stale（保留旧译文供参考）。
 */
export function buildRows(sourceText: string, record: PairRecord | null): PairRow[] {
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
    if (hit) return { index, source, translation: hit.text, status: 'done', verbatim, manual: hit.manual }
    const old = entries[index]
    if (old && !used.has(index)) return { index, source, translation: old.text, status: 'stale', verbatim }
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
        ? { hash: hashOf(r.source), text: r.translation, manual: r.manual }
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

/** 结构完整性校验：返回问题描述，通过则返回 null。 */
export function validateTranslation(source: string, translation: string): string | null {
  if (!translation.trim()) return '译文为空'
  const sh = /^(#{1,6})\s/.exec(source)
  if (sh && !new RegExp('^#{' + sh[1].length + '}\\s').test(translation)) return '标题级别被改动'
  if (!same(imagesOf(source), imagesOf(translation))) return '图片路径被改动'
  if (!same(urlsOf(source), urlsOf(translation))) return '链接地址被改动'
  if (!same(mathOf(source), mathOf(translation))) return '公式被改动'
  if (source.trimStart().startsWith('|')) {
    const rows = (t: string) => t.split('\n').filter((l) => l.trim().startsWith('|')).length
    if (rows(source) !== rows(translation)) return '表格行数不一致'
  }
  if (source.length > 80 && translation.length < source.length * 0.15) return '译文疑似被截断'
  return null
}
