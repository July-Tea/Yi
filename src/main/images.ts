/**
 * 图片编辑的纯逻辑：参数校验、路径限制、备份与还原。不依赖 Electron，真正动像素的是 ImageEngine（见 image-engine.ts）。
 * 只能操作当前文档 assets/ 下的图片；每次修改前先把原图备份到 .image-history/，所以任何修改都能还原。
 */
import { copyFile, mkdir, readFile, readdir, rename, stat, writeFile } from 'node:fs/promises'
import { basename, dirname, extname, join, resolve, sep } from 'node:path'
import type { ImageEdit } from '@shared/types'

export type ImageOp =
  | { op: 'crop'; x: number; y: number; width: number; height: number; unit: 'px' | 'ratio' }
  | { op: 'trim'; tolerance: number; padding: number }
  | { op: 'rotate'; degrees: number }
  | { op: 'flip'; axis: 'horizontal' | 'vertical' }
  | { op: 'resize'; width?: number; height?: number; scale?: number }

export interface EngineResult {
  data: Buffer
  width: number
  height: number
  srcWidth: number
  srcHeight: number
}

export interface ImageEngine {
  run(input: Buffer, ext: string, op: ImageOp | { op: 'view'; maxEdge: number }): Promise<EngineResult>
}

/** 能改的格式（要把像素原样编码回去）；能看的格式多一点 */
export const EDITABLE = ['.png', '.jpg', '.jpeg', '.webp']
export const VIEWABLE = [...EDITABLE, '.gif', '.bmp']
/** 各格式编码回去用的类型（gif、bmp 只能看，看的时候转成 png） */
export const MIME: Record<string, string> = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/png', '.bmp': 'image/png' }
const HISTORY = '.image-history'

const num = (v: unknown, name: string): number => {
  const n = typeof v === 'string' && v.trim() ? Number(v) : v
  if (typeof n !== 'number' || !Number.isFinite(n)) throw new Error(`${name} 要是一个数字`)
  return n
}

/** 校验并规整模型（或界面）给的参数。 */
export function parseOp(raw: unknown): ImageOp {
  const o = (raw ?? {}) as Record<string, unknown>
  switch (o.op) {
    case 'crop': {
      if (o.unit !== undefined && o.unit !== 'px' && o.unit !== 'ratio') throw new Error("unit 只能是 'px' 或 'ratio'")
      const unit: 'px' | 'ratio' = o.unit ?? 'px'
      const r = { op: 'crop' as const, x: num(o.x, 'x'), y: num(o.y, 'y'), width: num(o.width, 'width'), height: num(o.height, 'height'), unit }
      if (r.x < 0 || r.y < 0) throw new Error('x、y 不能是负数')
      if (r.width <= 0 || r.height <= 0) throw new Error('width、height 要大于 0')
      if (unit === 'ratio' && (r.x + r.width > 1 + 1e-9 || r.y + r.height > 1 + 1e-9)) throw new Error('按比例裁切时，x+width、y+height 不能超过 1')
      return r
    }
    case 'trim': {
      const tolerance = o.tolerance === undefined ? 10 : num(o.tolerance, 'tolerance')
      const padding = o.padding === undefined ? 0 : num(o.padding, 'padding')
      if (tolerance < 0 || tolerance > 255) throw new Error('tolerance 在 0 到 255 之间')
      if (padding < 0) throw new Error('padding 不能是负数')
      return { op: 'trim', tolerance, padding: Math.round(padding) }
    }
    case 'rotate': {
      const degrees = ((num(o.degrees, 'degrees') % 360) + 360) % 360
      if (degrees === 0) throw new Error('旋转 0 度（或 360 度的整数倍）不会有变化')
      return { op: 'rotate', degrees }
    }
    case 'flip':
      if (o.axis !== 'horizontal' && o.axis !== 'vertical') throw new Error("axis 只能是 'horizontal'（左右翻转）或 'vertical'（上下翻转）")
      return { op: 'flip', axis: o.axis }
    case 'resize': {
      const r: ImageOp & { op: 'resize' } = { op: 'resize' }
      if (o.width !== undefined) r.width = Math.round(num(o.width, 'width'))
      if (o.height !== undefined) r.height = Math.round(num(o.height, 'height'))
      if (o.scale !== undefined) r.scale = num(o.scale, 'scale')
      if (r.scale !== undefined && (r.width !== undefined || r.height !== undefined)) throw new Error('scale 和 width/height 只能给一种')
      if (r.scale === undefined && r.width === undefined && r.height === undefined) throw new Error('要给 scale，或 width / height（只给一个时保持宽高比）')
      if ([r.width, r.height, r.scale].some((v) => v !== undefined && v <= 0)) throw new Error('缩放的数值要大于 0')
      return r
    }
    default:
      throw new Error('op 只能是 crop、trim、rotate、flip、resize')
  }
}

