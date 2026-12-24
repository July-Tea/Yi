/**
 * 分段之间的交接：一段的结尾被切断了，就把那一块连同说明交给下一段的 Agent 去接。
 * 交接只是把分界线往前挪，字由程序整块搬，不经模型重抄，所以不会丢也不会重。
 * 标记写在工作副本里，断开后重跑也还在；没跑成就当没交，稿子原样。
 */
import { readFile, writeFile } from 'node:fs/promises'
import type { AgentTool } from './run'

const MARK = /^<!-- handover: ([^\n]*) -->\n\n?/m
const flat = (s: string) => s.replace(/\s+/g, ' ').trim()

export interface Passed { text: string; note: string }

/** 从标记处切开；没有标记，或标记后面没有内容，就是没交。 */
export function takeHandover(md: string): { own: string; passed?: Passed } {
  const m = MARK.exec(md)
  if (!m) return { own: md }
  const own = md.slice(0, m.index)
  const text = md.slice(m.index + m[0].length).replace(new RegExp(MARK.source, 'gm'), '')
  return text.trim() ? { own, passed: { text, note: m[1] } } : { own: own + text }
}

/** 在 start 所在段落的前面做标记；start 要只出现一次。返回不了就说明原因。 */
export function markHandover(md: string, start: string, note: string): { md: string } | { problem: string } {
  const clean = md.replace(new RegExp(MARK.source, 'gm'), '')
  const at = start.trim() ? clean.indexOf(start.trim()) : -1
  if (at < 0) return { problem: '没找到这段文字。start 要从文件里原样摘抄。' }
  if (clean.indexOf(start.trim(), at + 1) >= 0) return { problem: '这段文字出现了不止一次，摘抄长一点。' }
  const gap = clean.lastIndexOf('\n\n', at)
  const from = gap < 0 ? 0 : gap + 2
  return { md: clean.slice(0, from) + `<!-- handover: ${flat(note).replace(/--+|[<>]/g, ' ').slice(0, 300)} -->\n\n` + clean.slice(from) }
}

const text = (t: string) => ({ content: [{ type: 'text' as const, text: t }], details: {} })

export function handoverTool(file: string, last: boolean): AgentTool {
  return {
    name: 'hand_over',
    label: '交给下一部分',
    description: `这一段的结尾被切断了、后半截不在你这里（断开的句子、跨页的表格、正文与脚注分在两处等），就从断开的那一段起，把到文件末尾的内容都交给${last ? '终审' : '下一部分的 Agent'}去接。start 原样摘抄交出去的第一段的开头，要只出现一次；note 说明哪里断了、缺什么、在原页第几页。交出去的文字原样留在文件里，不要自己删。会加一行 handover 标记，改主意了用 edit 删掉它。`,
    parameters: { type: 'object', properties: { start: { type: 'string' }, note: { type: 'string' } }, required: ['start', 'note'] },
    execute: async (_id, params) => {
      const { start, note } = params as { start?: unknown; note?: unknown }
      if (!flat(String(note ?? ''))) return text('note 要写清楚哪里断了、缺什么。')
      const r = markHandover(await readFile(file, 'utf8'), String(start ?? ''), String(note))
      if ('problem' in r) return text(r.problem)
      await writeFile(file, r.md, 'utf8')
      return text(`已做好标记，标记以后的内容会交给${last ? '终审' : '下一部分'}。`)
    }
  }
}

const shown = (s: string) => flat(s).slice(0, 300)
/** 告诉它前后两段接口处是什么，好判断有没有断开 */
export function describeEdges(before?: string, after?: string): string {
  return (before?.trim() ? `\n\n上一部分的结尾是：\n…${flat(before).slice(-300)}` : '') + (after?.trim() ? `\n\n下一部分的开头是：\n${shown(after)}…` : '') +
    (before?.trim() || after?.trim() ? '\n\n以上只用来判断接口处有没有断开，不要抄进你的文件。' : '')
}

export function receivePrompt(name: string, passed: Passed, own: string, last: boolean, handed = false): string {
  return `请接好 ${name}。上一部分的 Agent 发现它的结尾断开了，把那一块交给了你，已经放在这个文件的最前面，后面接着你这一部分原来的内容${own.trim() ? `，从「${shown(own).slice(0, 80)}」开始` : ''}。
它的说明：${passed.note}

对照原页把两边接好：断开的句子接成一段，跨页的表格合成一张、去掉重复的表头，脚注和正文配对。说明也可能不对，以原页为准。其余内容已经核对过，除非看到明显的错，不用重查。
${handed ? '这一部分原来的结尾已经交给下一部分去接了，结尾处不用再管。' : ''}${last ? '后面没有部分了。还接不好，就用 hand_over 交给终审。' : '只有交给你的这一块在这里也接不全、后半截还在更后面，才用 hand_over 继续交给下一部分。'}`
}
