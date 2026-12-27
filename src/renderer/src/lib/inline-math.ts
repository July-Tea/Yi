/** 一句话里的公式排出来，其余原样（已转义）；`\*` 显示成 `*`。 */
import katex from 'katex'

const safe = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
export const mathHtml = (text: string) => text.split(/(\$[^$]+\$)/).map((s, i) => (i % 2 ? katex.renderToString(s.slice(1, -1), { throwOnError: false }) : safe(s.replace(/\\([!-/:-@[-`{-~])/g, '$1')))).join('')
