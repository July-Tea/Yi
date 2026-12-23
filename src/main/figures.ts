/**
 * 还原被抽取成假表格的图：在 PDF 原页上找到它的位置，截成图片，替换掉那堆散乱的刻度与图例。
 * 本模块只做定位与替换；截图与存盘由调用方提供。
 */
import { words, type PdfRect, type PdfRun, type PdfTextPage } from '@shared/pdf-location'
import { splitParagraphs } from '@shared/paragraphs'
import { fakeTables, findCharts, hasImageNear } from '@shared/charts'

export interface Pages {
  pages: number
  /** 该页文字与坐标（0–1，与缩放无关）；扫描件没有文本层时 runs 为空 */
  layout(n: number): Promise<PdfTextPage>
}

const HEADING = /^#{1,6}\s/
const IMAGE = /!\[[^\]]*\]\([^)\s]+\)/
const plain = (s: string) => words(s.replace(/!\[[^\]]*\]\([^)]*\)/g, ' ').replace(/<[^>]+>/g, ' ').replace(/\\[a-zA-Z]+/g, ' '))

/** 题注开头的图号，如「figure a26」；不是题注返回 undefined。 */
function figureLabel(block: string): string | undefined {
  const text = block.replace(/<[^>]+>|[*_#>]/g, '').trim()
  const m = /^(?:figure|fig\.?|图)\s*([a-z]{0,2}[.-]?\d+(?:[.-]\d+)?)/iu.exec(text)
  // 图号后面是冒号、句点、行尾或大写开头的标题；「Figure 5 shows…」是正文。这一步要分大小写
  return m && /^(?:\s*[:：.|]|\s*$|\s+\p{Lu}|\s*\p{Script=Han})/u.test(text.slice(m[0].length)) ? 'figure ' + m[1].toLowerCase() : undefined
}

/** 按内容找页码。每页文字只取一次。 */
export class PageFinder {
  private cache = new Map<number, Promise<{ layout: PdfTextPage; bag: Map<string, number>; pairs: Set<string> }>>()
  constructor(private src: Pages) {}

  get pages() {
    return this.src.pages
  }

  page(n: number) {
    let hit = this.cache.get(n)
    if (!hit) {
      hit = this.src.layout(n).then((layout) => {
        const list = words(layout.runs.map((r) => r.text).join(' '))
        const bag = new Map<string, number>()
        for (const w of list) bag.set(w, (bag.get(w) ?? 0) + 1)
        return { layout, bag, pairs: new Set(list.slice(1).map((w, i) => list[i] + ' ' + w)) }
      })
      this.cache.set(n, hit)
    }
    return hit
  }

  /** 各页的吻合程度（0–1），从高到低。 */
  async rank(text: string): Promise<{ page: number; score: number }[]> {
    const list = plain(text)
    if (list.length < 4) return []
    const want = new Map<string, number>()
    for (const w of list) want.set(w, (want.get(w) ?? 0) + 1)
    const pairs = [...new Set(list.slice(1).map((w, i) => list[i] + ' ' + w))]
    const out: { page: number; score: number }[] = []
    for (let n = 1; n <= this.src.pages; n++) {
      const p = await this.page(n)
      let have = 0
      for (const [w, c] of want) have += Math.min(c, p.bag.get(w) ?? 0)
      const near = pairs.filter((x) => p.pairs.has(x)).length / pairs.length
      out.push({ page: n, score: (have / list.length) * 0.6 + near * 0.4 })
    }
    return out.sort((a, b) => b.score - a.score)
  }

  /** 「Figure A26」这样的题注在哪一页、什么高度；图目录和正文里的提及不算，定不下来返回 undefined。 */
  async caption(block: string): Promise<{ page: number; y: number } | undefined> {
    const label = figureLabel(block)
    if (!label) return undefined
    const text = plain(block)
    const found: { page: number; y: number; score: number; rank: number }[] = []
    for (let n = 1; n <= this.src.pages; n++) {
      const p = await this.page(n)
      const captions = linesOf(p.layout).flatMap((l) => (figureLabel(l.text) ? [{ y: l.y, label: figureLabel(l.text), words: plain(l.text) }] : []))
      if (captions.length >= 5) continue // 图目录
      for (const c of captions) {
        if (c.label !== label) continue
        const score = text.filter((w) => p.bag.has(w)).length / text.length
        // 正文折行后也可能以「Figure 5.」开头：这一行后面接着的就是图题的，才更像图注
        const same = text.slice(0, 8).filter((w, i) => c.words[i] === w).length / Math.min(8, text.length)
        found.push({ page: n, y: c.y, score, rank: score + same * 0.4 })
      }
    }
    found.sort((a, b) => b.rank - a.rank)
    return found.length && found[0].score > 0.8 && !(found[1] && found[0].rank - found[1].rank < 0.1) ? found[0] : undefined
  }

  /** 这段内容落在哪几页（最多 max 页，按页码排）；找不准返回空。 */
  async pagesOf(text: string, max = 3): Promise<number[]> {
    const votes = new Map<number, number>()
    for (const para of splitParagraphs(text)) {
      const size = plain(para).length
      const [best] = await this.rank(para)
      if (best && best.score >= 0.6) votes.set(best.page, (votes.get(best.page) ?? 0) + size)
    }
    return [...votes].sort((a, b) => b[1] - a[1]).slice(0, max).map(([p]) => p).sort((a, b) => a - b)
  }
}

/** 成句的长行：正文或题注，不属于图。 */
const isProse = (text: string) => text.length > 45 && /[a-z\p{Script=Han}]{2,}[ ,.，。]/u.test(text) && words(text).length > 7

interface Line { runs: PdfRun[]; text: string; h: number; y: number; bottom: number; x: number; right: number }

const CAPTION = /^\s*(?:Figure|Fig\.|Table|Notes?\s*[:.]|Source|图|表|注)\s*[:：.]?\s*(?:\w{0,2}\.?\d|\p{L})/iu

export function linesOf(page: PdfTextPage): Line[] {
  const sorted = [...page.runs].sort((a, b) => a.y - b.y || a.x - b.x)
  // 同一基线上的碎片并成行，中间隔得开的（分栏、并排的小图）各算各的，才看得出哪些是正文
  const rows: PdfRun[][] = []
  for (const r of sorted) {
    const row = rows.at(-1)
    if (row && Math.abs(row[0].y - r.y) < 0.004) row.push(r)
    else rows.push([r])
  }
  return rows.flatMap((row) => {
    const out: PdfRun[][] = []
    for (const r of row.sort((a, b) => a.x - b.x)) {
      const prev = out.at(-1)?.at(-1)
      if (prev && r.x - prev.x - prev.w < 0.03) out.at(-1)!.push(r)
      else out.push([r])
    }
    return out.map((runs) => ({
      runs, text: runs.map((r) => r.text).join(' '), h: runs[0].h,
      y: Math.min(...runs.map((r) => r.y)), bottom: Math.max(...runs.map((r) => r.y + r.h)),
      x: runs[0].x, right: Math.max(...runs.map((r) => r.x + r.w))
    }))
  })
}

/** 正文是不是分成左右两栏排的。 */
export function isTwoColumn(page: PdfTextPage, lines = linesOf(page)): boolean {
  const half = lines.filter((l) => isProse(l.text))
  return half.length > 6 && half.filter((l) => l.right < 0.54 || l.x > 0.46).length > half.length * 0.8
}

/**
 * 题注上方（within 之内）的图大致占哪一块：往上找到最近的一段正文为止，左右取题注所在的那一栏。
 * 只是估计，截下来还要看一眼。
 */
export function figureAbove(page: PdfTextPage, captionY: number): PdfRect | null {
  const lines = linesOf(page)
  const caption = lines.find((l) => Math.abs(l.y - captionY) < 0.004 && CAPTION.test(l.text))
  if (!caption) return null
  const size = Math.max(0, ...lines.filter((l) => isProse(l.text)).map((l) => l.h))
  const prose = lines.filter((l) => l.bottom <= caption.y + 0.002 && isProse(l.text) && l.h > size * 0.6)
  // 分栏的页面里，题注整条落在半边，图也在这半边
  const columns = isTwoColumn(page, lines)
  const wide = !columns || (caption.x < 0.42 && caption.right > 0.58)
  const [x, right] = wide ? [0.04, 0.96] : caption.x < 0.46 ? [0.04, 0.505] : [0.495, 0.96]
  const top = Math.max(0.04, ...prose.filter((l) => l.x < right && l.right > x).map((l) => l.bottom + 0.004))
  const h = caption.y - 0.003 - top
  return h > 0.04 ? { x, y: top, w: right - x, h } : null
}

/** 题注下方的图占哪一块：从题注末行到下面的说明、下一条题注或正文为止。 */
export function figureBelow(page: PdfTextPage, captionY: number): PdfRect | null {
  const lines = linesOf(page)
  let last = lines.find((l) => Math.abs(l.y - captionY) < 0.004 && CAPTION.test(l.text))
  if (!last) return null
  const height = last.h
  // 题注折下来的几行
  for (const l of lines) if (l.y > last.y && l.y - last.bottom < height * 0.9 && Math.abs(l.h - height) < height * 0.1) last = l
  const size = Math.max(0, ...lines.filter((l) => isProse(l.text)).map((l) => l.h))
  const next = lines.find((l) => l.y > last!.bottom + 0.004 && (CAPTION.test(l.text) || (isProse(l.text) && l.h > size * 0.6)))
  if (!next) return null
  const y = last.bottom + 0.006
  const h = next.y - 0.006 - y
  return h > 0.1 ? { x: 0.04, y, w: 0.92, h } : null
}

/** 图在这页上的范围；和文字对不上、或圈进了大段正文就返回 null。within 限定纵向范围。 */
export function regionOf(charts: string[], page: PdfTextPage, within: [number, number] = [0, 1]): PdfRect | null {
  const list = charts.flatMap(plain)
  const left = new Map<string, number>()
  for (const w of list) left.set(w, (left.get(w) ?? 0) + 1)
  const sorted = [...page.runs].sort((a, b) => a.y - b.y || a.x - b.x)
  const lines = linesOf(page)
  // 正文、题注（连同它折下来的第二行）和页码都是边界，图不会越过它们
  // 正文字号取长行里最大的那一档；森林图之类的小字行再长也不算正文
  const bodySize = Math.max(0, ...lines.filter((l) => isProse(l.text)).map((l) => l.h))
  const prose: Line[] = []
  for (const l of lines) {
    const own = words(l.text).filter((w) => left.has(w)).length >= words(l.text).length * 0.8
    const wrapped = prose.some((p) => (!own || CAPTION.test(p.text)) && p.y < l.y && l.y - p.bottom < l.h * 0.9 && Math.abs(l.x - p.x) < 0.02 && Math.abs(l.h - p.h) < p.h * 0.1)
    if (CAPTION.test(l.text) || wrapped || (isProse(l.text) && l.h > bodySize * 0.6 && !own) || (/^\s*\d+\s*$/.test(l.text) && (l.y > 0.9 || l.y < 0.06))) prose.push(l)
  }
  // 行内的斜体、粗体片段纵坐标略有出入，会自成一行：和正文左右紧挨着的也算正文
  const sure = prose.filter((p) => CAPTION.test(p.text) || p.right - p.x > 0.3)
  for (const l of lines) {
    if (!prose.includes(l) && sure.some((p) => Math.abs(l.h - p.h) < p.h * 0.1 && Math.min(l.bottom, p.bottom) - Math.max(l.y, p.y) > l.h * 0.2 && l.x < p.right + 0.015 && l.right > p.x - 0.015)) prose.push(l)
  }
  const isBody = (r: PdfRun) => prose.some((l) => l.runs.includes(r))
  const hits = sorted.flatMap((r) => {
    const w = words(r.text)
    return w.length && !isBody(r) && r.y >= within[0] && r.y < within[1] && w.every((x) => left.has(x)) ? [{ r, n: w.length }] : []
  })
  if (!hits.length) return null
  // 页眉页码之类的零星同词会把范围撑大：按纵向空档分组，取最大的一组
  const groups: (typeof hits)[] = []
  for (const h of hits) {
    const g = groups.at(-1)
    if (g && h.r.y - Math.max(...g.map((x) => x.r.y + x.r.h)) < 0.12) g.push(h)
    else groups.push([h])
  }
  const size = (g: typeof hits) => g.reduce((n, x) => n + x.n, 0)
  const main = groups.reduce((a, b) => (size(b) > size(a) ? b : a))
  if (size(main) < list.length * 0.6) return null
  let [x0, y0, x1, y1] = [1, 1, 0, 0]
  for (const { r } of main) [x0, y0, x1, y1] = [Math.min(x0, r.x), Math.min(y0, r.y), Math.max(x1, r.x + r.w), Math.max(y1, r.y + r.h)]
  /** 和当前范围左右挨着（同一栏） */
  const near = (l: Line, gap = 0) => l.x < x1 + gap && l.right > x0 - gap
  const inside = prose.filter((l) => near(l) && l.y > y0 + 0.005 && l.bottom < y1 - 0.005)
  if (inside.reduce((n, l) => n + words(l.text).length, 0) > list.length * 0.35) return null
  // 抽取常漏掉半张图的文字：沿着相邻的短标签往外长，碰到边界为止
  const free = new Set(lines.filter((l) => !prose.includes(l)))
  for (let grown = true; grown; ) {
    grown = false
    for (const l of free) {
      // 图例常离坐标轴有一段距离，同一高度上放宽些
      if (!near(l, l.y >= y0 && l.bottom <= y1 ? 0.12 : 0.06)) continue
      const above = y0 - l.bottom < 0.07 && !prose.some((p) => near(p) && p.y >= l.y && p.y < y0)
      const under = l.y - y1 < 0.07 && !prose.some((p) => near(p) && p.y > y1 - 0.005 && p.y <= l.y)
      if (l.y < y0 ? !above : l.bottom > y1 && !under) continue
      free.delete(l)
      ;[x0, y0, x1, y1] = [Math.min(x0, l.x), Math.min(y0, l.y), Math.max(x1, l.right), Math.max(y1, l.bottom)]
      grown = true
    }
  }
  // 竖排的刻度会把范围算得偏大，压进题注：以题注为准收回来
  for (const l of prose.filter((p) => near(p) && CAPTION.test(p.text) && p.bottom > y0 && p.y < y1)) {
    if (l.y > (y0 + y1) / 2) y1 = l.y
    else y0 = l.bottom
  }
  // 曲线常高出最上面的刻度一点：往外留白（白边截图时会裁掉），但不压到最近的正文或题注
  const above = Math.max(-1, ...prose.filter((l) => near(l)).map((l) => l.bottom).filter((v) => v <= y0 + 0.004))
  const below = Math.min(2, ...prose.filter((l) => near(l)).map((l) => l.y).filter((v) => v >= y1 - 0.004))
  y0 = Math.max(0, y0 - 0.05, above + 0.009)
  y1 = Math.min(1, y1 + 0.03, below - 0.011)
  const beside = prose.filter((l) => l.y < y1 && l.bottom > y0)
  x0 = Math.max(0, x0 - 0.06, ...beside.map((l) => l.right + 0.008).filter((v) => v <= x0))
  x1 = Math.min(1, x1 + 0.06, ...beside.map((l) => l.x - 0.008).filter((v) => v >= x1))
  return x1 - x0 < 0.12 || y1 - y0 < 0.04 ? null : { x: x0, y: y0, w: x1 - x0, h: y1 - y0 }
}

export interface FigureShot {
  page: number
  rect: PdfRect
}

/** 有没有需要从原页截回来的图（没有就不必打开 PDF）。 */
export function needsRestore(raw: string): boolean {
  return fakeTables(splitParagraphs(raw)).length > 0
}

/** 旁边已有图片的假表格：多半是那张图的重复文字，删掉、留着都对。返回这些表格的各行。 */
export function residueLines(raw: string): Set<string> {
  const blocks = splitParagraphs(raw)
  const charts = findCharts(blocks)
  return new Set(blocks.flatMap((b, i) => (charts.has(b) && hasImageNear(blocks, i) ? b.split('\n').map((l) => l.trim()) : [])))
}

/**
 * 把没有对应图片的假表格换成原页截图。定位不准的保持原样。
 * shoot 截图并存盘，返回图片路径；返回 null 表示没截成。
 */
export async function restoreFigures(raw: string, finder: PageFinder, shoot: (s: FigureShot) => Promise<string | null>, onProgress?: (done: number, total: number) => void): Promise<{ markdown: string; restored: number; missed: number }> {
  const blocks = splitParagraphs(raw)
  const groups = fakeTables(blocks)
  const out: (string | null)[] = [...blocks]
  // 附录里常有一串标签完全相同的图，光看图里的字分不清是哪一页：用前后正文、题注所在的页来限定范围
  const anchors = new Map<number, Promise<number | undefined>>()
  const anchor = (i: number) => {
    let hit = anchors.get(i)
    if (!hit) {
      const usable = plain(blocks[i]).length >= 8 && !blocks[i].startsWith('|') && !HEADING.test(blocks[i])
      hit = usable ? finder.rank(blocks[i]).then(([a, b]) => (a && a.score >= 0.75 && a.score - (b?.score ?? 0) > 0.08 ? a.page : undefined)) : Promise.resolve(undefined)
      anchors.set(i, hit)
    }
    return hit
  }
  const search = async <T>(from: number, step: number, reach: number, look: (i: number) => Promise<T | undefined>) => {
    for (let i = from + step; i >= 0 && i < blocks.length && Math.abs(i - from) <= reach; i += step) {
      const hit = await look(i)
      if (hit) return hit
    }
  }
  const used: FigureShot[] = []
  let restored = 0
  let merged = 0
  const overlaps = (page: number, rect: PdfRect) => used.some((u) => u.page === page && u.rect.y < rect.y + rect.h * 0.6 && rect.y < u.rect.y + u.rect.h * 0.6)
  for (const [k, group] of groups.entries()) {
    onProgress?.(k, groups.length)
    const texts = group.map((i) => blocks[i])
    const [first, last] = [group[0], group.at(-1)!]
    // 图号最可靠：图只可能在前一条题注的下方，或后一条题注的上方
    const [capBefore, capAfter] = [await search(first, -1, 12, (i) => finder.caption(blocks[i])), await search(last, 1, 12, (i) => finder.caption(blocks[i]))]
    const [before, after] = [await search(first, -1, 25, anchor), await search(last, 1, 25, anchor)]
    const known = [before, after].filter((p) => p !== undefined)
    const allowed = (p: number) =>
      capBefore || capAfter ? p === capBefore?.page || p === capAfter?.page : !known.length || (p >= Math.min(...known) - 1 && p <= Math.max(...known) + 1)
    let candidates = (await finder.rank(texts.join('\n'))).filter((c) => c.score >= 0.55 && allowed(c.page)).slice(0, 3)
    // 没有图号可依，又有两页差不多像：不猜
    if (!capBefore && !capAfter && candidates[1] && candidates[0].score - candidates[1].score < 0.05) candidates = []
    let done = false
    for (const { page } of candidates) {
      const within: [number, number] = [capBefore?.page === page ? capBefore.y : 0, capAfter?.page === page ? capAfter.y : 1]
      const rect = regionOf(texts, (await finder.page(page)).layout, within)
      // 同一处不截两次
      if (!rect) continue
      // 整块都在刚截过的那张图里：是同一张图拆出来的零头，去掉就好
      if (used.some((u) => u.page === page && rect.x >= u.rect.x - 0.03 && rect.y >= u.rect.y - 0.02 && rect.x + rect.w <= u.rect.x + u.rect.w + 0.03 && rect.y + rect.h <= u.rect.y + u.rect.h + 0.02)) {
        group.forEach((i) => (out[i] = null))
        merged++
        done = true
        break
      }
      if (overlaps(page, rect)) continue
      const path = await shoot({ page, rect })
      if (!path) continue
      group.forEach((i, n) => (out[i] = n ? null : `![](${path})`))
      used.push({ page, rect })
      restored++
      done = true
      break
    }
    // 图里的字对不上（多半是位图）：紧挨着上面就是图注、下面就是说明的，截两者之间
    if (!done && blocks[first - 1] && blocks[last + 1] && /^[>*#\s]*(?:Notes?|注|说明)\s*[:：.]/i.test(blocks[last + 1])) {
      const cap = await finder.caption(blocks[first - 1])
      const rect = cap && figureBelow((await finder.page(cap.page)).layout, cap.y)
      const path = cap && rect && !overlaps(cap.page, rect) ? await shoot({ page: cap.page, rect }) : null
      if (cap && rect && path) {
        group.forEach((i, n) => (out[i] = n ? null : `![](${path})`))
        used.push({ page: cap.page, rect })
        restored++
      }
    }
  }
  onProgress?.(groups.length, groups.length)
  return { markdown: restored ? out.filter((b) => b !== null).join('\n\n') + '\n' : raw, restored, missed: groups.length - restored - merged }
}