/** 解析 assets 下的图片名；拒绝越出 assets、子目录、不支持的格式、不存在的文件。 */
export async function assetFile(folder: string, name: string, exts: string[]): Promise<{ abs: string; base: string; rel: string }> {
  let n = String(name ?? '').trim().replace(/\\/g, '/')
  n = n.replace(/^\.\//, '').replace(/^assets\//, '')
  if (!n || n.includes('/') || n.includes('..') || n.startsWith('.')) throw new Error(`图片路径不对：${name}。只能是 assets 下的文件，如 assets/x.png`)
  if (!exts.includes(extname(n).toLowerCase())) throw new Error(`不支持 ${extname(n) || '这种'} 格式（支持：${exts.join('、')}）`)
  const abs = resolve(folder, 'assets', n)
  if (!abs.startsWith(resolve(folder, 'assets') + sep)) throw new Error(`图片路径不对：${name}`)
  try {
    if (!(await stat(abs)).isFile()) throw new Error()
  } catch {
    throw new Error(`找不到图片 assets/${n}（可以用 list_images 查看有哪些）`)
  }
  return { abs, base: n, rel: `assets/${n}` }
}

const stamp = () => new Date().toISOString().replace(/[:.]/g, '-')

async function backupOf(folder: string, abs: string, base: string): Promise<string> {
  const dir = join(folder, HISTORY, base)
  await mkdir(dir, { recursive: true })
  let name = `${stamp()}${extname(base)}`
  for (let i = 1; await stat(join(dir, name)).then(() => true, () => false); i++) name = `${stamp()}-${i}${extname(base)}`
  await copyFile(abs, join(dir, name))
  return `${HISTORY}/${base}/${name}`
}

async function replaceFile(abs: string, data: Buffer) {
  const tmp = abs + '.tmp'
  await writeFile(tmp, data)
  await rename(tmp, abs)
}

export function describe(op: ImageOp, r: Pick<EngineResult, 'width' | 'height'>): string {
  switch (op.op) {
    case 'crop': return `裁切为 ${r.width}×${r.height}`
    case 'trim': return `裁掉四周空白，剩 ${r.width}×${r.height}`
    case 'rotate': return `顺时针旋转 ${Number.isInteger(op.degrees) ? op.degrees : op.degrees.toFixed(1)}°`
    case 'flip': return op.axis === 'horizontal' ? '左右翻转' : '上下翻转'
    case 'resize': return `缩放为 ${r.width}×${r.height}`
  }
}

/** 改一张图：先备份原图，再原子替换。 */
export async function applyImage(folder: string, name: string, rawOp: unknown, engine: ImageEngine): Promise<ImageEdit> {
  const op = parseOp(rawOp)
  const { abs, base, rel } = await assetFile(folder, name, EDITABLE)
  const out = await engine.run(await readFile(abs), extname(base).toLowerCase(), op)
  const backup = await backupOf(folder, abs, base)
  await replaceFile(abs, out.data)
  return { file: rel, action: describe(op, out), width: out.width, height: out.height, beforeWidth: out.srcWidth, beforeHeight: out.srcHeight, backup }
}

/** 还原到某个备份。还原前把当前版本也备份，所以还原本身也可以再撤销。 */
export async function restoreImage(folder: string, backup: string, engine: ImageEngine): Promise<ImageEdit> {
  const history = resolve(folder, HISTORY)
  const src = resolve(folder, String(backup ?? ''))
  if (!src.startsWith(history + sep)) throw new Error('备份路径不对')
  if (!(await stat(src).then((s) => s.isFile(), () => false))) throw new Error('这个备份已经不存在了')
  const base = basename(dirname(src))
  const { abs, rel } = await assetFile(folder, base, EDITABLE)
  const before = await engine.run(await readFile(abs), extname(base).toLowerCase(), { op: 'view', maxEdge: Number.MAX_SAFE_INTEGER })
  const saved = await backupOf(folder, abs, base)
  const restored = await engine.run(await readFile(src), extname(base).toLowerCase(), { op: 'view', maxEdge: Number.MAX_SAFE_INTEGER })
  await replaceFile(abs, await readFile(src))
  return { file: rel, action: '还原', width: restored.width, height: restored.height, beforeWidth: before.width, beforeHeight: before.height, backup: saved }
}

/** 撤销对这张图的最近一次修改（还原到最新的备份）。 */
export async function undoImage(folder: string, name: string, engine: ImageEngine): Promise<ImageEdit> {
  const { base } = await assetFile(folder, name, EDITABLE)
  const dir = join(folder, HISTORY, base)
  const list = (await readdir(dir).catch(() => [] as string[])).sort()
  if (!list.length) throw new Error(`assets/${base} 还没有被修改过，没有可撤销的`)
  return restoreImage(folder, `${HISTORY}/${base}/${list[list.length - 1]}`, engine)
}

/** 文档里的图片清单：文件、大小、在稿子第几行被引用、紧跟着的那行文字（通常是图注）。 */
export async function listImages(folder: string, markdown: string): Promise<string> {
  const files = (await readdir(join(folder, 'assets')).catch(() => [] as string[])).filter((f) => VIEWABLE.includes(extname(f).toLowerCase())).sort()
  const lines = markdown.split('\n')
  const used = new Map<string, string[]>()
  lines.forEach((line, i) => {
    for (const m of line.matchAll(/!\[[^\]]*\]\(<?([^)\s>]+)/g)) {
      const next = lines.slice(i + 1).find((l) => l.trim()) ?? ''
      const key = basename(m[1])
      used.set(key, [...(used.get(key) ?? []), `第 ${i + 1} 行${next ? `，下一段「${next.trim().slice(0, 60)}」` : ''}`])
    }
  })
  if (!files.length) return '这篇文档没有图片（assets 目录为空）。'
  const rows = await Promise.all(files.map(async (f) => `assets/${f}（${Math.round((await stat(join(folder, 'assets', f))).size / 1024)} KB）${used.has(f) ? '：' + used.get(f)!.join('；') : '：稿子里没有引用'}`))
  return rows.join('\n')
}
