/**
 * 按段渲染时的脚注处理：引用和注释分在两段里，Markdown 解析器认不出来，
 * 会把 [^1] 原样显示、把注释整段吞掉。这里在渲染前改写，并让注释段排到文末。文档内容本身不改。
 */
const DEF = /^(?:\[\^([^\]\s]+)\]:|<sup>(\d{1,3})<\/sup>(?=[ \t]))/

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
            .replace(/^\[\^([^\]\s]+)\]:[ \t]*/gm, '<sup>$1</sup> ')
            .replace(/\[\^([^\]\s]+)\]/g, '<sup data-footnote="$1">$1</sup>')
    )
    .join('')
}

/** 显示顺序：正文在前，页底注释排到最后；各自保持原有先后。 */
export function footnotesLast<T>(items: T[], text: (item: T) => string): T[] {
  return [...items.filter((x) => !isFootnoteBlock(text(x))), ...items.filter((x) => isFootnoteBlock(text(x)))]
}
