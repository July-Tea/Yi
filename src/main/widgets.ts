/** 笔记里的组件：文件存在文档的 widgets/ 下，经 yi-widget:// 给沙箱里的 iframe。内容不进日志。 */
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { MISSING_WIDGET, WIDGET_CSP, isWidgetPath, servedWidget, widgetName, wrapWidget } from '@shared/widget'
import { docPath } from './library'

const MAX = 1024 * 1024
/** 存成新文件，不覆盖已有的；返回笔记里写的路径。 */
export async function addWidget(id: string, title: string, html: string): Promise<string> {
  if (!html.trim()) throw new Error('组件是空的')
  if (Buffer.byteLength(html) > MAX) throw new Error('组件超过 1 MB')
  await mkdir(await docPath(id, 'widgets'), { recursive: true })
  const text = /http-equiv="Content-Security-Policy"/i.test(html) ? html : wrapWidget(title, html)
  for (let n = 1; ; n++) {
    const file = `widgets/${widgetName(title)}-${n}.html`
    try { await writeFile(await docPath(id, file), text, { flag: 'wx' }); return file } catch (e) { if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e }
  }
}
export async function widgetFile(id: string, path: string): Promise<string> {
  if (!isWidgetPath(path)) throw new Error('不是组件的路径')
  return docPath(id, path)
}
export const readWidget = async (id: string, path: string): Promise<string> => readFile(await widgetFile(id, path), 'utf8')

/** yi-widget://w/<文档 id>/<文件名> */
export async function serveWidget(url: string): Promise<Response> {
  const headers = { 'content-type': 'text/html; charset=utf-8', 'content-security-policy': `${WIDGET_CSP}; sandbox allow-scripts`, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' }
  try {
    const [, id, name] = new URL(url).pathname.split('/').map(decodeURIComponent)
    return new Response(servedWidget(await readWidget(id, 'widgets/' + name)), { headers })
  } catch {
    return new Response(servedWidget(MISSING_WIDGET), { headers })
  }
}
