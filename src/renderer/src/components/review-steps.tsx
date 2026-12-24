import { memo, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { Check, ChevronRight, CircleAlert, Circle, Loader2 } from 'lucide-react'
import type { AgentActivity, ConvertEvent, ReviewFlow, ReviewStage } from '@shared/types'
import { cn } from '@/lib/utils'

/* ── 页片：每个阶段一排，一页一片，几排上下对齐。同一竖列就是同一页 ── */

type Leaf = 'none' | 'todo' | 'now' | 'done'

/** 几百页时一片不到一像素，逐片画会一道深一道浅：相邻一样的合成一条 */
function runsOf(leaves: Leaf[], at: number | null) {
  const runs: { leaf: Leaf; from: number; span: number; at: boolean }[] = []
  leaves.forEach((leaf, i) => {
    const last = runs.at(-1)
    const here = at === i + 1
    if (last && leaves.length > 240 && last.leaf === leaf && !last.at && !here) last.span++
    else runs.push({ leaf, from: i, span: 1, at: here })
  })
  return runs
}

const Leaves = memo(function Leaves({ leaves, at, label }: { leaves: Leaf[]; at: number | null; label: string }) {
  return (
    <div role="img" aria-label={label} className="yi-leaves" data-dense={leaves.length > 120 || undefined} style={{ '--n': leaves.length, '--gap': leaves.length > 240 ? '0px' : leaves.length > 120 ? '1px' : '2px' } as CSSProperties}>
      {runsOf(leaves, at).map((r) => <i key={r.from} data-leaf={r.leaf} data-at={r.at || undefined} style={r.span > 1 ? { gridColumn: `span ${r.span}` } : undefined} />)}
    </div>
  )
}, (a, b) => a.at === b.at && a.label === b.label && a.leaves.join() === b.leaves.join())

/** 一排有没有轮到的页：在看的、看过的、要看还没看的，其余和这个阶段无关 */
const leavesOf = (pages: number, wanted: number[], done: number[], now: number[]): Leaf[] =>
  Array.from({ length: pages }, (_, i) => (now.includes(i + 1) ? 'now' : done.includes(i + 1) ? 'done' : wanted.includes(i + 1) ? 'todo' : 'none'))

/* ── 明细：长了在框里滚，不把后面的阶段顶出屏幕 ── */

function Lines({ label, reveal, children }: { label: string; reveal?: boolean; children: ReactNode }) {
  const box = useRef<HTMLUListElement>(null)
  // 窗口矮时，点开的明细可能在屏幕外或按钮底下
  useLayoutEffect(() => { if (reveal) box.current?.scrollIntoView({ block: 'nearest' }) }, [reveal])
  const last = useRef<string>(undefined)
  const browsing = useRef(false)
  const took = () => { browsing.current = true }
  const left = () => { browsing.current = false }
  // 打开时停在正在做的那一行，之后它换到哪就跟到哪；自己翻过就不动，鼠标移开再跟。光是指着不算：展开时列表可能正好移到鼠标底下
  useLayoutEffect(() => {
    const list = box.current
    const now = list?.querySelector<HTMLElement>('[data-now=page]') ?? list?.querySelector<HTMLElement>('[data-now]')
    if (!list || !now || last.current === now.dataset.name) return
    const first = last.current === undefined
    if (!first && browsing.current) return
    last.current = now.dataset.name
    list.scrollTo({ top: now.offsetTop - list.clientHeight / 3, behavior: first || matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth' })
  })
  return <ul ref={box} aria-label={label} onWheel={took} onKeyDown={took} onPointerLeave={left} onBlur={left} className="yi-lines focus-visible:ring-ring mt-3 grid gap-1.5 rounded-sm text-xs outline-none focus-visible:ring-2">{children}</ul>
}

/* ── 一个阶段一行 ── */

export type StepState = 'todo' | 'now' | 'done' | 'failed'
export function Step({ name, state, note, count, children, lines, more, open = false, onToggle }: { name: string; state: StepState; note?: string; count?: string; children?: ReactNode; lines?: ReactNode; more?: ReactNode; open?: boolean; onToggle?(): void }) {
  const Icon = state === 'done' ? Check : state === 'failed' ? CircleAlert : state === 'now' ? Loader2 : Circle
  const head = (
    <>
      <Icon aria-label={{ done: '已完成', failed: '有没做成的', now: '进行中', todo: '还没开始' }[state]}
        className={cn('mt-0.5 size-4', state === 'done' ? 'text-signal' : state === 'failed' ? 'text-destructive' : state === 'now' ? 'text-signal animate-spin motion-reduce:animate-none' : 'text-muted-foreground/40')} />
      <span className={cn('text-sm', state === 'now' ? 'font-medium' : state === 'todo' && 'text-muted-foreground')}>
        {name}
        {note && <span className="text-muted-foreground ml-2.5 text-xs font-normal">{note}</span>}
      </span>
      <span className="text-muted-foreground flex items-center gap-1.5 text-xs leading-5 tabular-nums">
        {count}
        {more && <ChevronRight aria-hidden className={cn('size-3.5 motion-safe:transition-transform', open && 'rotate-90')} />}
      </span>
    </>
  )
  const grid = 'grid w-full grid-cols-[1rem_minmax(0,1fr)_auto] gap-x-3 text-left'
  return (
    <li className="py-3.5" data-step={state} aria-current={state === 'now' ? 'step' : undefined}>
      {more
        ? <button type="button" aria-expanded={open} onClick={onToggle} className={cn(grid, 'focus-visible:ring-ring rounded-md outline-none focus-visible:ring-2 focus-visible:ring-offset-4 focus-visible:ring-offset-background')}>{head}</button>
        : <div className={grid}>{head}</div>}
      <div className="pl-7">
        {children}
        {open && more ? <Lines key="more" reveal label={`${name}的明细`}>{more}</Lines> : lines ? <Lines key="lines" label="进展">{lines}</Lines> : null}
      </div>
    </li>
  )
}

/** 一个 Agent 一行 */
export function AgentLine({ agent: a, now = !a.done && !a.waiting && !a.failed }: { agent: AgentActivity; now?: boolean | 'page' }) {
  return (
    <li data-name={a.name} data-now={now || undefined} className="grid grid-cols-[7.5rem_minmax(0,1fr)] gap-3">
      <span className={cn(a.waiting && 'text-muted-foreground')}>{a.name}</span>
      <span className={cn('min-w-0 break-words', a.failed ? 'text-destructive' : 'text-muted-foreground', !a.failed && 'line-clamp-2')}>{a.doing}</span>
    </li>
  )
}

const STAGES: { id: ReviewStage; name: string; todo: string }[] = [
  { id: 'part', name: '逐页对照', todo: '每一页都和 PDF 比对，有错当场改' },
  { id: 'copy', name: '重录表格', todo: '不看稿子，只照 PDF 把表格重新录一份' },
  { id: 'table', name: '核对表格', todo: '重录的和稿子逐格比，不一样的回 PDF 查' },
  { id: 'final', name: '终审', todo: '从头通读全文，再复查改过的和拿不准的页' }
]

/** 为什么要复查这一页，换成给人看的说法（原话是写给 Agent 的） */
const WHY: Record<string, string> = {
  前面没看成: '前面没检查成',
  没人看成: '前面没检查成',
  上次还没重看: '上次没看完',
  前面改动过: '刚才改过',
  两段相接: '两个部分的接缝',
  留有疑点: '有拿不准的地方',
  '原页有字、稿子里没找到': 'PDF 上有字，稿子里没找到'
}
const whyOf = (why: string) => WHY[why] ?? why

const running = (list: AgentActivity[]) => list.filter((a) => !a.done && !a.waiting)
const pagesIn = (list: AgentActivity[]) => running(list).flatMap((a) => a.page ?? [])

/** 一句话说清走到哪了；接口断了、都在等着接上时直说 */
export function reviewHeadline(event?: ConvertEvent): [string, string] {
  const [title, sub] = whereabouts(event)
  const busy = running(event?.agents ?? []).filter((a) => a.name !== '重录表格' || a.stage !== 'copy')
  return busy.length && busy.every((a) => a.retrying) ? [title, busy[0].doing] : [title, sub]
}

function whereabouts(event?: ConvertEvent): [string, string] {
  const { flow, agents = [] } = event ?? {}
  if (!flow) return ['正在准备复核', '载入 PDF，把稿子分成几部分']
  const of = (id: ReviewStage) => agents.filter((a) => a.stage === id)
  const chief = of('final').find((a) => a.name === '终审')
  if (chief) {
    if (chief.waiting) {
      const looking = running(of('final')).length
      const seen = flow.again.filter((x) => flow.rechecked.includes(x.page)).length
      return ['正在复查改过的页', `${looking > 1 ? `${looking} 个 Agent 同时在看，` : ''}共 ${flow.again.length} 页，看了 ${seen} 页`]
    }
    const fixing = running(of('final')).filter((a) => a !== chief)
    if (fixing.length) return ['终审发现问题，正在修改', `${fixing.length} 个 Agent 在改，改完由终审检查`]
    if (!chief.page) return chief.doing.startsWith('准备中') ? ['正在准备终审', '挑出需要复查的页'] : ['终审正在通读全文', flow.again.length ? `检查前后是否连贯，再复查 ${flow.again.length} 页` : '检查标题、注释和前后是否连贯']
    const nth = flow.rechecked.filter((n) => flow.again.some((x) => x.page === n)).length
    return flow.again.some((x) => x.page === chief.page)
      ? [`终审正在复查第 ${chief.page} 页`, `共 ${flow.again.length} 页要复查，看了 ${nth} 页`]
      : [`终审正在核对第 ${chief.page} 页`, '通读时觉得可疑，回 PDF 上确认']
  }
  if (of('table').length) return ['正在核对表格', '重录的和稿子不一样的地方，回 PDF 上看谁对']
  if (of('copy').length) return of('copy')[0].done ? ['正在比对两份表格', '找出重录的和稿子不一样的格子'] : ['正在重录表格', '不看稿子，只照 PDF 录，免得跟着稿子一起错']
  const busy = running(of('part')).length
  return ['正在逐页对照 PDF', busy > 1 ? `${busy} 个 Agent 同时在看，有错当场改` : busy ? '1 个 Agent 在看，有错当场改' : '马上开始']
}

export function ReviewSteps({ flow, agents }: { flow?: ReviewFlow; agents: AgentActivity[] }) {
  const [at, setAt] = useState<number | null>(null)
  // 一次只展开一个阶段，四个阶段始终看得全
  const [open, setOpen] = useState<ReviewStage | null>(null)
  const of = (id: ReviewStage) => agents.filter((a) => a.stage === id)
  const [parts, copy, tables, final] = STAGES.map((s) => of(s.id))
  const reached = final.length ? 3 : tables.length ? 2 : copy.length ? 1 : 0
  const pages = flow?.pages ?? 0
  const chief = final.find((a) => a.name === '终审')

  const again = flow?.again.map((x) => x.page) ?? []
  const again2 = flow?.rechecked.filter((n) => again.includes(n)) ?? []
  const looked = flow?.looked.filter((n) => flow.mine.includes(n)) ?? []
  const sheets = tables.flatMap((a) => a.page ?? [])
  const rows = flow && pages ? [
    leavesOf(pages, flow.mine, flow.looked, pagesIn(parts)),
    leavesOf(pages, sheets, flow.copied, []),
    leavesOf(pages, sheets, tables.filter((a) => a.done).flatMap((a) => a.page ?? []), pagesIn(tables)),
    leavesOf(pages, again, flow.rechecked, pagesIn(final))
  ] : null

  const ready = tables.filter((a) => a.done).length
  const counts = [
    flow?.mine.length ? `${looked.length}/${flow.mine.length} 页` : parts.length ? `${parts.filter((a) => a.done).length}/${parts.length} 段` : '',
    /(\d+)\/(\d+)$/.exec(copy[0]?.doing ?? '')?.[0].concat(' 张') ?? (copy[0]?.done ? `${tables.length || flow?.copied.length || ''} 张`.trim() : ''),
    tables.length ? `${ready}/${tables.length} 张` : '',
    again.length ? `复查 ${again2.length}/${again.length} 页` : ''
  ]

  /** 指着的那一页在各阶段经过了什么 */
  const story = (n: number) => {
    if (!flow || !rows) return ''
    const [a, , c, d] = rows.map((r) => r[n - 1])
    const why = flow.again.find((x) => x.page === n)?.why
    return [
      a === 'now' ? '正在对照' : a === 'done' ? '对照过' : a === 'todo' ? '还没对照' : '',
      c === 'now' ? '表格正在核对' : c === 'done' ? '表格核对过' : c === 'todo' ? '有表格要核对' : '',
      d === 'now' ? '终审正在看' : d === 'done' ? '终审复查过' : d === 'todo' ? '等终审复查' : '',
    ].filter(Boolean).join('，') + (why ? `（${whyOf(why)}）` : '')
  }
  const point = (e: React.PointerEvent) => {
    const box = (e.currentTarget as HTMLElement).querySelector('.yi-leaves')?.getBoundingClientRect()
    if (!box || !pages) return
    const n = Math.floor(((e.clientX - box.left) / box.width) * pages) + 1
    setAt(n >= 1 && n <= pages ? n : null)
  }

  return (
    <div onPointerMove={point} onPointerLeave={() => setAt(null)}>
      {/* 页片的表头：平时标两头的页码，指着哪一页就说哪一页 */}
      {!!pages && (
        <div className="text-muted-foreground flex h-9 items-end justify-between gap-4 pl-7 text-xs tabular-nums" aria-hidden>
          {at ? <p className="truncate"><b className="text-foreground mr-2 font-medium">第 {at} 页</b>{story(at)}</p> : <><span>第 1 页</span><span>第 {pages} 页</span></>}
        </div>
      )}
      <ol className="divide-y">
        {STAGES.map(({ id, name, todo }, i) => {
          const list = [parts, copy, tables, final][i]
          const skipped = !list.length && i < reached
          const state: StepState = i > reached || !flow ? 'todo' : i === reached && !(chief?.done && i === 3) ? 'now' : list.some((a) => a.failed) ? 'failed' : 'done'
          const live = i === 1 ? [] : [...running(list), ...list.filter((a) => a.failed)]
          return (
            <Step key={id} open={open === id} onToggle={() => setOpen(open === id ? null : id)} name={name} state={state} count={skipped ? '' : counts[i]}
              note={skipped ? '没有表格，跳过' : state === 'todo' ? todo : undefined}
              lines={state === 'now' || state === 'failed' ? live.map((a) => <AgentLine key={a.name} agent={a} />) : undefined}
              more={i !== 1 && list.length > live.length || (i === 3 && again.length) ? (
                <>
                  {list.map((a) => <AgentLine key={a.name} agent={a} />)}
                  {i === 3 && flow!.again.map(({ page, why }) => {
                    const now = pagesIn(final).includes(page)
                    const seen = flow!.rechecked.includes(page)
                    return <AgentLine key={page} now={now && 'page'} agent={{ name: `第 ${page} 页`, doing: `${now ? '正在复查' : seen ? '已复查' : '等待复查'}（起因：${whyOf(why)}）`, waiting: !seen }} />
                  })}
                </>
              ) : undefined}>
              {rows && !skipped && (i <= reached || i === 0) && <Leaves leaves={rows[i]} at={at} label={`${name}，${counts[i] || '进行中'}`} />}
            </Step>
          )
        })}
      </ol>
    </div>
  )
}
