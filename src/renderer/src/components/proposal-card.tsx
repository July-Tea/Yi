/** AI 给稿子的改动：按章节列出来，一处处看，不要的去掉，其余的采纳。 */
import { useMemo, useState } from 'react'
import { Check, PenLine, X } from 'lucide-react'
import { editsOf, withoutEdits, withoutNotes, type Edit } from '@shared/edits'
import { plainQuote } from '@shared/marks'
import { Head, Line, Sections, type SheetGroup } from '@/components/change-sheet'
import { ChangeText, PIECE } from '@/components/change-text'
import { Markdown } from '@/components/markdown'
import { Button } from '@/components/ui/button'

/** base / after 只在本次运行里有；重启后恢复的提议只剩状态 */
export interface Proposal {
  /** 并进了继续之后的改动 */
  merged?: boolean
  base?: string
  after?: string
  /** 不要的是第几处 */
  off?: number[]
  /** 采纳时写进稿子的全文，撤回时对照用 */
  took?: string
  state: 'pending' | 'applied' | 'discarded' | 'expired'
}
/** 去掉不要的几处以后的稿子 */
export const chosen = (p: Proposal) => withoutEdits(p.base!, p.after!, p.off ?? [])

/** 重启以后只剩一句话 */
export const oldProposal = (p: Proposal) => (p.state === 'applied' ? '改动已采纳' : p.state === 'discarded' ? '改动已放弃' : p.merged ? '改动并入后面的结果' : '改动已过期（重启后无法再采纳）')

const total = (list: Edit[]) => list.reduce((n, e) => n + e.n, 0)
/** 改了几处、排版几处 */
function sumUp(list: Edit[]): string {
  const [words, looks] = [total(list.filter((e) => e.kind === 'text')), total(list.filter((e) => e.kind !== 'text'))]
  return [words && `改了 ${words} 处`, looks && `排版 ${looks} 处`].filter(Boolean).join('，') || '空白有调整'
}

export function ProposalCard({ docId, p, latest, onOff, onApply, onDiscard, onRevert, onGo }: { docId: string; p: Proposal; latest: boolean; onOff(off: number[]): void; onApply(): void; onDiscard(): void; onRevert(): void; onGo(quote: string): void }) {
  const [fold, setFold] = useState<{ latest: boolean; open: boolean } | null>(null)
  const open = fold?.latest === latest ? fold.open : latest // 聊到后面去了就收起来
  const edits = useMemo(() => editsOf(p.base!, p.after!).edits, [p.base, p.after])
  const off = p.off ?? []
  const kept = edits.filter((_, i) => !off.includes(i))
  if (p.state !== 'pending') {
    const applied = p.state === 'applied'
    return (
      <section aria-label="建议改动">
        <Line icon={applied ? Check : X} quiet right={applied && <Button size="xs" variant="ghost" onClick={onRevert}>撤回</Button>}>{applied ? `已采纳，${sumUp(kept)}` : p.merged ? '改动并入后面的结果' : '已放弃，稿子没变'}</Line>
      </section>
    )
  }
  const groups: SheetGroup[] = []
  edits.forEach((e, i) => {
    const title = e.kind === 'text' ? e.at || '开头' : '排版'
    const key = e.kind === 'text' ? e.heading : 'look'
    let g = groups.find((x) => x.key === key)
    if (!g) groups.push((g = { key, title, pieces: [] }))
    const md = (text: string) => <Markdown docId={docId} sidebar fragment>{text}</Markdown>
    g.pieces.push({
      key: i, n: e.n, off: off.includes(i),
      onFlip: () => onOff(off.includes(i) ? off.filter((x) => x !== i) : [...off, i]),
      body: e.kind === 'text' ? <ChangeText docId={docId} before={e.before} after={e.after} swap={e.swap} where="在论文里看" onGo={() => onGo(plainQuote(withoutNotes(e.before!)))} />
        : e.kind === 'look' ? <div data-layout-change="" className={PIECE}>{md(e.after!)}</div>
          : e.groups!.length ? <div className="grid min-w-0 gap-2">{e.groups!.map((text, k) => <div key={k} data-layout-change="" className={PIECE}>{md(text)}</div>)}</div>
            : <p className="leading-6">{e.gone ? '取消了并排' : '调整了段落的先后'}</p>
    })
  })
  // 排版的放最后
  groups.sort((a, b) => Number(a.key === 'look') - Number(b.key === 'look'))
  return (
    <section className="min-w-0 divide-y" aria-label="建议改动">
      <Head icon={PenLine} title={`稿子${sumUp(edits)}`} open={open} quiet={!latest} onToggle={() => setFold({ latest, open: !open })} />
      {open && <Sections groups={groups} first drop="不要这处" icon={X} gone="已去掉" />}
      <div className="flex items-center justify-end gap-1 py-1.5 pr-2 pl-3">
        <Button size="xs" variant="ghost" className="text-muted-foreground" onClick={onDiscard}>放弃</Button>
        <Button size="xs" disabled={edits.length > 0 && !kept.length} onClick={onApply}>{off.length && kept.length ? `采纳 ${total(kept)} 处` : '采纳'}</Button>
      </div>
    </section>
  )
}
