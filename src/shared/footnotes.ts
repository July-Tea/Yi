/**
 * 按段渲染时的脚注处理：引用和注释分在两段里，Markdown 解析器认不出来，
 * 会把 [^1] 原样显示、把注释整段吞掉。这里在渲染前改写，并让注释段排到文末。文档内容本身不改。
 */
/** 冒号也认全角的：中文里顺手就打成了那样 */
const DEF = /^(?:\[\^([^\]\s]+)\][:：]|<sup>(\d{1,3})<\/sup>(?=[ \t]))/

/** 整段是页底注释：`[^1]: …`，或旧稿里的 `<sup>1</sup> …`。 */
export const isFootnoteBlock = (block: string): boolean => DEF.test(block.trimStart())

export function renderableFragment(block: string): string {
  // 行内代码与围栏代码原样保留
  return block
    .split(/(```[\s\S]*?```|`[^`\n]*`)/)
    .map((part, i) =>
      i % 2
        ? part
        : part
            .replace(/^\[\^([^\]\s]+)\][:：][ \t]*/gm, '<sup>$1</sup> ')
            .replace(/\[\^([^\]\s]+)\]/g, '<sup data-footnote="$1">$1</sup>')
    )
    .join('')
}

/** 解析前把注释开头的全角冒号换成半角，Markdown 只认半角。一个字换一个字，位置都不变；代码里的不动。 */
export const halfColons = (text: string): string =>
  !text.includes(']：') ? text : text.split(/(^ {0,3}```[\s\S]*?^ {0,3}```)/m).map((part, i) => (i % 2 ? part : part.replace(/^( {0,3}\[\^[^\]\s]+\])：/gm, '$1:'))).join('')

/** 是不是注释由原文定：原文里哪几条是注释，译文里同号的开头就写成一样的 `[^1]: `。 */
export function copyNoteMarks(source: string, translation: string): string {
  if (!isFootnoteBlock(source)) return translation
  const notes = new Set([...source.matchAll(/^\s*\[\^([^\]\s]+)\][:：]/gm)].map((m) => m[1]))
  return translation.replace(/^([ \t]*)\[\^([^\]\s]+)\](?!:)[ \t]*[:：]?[ \t]*/gm, (all, lead: string, id: string) => (notes.has(id) ? `${lead}[^${id}]: ` : all))
}

/** 显示顺序：正文在前，页底注释排到最后；各自保持原有先后。 */
export function footnotesLast<T>(items: T[], text: (item: T) => string): T[] {
  return [...items.filter((x) => !isFootnoteBlock(text(x))), ...items.filter((x) => isFootnoteBlock(text(x)))]
}
