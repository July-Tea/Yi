/** AI 给的改动：在原句里划掉旧的、标出新的，看完就地采纳或放弃。 */
import { Fragment, useMemo, useState } from 'react'
import { Check, X } from 'lucide-react'
import { layoutDiff, pairChanges, paragraphDiff, wordDiff, type Change } from '@shared/diff'
import { plainQuote } from '@shared/marks'
import { Markdown, readingLang } from '@/components/markdown'
import { Button } from '@/components/ui/button'
import { mathHtml } from '@/lib/inline-math'
import { cn } from '@/lib/utils'

/** base / after 只在本次运行里有；重启后恢复的提议只剩状态 */
export interface Proposal { /** 并进了继续之后的改动 */ merged?: boolean; base?: string; after?: string; state: 'pending' | 'applied' | 'discarded' | 'expired' }

const bare = (s: string) => s.replace(/<!--[\s\S]*?-->/g, '').trim()
/** 表格、图、公式块、代码：照样子排出来看，不逐字比 */
const isBlock = (s: string) => /^\s*(?:\||```|~~~|\$\$|\\\[|<|!\[)/.test(s)
const KEEP = 48
/** 没变的长段只留两头，不从词和公式中间切开 */
function around(text: string, first: boolean, last: boolean): [string, string] {
  const tidy = (s: string) => s.replace(/(\*{1,3})(?=\S)([^*]*\S)\1/g, '$2').replace(first ? /^#{1,6}\s+/ : /^$/, '')
  const said = tidy(text)
  if (said.length <= KEEP * (first || last ? 1 : 2) + 12) return [said, '']
  const cuts = [...said.matchAll(/\$[^$\n]+\$|[A-Za-z0-9]+|[^]/gu)].map((m) => m.index)
  const head = said.slice(0, cuts.filter((i) => i <= KEEP).at(-1))
  const tail = said.slice(cuts.find((i) => i >= said.length - KEEP))
  return [first ? '…' : head + '…', last ? '' : tail]
}

function Words({ before, after }: { before: string; after: string }) {
  const steps = useMemo(() => wordDiff(bare(before), bare(after)), [before, after])
  const html = (s: string) => ({ __html: mathHtml(s) })
  return steps.map((s, i) => {
    if (s.kind === 'del') return <Fragment key={i}><del className="yi-word-del" dangerouslySetInnerHTML={html(s.text)} />{steps[i + 1]?.kind === 'add' && ' '}</Fragment>
    if (s.kind === 'add') {
      const [, before, word, after] = /^(\s*)([^]*?)(\s*)$/.exec(s.text)! // 空格不涂色
      return <Fragment key={i}>{before}<ins className="yi-word-add" dangerouslySetInnerHTML={html(word)} />{after}</Fragment>
    }
    const [head, tail] = around(s.text, i === 0, i === steps.length - 1)
    return <span key={i} dangerouslySetInnerHTML={html(head + tail)} />
  })
}

const PIECE = 'max-h-72 min-w-0 overflow-auto overscroll-contain px-3 py-2.5'
function One({ docId, change: { before, after }, onGo }: { docId: string; change: Change; onGo(quote: string): void }) {
  const md = (text: string) => <Markdown docId={docId} sidebar fragment>{text}</Markdown>
  if (before === undefined) return <div data-change="add" aria-label="新增的一段" className={PIECE}><div className="yi-diff-add">{md(after!)}</div></div>
  if (after === undefined) return <div data-change="del" aria-label="删掉的一段" className={PIECE}><div className="yi-diff-del">{md(before)}</div></div>
  if (isBlock(before) || isBlock(after)) return <div data-change="block" className={cn(PIECE, 'grid gap-2')}><div aria-label="改之前" className="yi-diff-old">{md(before)}</div><div aria-label="改之后" className="yi-diff-add">{md(after)}</div></div>
  return (
    <button type="button" data-change="words" lang={readingLang(after)} title="在论文里看" onClick={() => onGo(plainQuote(bare(before)))}
      className="yi-serif hover:bg-muted/60 focus-visible:ring-ring block w-full px-3 py-2.5 text-left text-sm leading-[1.65] break-words outline-none focus-visible:ring-2 focus-visible:ring-inset">
      <Words before={before} after={after} />
    </button>
  )
}

const FEW = 4
export function ProposalCard({ docId, p, onApply, onDiscard, onRevert, onGo }: { docId: string; p: Proposal; onApply(): void; onDiscard(): void; onRevert(): void; onGo(quote: string): void }) {
  const [all, setAll] = useState(false)
  const { changes, looks, groups, gone } = useMemo(() => {
    if (p.base === undefined || p.after === undefined) return { changes: [], looks: [], groups: [], gone: 0 }
    const list = pairChanges(paragraphDiff(p.base, p.after))
    // 只动了排版的注释（图片大小、对齐）：文字没变，不算改了一段
    const same = (c: Change) => c.before !== undefined && c.after !== undefined && bare(c.before) === bare(c.after)
    return { changes: list.filter((c) => !same(c)), looks: list.filter(same).map((c) => c.after!), ...layoutDiff(p.base, p.after) }
  }, [p.base, p.after])
  if (p.base === undefined) return <p className="text-muted-foreground text-xs">{p.state === 'applied' ? '改动已采纳' : p.state === 'discarded' ? '改动已放弃' : p.merged ? '改动并入后面的结果' : '改动已过期（重启后无法再采纳）'}</p>
  const arranged = groups.length + looks.length + gone
  const what = [changes.length && `改了 ${changes.length} 段`, arranged && `排版 ${arranged} 处`].filter(Boolean).join('，') || '段落顺序或空白有调整'
  if (p.state !== 'pending') {
    const applied = p.state === 'applied'
    return (
      <section aria-label="建议改动" className="bg-card flex min-h-10 w-full items-center gap-2.5 rounded-lg border py-1 pr-2 pl-3 text-sm">
        {applied ? <Check aria-hidden className="text-muted-foreground size-4 shrink-0" /> : <X aria-hidden className="text-muted-foreground size-4 shrink-0" />}
        <span className="text-muted-foreground min-w-0 flex-1">{applied ? `已采纳，${what}` : p.merged ? '改动并入后面的结果' : '已放弃，稿子没变'}</span>
        {applied && <Button size="xs" variant="ghost" onClick={onRevert}>撤回</Button>}
      </section>
    )
  }
  const blocks = [
    ...changes.map((change, i) => <One key={i} docId={docId} change={change} onGo={onGo} />),
    ...[...groups, ...looks].map((text, i) => <div key={'g' + i} data-layout-change="" className={PIECE}><Markdown docId={docId} sidebar fragment>{text}</Markdown></div>)
  ]
  const more = blocks.length - FEW
  return (
    <section className="bg-card w-full min-w-0 overflow-hidden rounded-lg border" aria-label="建议改动">
      <div className="divide-y">{all || more < 2 ? blocks : blocks.slice(0, FEW)}</div>
      {!all && more > 1 && <button type="button" className="text-muted-foreground hover:bg-muted/60 hover:text-foreground w-full border-t px-3 py-2 text-left text-xs" onClick={() => setAll(true)}>还有 {more} 处</button>}
      <div className={cn('flex items-center gap-1 py-1.5 pr-2 pl-3', blocks.length > 0 && 'border-t')}>
        <span className="text-muted-foreground min-w-0 flex-1 text-xs tabular-nums">{what}</span>
        <Button size="xs" variant="ghost" className="text-muted-foreground" onClick={onDiscard}>放弃</Button>
        <Button size="xs" onClick={onApply}>采纳</Button>
      </div>
    </section>
  )
}
