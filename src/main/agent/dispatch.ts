/**
 * 总控派工：总控说哪里有什么问题，程序圈出范围、合并重叠的，再各派一个 Agent 去改。
 * 同一段永远只有一个 Agent 在改：几件事碰到同一处，就合成一件交给同一个。
 */
import { readFile, writeFile } from 'node:fs/promises'
import { withFileMutationQueue } from 'pi-tools/file-mutation-queue.js'
import { groupsOf, wholeOf } from '@shared/columns'
import { splitParagraphs } from '@shared/paragraphs'
import { joinBlocks } from '@shared/rows'
import { findBlock } from './layout-tools'
import type { AgentTool } from './run'

export type Range = [from: number, to: number]
/** 派过的一件活 */
export interface Fix { text: string; problem: string; said: string }

const MAX_JOBS = 40
const PARALLEL = 3
/** 一件活最多管这么长，再长就看不过来了 */
const MAX_SIZE = 24_000

/** 表格连同题注、注释 */
export const tableRange = (blocks: string[], at: number): Range => { const own = wholeOf(blocks, at); return [Math.min(...own), Math.max(...own)] }

/** 范围往外扩到完整：图表带上题注，并排的一组不拆开。 */
export function widen(blocks: string[], [from, to]: Range): Range {
  for (let i = from; i <= to; i++) { const own = wholeOf(blocks, i); from = Math.min(from, ...own); to = Math.max(to, ...own) }
  for (const g of groupsOf(blocks)) if (g.open <= to && g.close >= from) { from = Math.min(from, g.open); to = Math.max(to, g.close) }
  return [from, to]
}

