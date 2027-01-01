/** 笔记里的网页能用的库，随 Yi 自带，不联网。单独成一块，用到才载入。 */
/// <reference types="vite/client" />
import d3Code from '../../node_modules/d3/dist/d3.min.js?raw'
import katexCode from '../../node_modules/katex/dist/katex.min.js?raw'
import katexAuto from '../../node_modules/katex/dist/contrib/auto-render.min.js?raw'
import katexCss from '../../node_modules/katex/dist/katex.min.css?raw'

const script = (code: string) => `<script>${code.replace(/<\/script/gi, '<\\/script')}</script>`
export const d3 = async () => script(d3Code)

const FONTS = import.meta.glob<string>('../../node_modules/katex/dist/fonts/*.woff2', { query: '?inline', import: 'default' })
/** 样式和字体都带上；正文里的 $…$、$$…$$ 自动排好，写错的报出来 */
const AUTO = `addEventListener('DOMContentLoaded', () => renderMathInElement(document.body, { delimiters: [{ left: '$$', right: '$$', display: true }, { left: '$', right: '$', display: false }], throwOnError: true, strict: 'ignore', errorCallback: (m, e) => console.error('公式排不出来：' + (e && e.message || m)) }))`
export const katex = async () => {
  const fonts = new Map(await Promise.all(Object.entries(FONTS).map(async ([path, load]) => [path.split('/').at(-1)!, await load()] as const)))
  const css = katexCss.replace(/src:[^;}]*?url\(["']?fonts\/([\w-]+\.woff2)["']?\)[^;}]*/g, (all, name: string) => (fonts.has(name) ? `src:url(${fonts.get(name)}) format("woff2")` : all))
  return `<style>${css}</style>${script(katexCode)}${script(katexAuto)}${script(AUTO)}`
}
