/** 笔记里的网页：源码存在文档的 html/ 下，经 yi-html:// 给沙箱里的 iframe。内容不进日志。 */
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { extname, join } from 'node:path'
import { MISSING, composePage, embedName, htmlCsp, isEmbedPath, isLegacyPath, legacySource, libsIn, servedLegacy, type Lib } from '@shared/embed'
import { MIME } from './images'
import { docPath } from './library'

const MAX = 2 * 1024 * 1024
const IMAGE: Record<string, string> = { ...MIME, '.gif': 'image/gif', '.bmp': 'image/bmp', '.svg': 'image/svg+xml' }

/** 存成新文件，不覆盖已有的；返回笔记里写的路径。 */
export async function addHtml(id: string, title: string, source: string): Promise<string> {
  if (!source.trim()) throw new Error('网页是空的')
  if (Buffer.byteLength(source) > MAX) throw new Error('网页超过 2 MB')
  await mkdir(await docPath(id, 'html'), { recursive: true })
  for (let n = 1; ; n++) {
    const file = `html/${embedName(title)}-${n}.html`
    try { await writeFile(await docPath(id, file), source.trim() + '\n', { flag: 'wx' }); return file } catch (e) { if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e }
  }
}
export async function htmlFile(id: string, path: string): Promise<string> {
  if (!isEmbedPath(path)) throw new Error('不是笔记里网页的路径')
  return docPath(id, path)
}
const readRaw = async (id: string, path: string) => readFile(await htmlFile(id, path), 'utf8')
/** 写的人自己的那份源码 */
export const readHtml = async (id: string, path: string): Promise<string> => { const text = await readRaw(id, path); return isLegacyPath(path) ? legacySource(text) : text }

/** 库的内容很大，用到才载入，载入一次留着 */
const loaded = new Map<Lib, Promise<string>>()
const loadLib = (lib: Lib) => loaded.get(lib) ?? loaded.set(lib, import('./embed-libs').then((m) => m[lib]())).get(lib)!
export async function buildPage(title: string, source: string, live = true): Promise<string> {
  const libs = Object.fromEntries(await Promise.all(libsIn(source).map(async (l) => [l, await loadLib(l)] as const)))
  return composePage(title, source, { libs, live })
}

/** 还没放进笔记、正在试的那一份：只在内存里，地址里的名字以 ~ 开头 */
const trials = new Map<string, string>()
export const holdTrial = (key: string, source: string) => { trials.set('~' + key, source); return () => void trials.delete('~' + key) }

/** yi-html://w/<文档 id>/<文件名>；旧的在 widgets/ 下；assets/ 下是这篇论文的图片 */
export async function serveHtml(url: string): Promise<Response> {
  const parts = new URL(url).pathname.split('/').slice(1).map(decodeURIComponent)
  const [id, ...rest] = parts
  if (rest[0] === 'assets') {
    const name = rest.slice(1).join('/')
    const type = IMAGE[extname(name).toLowerCase()]
    try {
      if (!type || rest.includes('..')) throw new Error()
      return new Response(new Uint8Array(await readFile(await docPath(id, 'assets/' + name))), { headers: { 'content-type': type, 'x-content-type-options': 'nosniff' } })
    } catch { return new Response('Not found', { status: 404 }) }
  }
  const headers = { 'content-type': 'text/html; charset=utf-8', 'content-security-policy': `${htmlCsp(`yi-html://w/${encodeURIComponent(id)}/assets/`)}; sandbox allow-scripts`, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' }
  try {
    if (rest[0] === 'widgets') return new Response(servedLegacy(await readRaw(id, rest.join('/'))), { headers })
    const source = rest[0].startsWith('~') ? trials.get(rest[0]) : await readRaw(id, 'html/' + rest[0])
    return new Response(await buildPage(rest[0], source ?? MISSING), { headers })
  } catch {
    return new Response(await buildPage('', MISSING), { headers })
  }
}

/** 离开 Yi 也能打开的一整份：库和图片都写在里面 */
export async function standalone(id: string, path: string, title = ''): Promise<string> {
  if (isLegacyPath(path)) return readRaw(id, path)
  let source = await readRaw(id, path)
  for (const ref of new Set([...source.matchAll(/(?<=["'(]\s*)(?:\.\/)?assets\/[^"')\s]+/g)].map((m) => m[0]))) {
    const type = IMAGE[extname(ref).toLowerCase()]
    const name = ref.replace(/^\.\//, '')
    const data = type && !name.includes('..') && (await readFile(await docPath(id, decodeURIComponent(name))).catch(() => null))
    if (data) source = source.split(ref).join(`data:${type};base64,${data.toString('base64')}`)
  }
  return buildPage(title || path.slice(5, -5), source, false)
}
/** 在浏览器里看：写一份到系统的临时文件夹 */
export async function openable(id: string, path: string): Promise<string> {
  const file = join(await mkdtemp(join(tmpdir(), 'yi-html-')), path.slice(path.indexOf('/') + 1))
  await writeFile(file, await standalone(id, path))
  return file
}
