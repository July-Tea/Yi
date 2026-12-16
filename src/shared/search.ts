/** 查找与替换的匹配规则（纯函数）。 */
export interface SearchOptions {
  caseSensitive: boolean
  wholeWord: boolean
  regex: boolean
}

export interface Hit {
  start: number
  end: number
  /** 0 是整个匹配，其后是正则的捕获组 */
  groups: string[]
  named?: Record<string, string>
}

/** 中文没有词边界，全字匹配只约束字母与数字：「用GPT模型」里的 GPT 算整词。 */
const WORD = /[A-Za-z0-9_À-ɏ]/
const whole = (text: string, start: number, end: number) =>
  !(WORD.test(text[start] ?? '') && WORD.test(text[start - 1] ?? '')) && !(WORD.test(text[end - 1] ?? '') && WORD.test(text[end] ?? ''))

/** 查询词编译成匹配函数；空查询匹配不到任何东西，写错的正则返回 error。 */
export function compile(query: string, options: SearchOptions): { find(text: string): Hit[]; error?: string } {
  if (!query) return { find: () => [] }
  const source = options.regex ? query : query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const flags = options.caseSensitive ? 'gm' : 'gim'
  let re: RegExp
  try {
    try { re = new RegExp(source, flags + 'u') } catch { re = new RegExp(source, flags) } // u 模式不认 \- 之类的宽松写法
  } catch {
    return { find: () => [], error: '正则表达式有误' }
  }
  return {
    find(text) {
      const out: Hit[] = []
      for (const m of text.matchAll(re)) {
        const end = m.index + m[0].length
        if (end === m.index || (options.wholeWord && !whole(text, m.index, end))) continue
        out.push({ start: m.index, end, groups: Array.from(m, (g) => g ?? ''), named: m.groups })
      }
      return out
    }
  }
}

/** 替换串：正则模式下支持 $1、$<名字>、$&、$$ 与 \n、\t；普通模式原样插入。 */
export function expand(template: string, hit: Hit, regex: boolean): string {
  if (!regex) return template
  return template.replace(/\\([nt\\])|\$(\$|&|\d{1,2}|<([^>]*)>)/g, (all, esc: string | undefined, ref: string, name: string | undefined) => {
    if (esc) return esc === 'n' ? '\n' : esc === 't' ? '\t' : '\\'
    if (ref === '$') return '$'
    if (ref === '&') return hit.groups[0]
    if (name !== undefined) return hit.named ? (hit.named[name] ?? '') : all
    const n = Number(ref)
    if (n > 0 && n < hit.groups.length) return hit.groups[n]
    // $12 而只有 1 个组：按 $1 后面跟字符 2
    const first = Number(ref[0])
    return ref.length === 2 && first > 0 && first < hit.groups.length ? hit.groups[first] + ref[1] : all
  })
}

/** 一次替换若干处（hits 按位置升序、互不重叠）。 */
export function replaceHits(text: string, hits: Hit[], template: string, regex: boolean): string {
  let out = ''
  let last = 0
  for (const hit of hits) {
    out += text.slice(last, hit.start) + expand(template, hit, regex)
    last = hit.end
  }
  return out + text.slice(last)
}