export interface Order { range: Range; problems: string[] }
/** 结尾写的是下一处开头的那个标题（「从第 2 节到第 3 节」）：标题归下一处，不算重叠。 */
export function trimEnds(blocks: string[], orders: Order[]): Order[] {
  const starts = new Set(orders.map((o) => o.range[0]))
  return orders.map((o) => (o.range[1] > o.range[0] && starts.has(o.range[1]) && /^#{1,6}\s/.test(blocks[o.range[1]]) ? { ...o, range: [o.range[0], o.range[1] - 1] } : o))
}

/** 有重叠的合成一件；合起来放不下的（fits 说了算）交给 later，等这一批改完再派。 */
export function mergeOrders(orders: Order[], fits: (range: Range) => boolean = () => true, later: (order: Order) => void = () => {}): Order[] {
  const out: Order[] = []
  for (const o of [...orders].sort((a, b) => a.range[0] - b.range[0])) {
    const last = out.at(-1)
    if (last && o.range[0] <= last.range[1]) {
      const both: Range = [last.range[0], Math.max(last.range[1], o.range[1])]
      if (!fits(both)) { later(o); continue }
      last.range = both
      last.problems.push(...o.problems)
    }
    else out.push({ range: [...o.range], problems: [...o.problems] })
  }
  return out
}

/** 把稿子里的一块换成改好的；这一块已经不在、或不止一处时返回 null，不乱放。 */
export function swapRange(markdown: string, before: string, after: string): string | null {
  const [all, old] = [splitParagraphs(markdown), splitParagraphs(before)]
  const hits = old.length ? all.flatMap((_, i) => (old.every((b, k) => all[i + k] === b) ? [i] : [])) : []
  return hits.length === 1 ? joinBlocks([...all.slice(0, hits[0]), ...splitParagraphs(after), ...all.slice(hits[0] + old.length)]) : null
}

interface Desk {
  /** 总控自己那份工作副本 */
  file: string
  history: Fix[]
  /** 派一个 Agent 去改这一块；current 是派出时的全文 */
  run: (piece: string, order: string, current: string) => Promise<{ after: string; said: string }>
}

export function dispatchTool({ file, history, run }: Desk): AgentTool {
  const said = (t: string) => ({ content: [{ type: 'text' as const, text: t }], details: {} })
  return {
    name: 'dispatch',
    label: '派人修改',
    description: `把发现的问题派给别的 Agent 去改，等他们改完再回来。tasks 每项是一处：start、end 填这一处第一段和最后一段开头的几个字（只有一段就只填 start；图片填路径；表格填题注开头），problem 写清楚哪里不对、应该是什么样、原页第几页。互不相干的问题一次全派出去，会同时改；范围重叠的会自动合成一件交给同一个人。改完逐处告诉你结果，你再验收，不满意就写明原因重派。这期间不要同时改稿子。`,
    parameters: { type: 'object', properties: { tasks: { type: 'array', items: { type: 'object', properties: { start: { type: 'string' }, end: { type: 'string' }, problem: { type: 'string' } }, required: ['start', 'problem'] } } }, required: ['tasks'] },
    executionMode: 'sequential',
    // 派出去到收回来，别的改动都排在后面
    execute: async (_id, params) => withFileMutationQueue(file, async () => {
      let tasks = (params as { tasks?: unknown }).tasks
      if (typeof tasks === 'string') try { tasks = JSON.parse(tasks) } catch { /* 下面会报 */ }
      if (!Array.isArray(tasks) || !tasks.length) throw new Error('tasks 要是一个数组，每一项是一处')
      const current = await readFile(file, 'utf8')
      const blocks = splitParagraphs(current)
      const refused: string[] = []
      const fits = ([from, to]: Range) => blocks.slice(from, to + 1).join('\n\n').length <= MAX_SIZE
      const orders = tasks.flatMap((t: { start?: unknown; end?: unknown; problem?: unknown }): Order[] => {
        const [start, end, problem] = [t?.start, t?.end, t?.problem].map((v) => String(v ?? '').trim())
        try {
          if (!problem) throw new Error('没写 problem')
          const from = findBlock(blocks, start)
          const to = end ? findBlock(blocks, end) : from
          const range = widen(blocks, [Math.min(from, to), Math.max(from, to)])
          if (!fits(range)) throw new Error('范围太大，拆成几处再派')
          return [{ range, problems: [problem] }]
        } catch (e) {
          refused.push(`「${start.slice(0, 40)}」没派出去：${e instanceof Error ? e.message : e}`)
          return []
        }
      })
      const jobs = mergeOrders(trimEnds(blocks, orders), fits, (o) => refused.push(`「${blocks[o.range[0]].slice(0, 40)}」没派出去：和前一处重叠，合起来太大，等前一处改完再派`))
      if (history.length + jobs.length > MAX_JOBS) throw new Error(`已经派过 ${history.length} 件，不能再派了。剩下的自己改，拿不准的用 uncertain 记下。`)
      const lines: string[] = []
      const done: { piece: string; after: string }[] = []
      let next = 0
      await Promise.all(Array.from({ length: Math.min(PARALLEL, jobs.length) }, async () => {
        while (next < jobs.length) {
          const at = next++
          const job = jobs[at]
          const own = blocks.slice(job.range[0], job.range[1] + 1)
          const piece = own.join('\n\n') + '\n'
          // 这一处以前派过：把来龙去脉带上，免得来回改
          const past = history.filter((h) => splitParagraphs(h.text).some((b) => b.length > 20 && own.includes(b)))
          const around = [blocks[job.range[0] - 1], blocks[job.range[1] + 1]]
          const order = [
            `总控发现的问题：\n${job.problems.map((p) => '- ' + p).join('\n')}`,
            past.length ? `这一处之前改过：\n${past.map((h) => `- 当时的问题：${h.problem}\n  当时的答复：${h.said || '无'}`).join('\n')}` : '',
            `前后各一段，只供参考，不在你的文件里，不要抄进来：\n前：${(around[0] ?? '（开头）').slice(-400)}\n后：${(around[1] ?? '（末尾）').slice(0, 400)}`
          ].filter(Boolean).join('\n\n')
          const { after, said } = await run(piece, order, current)
          const changed = splitParagraphs(after).join('\n\n') !== own.join('\n\n')
          if (changed) done.push({ piece, after })
          history.push({ text: after, problem: job.problems.join('；'), said: said.slice(0, 600) })
          lines[at] = `- 「${own.find((b) => !b.startsWith('<!--'))?.replace(/^[>*_#|\s]+/, '').slice(0, 40) ?? ''}」${job.problems.length > 1 ? `（${job.problems.length} 个问题合并处理）` : ''}：${changed ? '改了' : '没有改动'}。${said.slice(0, 600)}` // 按稿子里的先后汇报，不管谁先做完
        }
      }))
      let whole = current
      for (const { piece, after } of done) {
        const put = swapRange(whole, piece, after)
        if (put === null) lines.push(`- 有一处改好了放不回去：稿子里有两段一模一样的「${piece.slice(0, 40)}」。请自己处理。`)
        else whole = put
      }
      if (whole !== current) await writeFile(file, whole, 'utf8')
      return said([...lines, ...refused.map((r) => '- ' + r)].join('\n') + '\n\n请对照原页逐处验收。')
    })
  }
}
