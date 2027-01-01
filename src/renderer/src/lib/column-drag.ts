/** 拖表格的列边改列宽：边拖边照新的宽度排，松手才写进稿子。预览和笔记共用。 */
import { pipeGrid, setLooks } from '@shared/table-layout'
import { shrink } from '@/lib/shrink'

/** 指针离列边多近算指着它 */
const NEAR = 5
/** 一列最窄留多少 */
const LEAST = 28
/** 各列右边那条线的位置，照排出来的格子量；合并的格子算到它盖住的最后一列 */
function edgesOf(table: HTMLTableElement, count: number): number[] | null {
  const at: number[] = []
  const held: number[] = [] // 被上面的合并格子占着的还剩几行
  for (const row of table.rows) {
    let c = 0
    for (const cell of row.cells) {
      while (held[c] > 0) held[c++]--
      const end = c + cell.colSpan
      at[end - 1] ??= cell.getBoundingClientRect().right
      for (; c < end; c++) held[c] = cell.rowSpan - 1
    }
    for (; c < held.length; c++) if (held[c] > 0) held[c]--
  }
  return at.length === count && Array.from(at).every((x) => x !== undefined) ? at : null
}

export interface ColumnRule { c: number; table: HTMLTableElement; x: number; top: number; height: number }
/** 指针停在哪条列边上（屏幕位置）；text 是这张表的源码 */
export function columnRuleAt(target: Element | null, x: number, text: () => string | undefined): ColumnRule | null {
  const cell = target?.closest<HTMLTableCellElement>('td, th')
  const table = cell?.closest('table')
  if (!cell || !table?.dataset.cells || table.querySelector('.yi-cell')) return null
  const own = cell.getBoundingClientRect()
  if (x - own.left >= NEAR && own.right - x >= NEAR) return null // 大表不必每动一下都量一遍
  const count = pipeGrid(text() ?? '')?.[0].length
  const at = count ? edgesOf(table, count) : null
  const c = at ? at.slice(0, -1).findIndex((e) => Math.abs(e - x) < NEAR) : -1
  if (!at || c < 0) return null
  const box = table.getBoundingClientRect()
  return { c, table, x: at[c], top: box.top, height: box.height }
}

/** 列宽写成百分比，加起来是整张表占一栏的多少；留一位小数：松手时才不会跳一下 */
const share = (list: number[], whole: number) => { const total = list.reduce((a, b) => a + b, 0); return list.map((w) => Math.max(1, Math.round((w / total) * whole * 10) / 10)) }

/** 开始拖第 c 列右边那条线。to 照指针的位置重排；done 收尾，给出新的源码，没变或取消就恢复原样。 */
export function dragColumn({ table, c }: ColumnRule, text: string) {
  const count = pipeGrid(text)![0].length
  const edges = edgesOf(table, count)!
  const box = table.getBoundingClientRect()
  const start = [box.left, ...edges].slice(1).map((x, i) => x - (i ? edges[i - 1] : box.left))
  const own = [...table.children].find((e): e is HTMLTableColElement => e.tagName === 'COLGROUP')
  const group = own ?? document.createElement('colgroup')
  if (!own) group.append(...start.map(() => document.createElement('col')))
  const cols = [...group.children] as HTMLElement[]
  const was = { name: table.className, zoom: table.style.zoom, width: table.style.width, widths: cols.map((col) => col.style.width) }
  const wrap = table.parentElement!
  // 照内容排的小表：拖的时候还是这么宽，不跳到占满一栏
  const part = (box.width / wrap.getBoundingClientRect().width) * 100
  const whole = part < 98.5 ? Math.max(15, part) : 100
  let now: number[] | null = null
  const restore = () => {
    if (own) cols.forEach((col, i) => { col.style.width = was.widths[i] })
    else group.remove()
    table.className = was.name
    table.style.zoom = was.zoom
    table.style.width = was.width
    if (wrap.classList.contains('yi-table')) shrink(wrap)
  }
  return {
    /** 挪到屏幕上 x 的位置；返回线现在在哪 */
    to(x: number) {
      if (!now) { if (!own) table.prepend(group); table.classList.add('yi-fixed'); table.style.width = whole < 100 ? `${Math.round(whole * 10) / 10}%` : '' }
      // 占满一整栏以后，比例照旧、宽度可能变了：照现在的框算，线才跟着指针
      const frame = table.getBoundingClientRect()
      const total = start.reduce((a, b) => a + b, 0)
      const widths = start.map((w) => (w / total) * frame.width)
      const left = frame.left + widths.slice(0, c).reduce((a, b) => a + b, 0)
      const pair = widths[c] + widths[c + 1]
      const least = Math.min(LEAST, pair / 2)
      widths[c] = Math.min(pair - least, Math.max(least, x - left))
      widths[c + 1] = pair - widths[c]
      now = share(widths, whole)
      const sum = now.reduce((a, b) => a + b, 0)
      cols.forEach((col, i) => { col.style.width = `${Math.round((now![i] / sum) * 1000) / 10}%` })
      if (wrap.classList.contains('yi-table')) shrink(wrap)
      const after = table.getBoundingClientRect()
      return { x: edgesOf(table, count)?.[c] ?? x, top: after.top, height: after.height }
    },
    done(commit: boolean, write: (next: string) => boolean | void) {
      if (!now) return
      const next = commit ? setLooks(text, { widths: now }) : text
      if (next === text) return restore()
      if (!own) {
        // 稿子重新排出来时会有它自己的列宽，这一份当场撤掉，中间不闪回原样
        const swap = new MutationObserver(() => { if ([...table.children].some((e) => e.tagName === 'COLGROUP' && e !== group)) { group.remove(); swap.disconnect() } })
        swap.observe(table, { childList: true })
        window.setTimeout(() => { if (group.isConnected) restore(); swap.disconnect() }, 4000)
      }
      if (write(next) === false) restore()
    }
  }
}
