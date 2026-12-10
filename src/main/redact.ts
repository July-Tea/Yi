/** 日志脱敏与参数摘要（纯函数，不依赖 Electron，便于测试）。 */
const secrets = new Set<string>()
/** 登记需要脱敏的值（API Key 等）。 */
export function registerSecrets(...values: (string | undefined)[]) {
  for (const v of values) if (v && v.length >= 6) secrets.add(v)
}

const PATTERNS: [RegExp, string][] = [
  [/Bearer\s+[\w.~+/=-]+/gi, 'Bearer ***'],
  [/(x-api-key["'\s:=]+)[\w.-]+/gi, '$1***'],
  [/\bsk-[A-Za-z0-9_-]{8,}/g, 'sk-***']
]

export function scrub(text: string): string {
  let out = text
  for (const s of secrets) out = out.split(s).join('***')
  for (const [re, to] of PATTERNS) out = out.replace(re, to)
  return out
}


/** 把参数压缩成可读的一行：长字符串只记长度，对象只记键。 */
export function summarize(value: unknown, depth = 0): unknown {
  if (typeof value === 'string') return value.length > 80 ? `<${value.length} chars>` : value
  if (Array.isArray(value)) return value.length > 8 ? `<array ${value.length}>` : value.map((v) => summarize(v, depth + 1))
  if (value && typeof value === 'object')
    return depth > 1 ? '<object>' : Object.fromEntries(Object.entries(value).map(([k, v]) => [k, summarize(v, depth + 1)]))
  return value
}

export const ms = (since: number) => Math.round(performance.now() - since)
