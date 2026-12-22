import { HighlightStyle, syntaxHighlighting } from '@codemirror/language'
import { tags as t } from '@lezer/highlight'

/**
 * 源码编辑的语法色：跟随应用主题的 CSS 变量，只用「字重 + 灰度 + 一个强调色」区分，
 * 不再用默认主题那套红绿蓝。标记符号（# > - * `）退到次要灰，正文保持前景色。
 */
export const sourceHighlight = syntaxHighlighting(
  HighlightStyle.define([
    { tag: [t.heading1, t.heading2, t.heading3, t.heading4, t.heading5, t.heading6], fontWeight: 'var(--source-bold, 700)', color: 'var(--foreground)' },
    { tag: t.strong, fontWeight: 'var(--source-bold, 700)' },
    { tag: t.emphasis, fontStyle: 'italic' },
    { tag: t.strikethrough, textDecoration: 'line-through', color: 'var(--muted-foreground)' },
    { tag: t.quote, color: 'var(--source-quote, var(--muted-foreground))' },
    { tag: [t.processingInstruction, t.contentSeparator, t.meta], color: 'var(--muted-foreground)' },
    { tag: [t.link, t.url], color: 'var(--signal)' },
    { tag: t.monospace, color: 'var(--foreground)', background: 'var(--muted)', fontFamily: 'var(--source-code-font, inherit)', fontSize: 'var(--source-code-size, inherit)' },
    { tag: [t.tagName, t.angleBracket, t.attributeName, t.attributeValue], color: 'var(--muted-foreground)' },
    { tag: [t.keyword, t.operator, t.number, t.bool, t.atom], color: 'var(--signal)' },
    { tag: [t.string, t.regexp, t.special(t.string)], color: 'color-mix(in oklch, var(--foreground) 72%, var(--signal))' },
    { tag: [t.comment, t.docComment], color: 'var(--muted-foreground)', fontStyle: 'italic' },
    { tag: [t.function(t.variableName), t.definition(t.variableName), t.typeName, t.className], color: 'var(--foreground)', fontWeight: '600' }
  ])
)
