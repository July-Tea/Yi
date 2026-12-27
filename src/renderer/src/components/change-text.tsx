/** 一处改动怎么显示：在原句里划掉旧的、标出新的；表格、图、公式排出来看。 */
import { Fragment, useMemo } from 'react'
import { wordDiff } from '@shared/diff'
import { withoutNotes } from '@shared/edits'
import { Markdown, readingLang } from '@/components/markdown'
import { mathHtml } from '@/lib/inline-math'
import { cn } from '@/lib/utils'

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
  const steps = useMemo(() => wordDiff(withoutNotes(before), withoutNotes(after)), [before, after])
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

/** 长的在自己框里滚 */
export const PIECE = 'max-h-72 min-w-0 overflow-auto overscroll-contain'
export function ChangeText({ docId, before, after, swap, where, onGo }: { docId: string; before?: string; after?: string; /** 整段换掉了，不逐字比 */ swap?: boolean; where: string; onGo?(): void }) {
  const md = (text: string) => <Markdown docId={docId} sidebar fragment>{text}</Markdown>
  if (before === undefined) return <div data-change="add" aria-label="新增的一段" className={PIECE}><div className="yi-diff-add">{md(after!)}</div></div>
  if (after === undefined) return <div data-change="del" aria-label="删掉的一段" className={PIECE}><div className="yi-diff-del">{md(before)}</div></div>
  if (swap || isBlock(before) || isBlock(after)) return <div data-change="block" className={cn(PIECE, 'grid gap-2')}><div aria-label="改之前" className="yi-diff-old">{md(before)}</div><div aria-label="改之后" className="yi-diff-add">{md(after)}</div></div>
  return (
    <button type="button" data-change="words" lang={readingLang(after)} title={onGo && where} disabled={!onGo} onClick={onGo}
      className="yi-serif not-disabled:hover:bg-muted focus-visible:ring-ring block w-full rounded text-left text-sm leading-[1.65] break-words outline-none focus-visible:ring-2">
      <Words before={before} after={after} />
    </button>
  )
}
