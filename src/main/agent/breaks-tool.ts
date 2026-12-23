/** 给「修改」Agent 列出疑似断段。只读；判断和改动由 Agent 对照原页来做。 */
import { readFile } from 'node:fs/promises'
import { findBreaks, type Break } from '../breaks'
import type { AgentTool } from './run'

const MAX = 40
const KIND: Record<Break['kind'], string> = { cut: '没收尾，后面像是接着它', open: '没收尾', orphan: '开头像是接着上文' }
const one = (s: string) => s.replace(/\s*\n\s*/g, ' ')

export function describeBreaks(list: Break[], page = 1): string {
  if (!list.length) return '没有找到疑似断段。'
  // 太多就分页：把握大的在前面几页，每页里按稿子的先后列
  const pages = Math.ceil(list.length / MAX)
  const at = Math.min(Math.max(1, Math.trunc(page) || 1), pages)
  const shown = [...list].sort((a, b) => Number(b.strong) - Number(a.strong)).slice((at - 1) * MAX, at * MAX).sort((a, b) => a.line - b.line)
  const row = (b: Break, i: number) => `${i + 1}. 第 ${b.line} 行，${KIND[b.kind]}${b.strong ? '' : '（把握不大）'}：` +
    (b.kind === 'orphan' ? `「${one(b.text)}…」` : `「…${one(b.text)}」`) + (b.next ? `\n   接第 ${b.next.line} 行「${one(b.next.text)}…」？` : '')
  return `共 ${list.length} 处可疑${pages > 1 ? `，这是第 ${at} 页，共 ${pages} 页，把握大的在前面` : ''}。只是线索，逐处对照原页再改：\n` + shown.map(row).join('\n')
}

export function breaksTool(file: string): AgentTool {
  return {
    name: 'find_breaks',
    label: '找疑似断段',
    description: '列出 doc.md 里疑似被截断的段落：段尾没有收尾标点的，和开头像接着上文的，附行号和原文片段。只查不改，结果里会有误报。太多时分页，page 填第几页；稿子改过后页码会变，先看完各页再动手改。',
    parameters: { type: 'object', properties: { page: { type: 'integer' } } },
    // 先等前面的修改写完再查
    executionMode: 'sequential',
    execute: async (_id, params) => ({ content: [{ type: 'text' as const, text: describeBreaks(findBreaks(await readFile(file, 'utf8')), Number((params as { page?: unknown }).page ?? 1)) }], details: {} })
  }
}
