/** 把出错的原因整理成给人看的一句：服务商返回什么就说什么，只去掉外壳和密钥。 */
import { scrub } from './redact'

/** 界面靠这个前缀认出是模型接口的问题 */
export const MODEL_ERROR = '模型接口出错'
const LIMIT = 400

const pick = (value: unknown): string | undefined => {
  if (typeof value === 'string') return value.trim() || undefined
  if (Array.isArray(value)) return pick(value[0])
  if (!value || typeof value !== 'object') return undefined
  const o = value as Record<string, unknown>
  return pick(o.error) ?? pick(o.message) ?? pick(o.detail) ?? pick(o.msg)
}

/** 「400 {"error":{"message":"…"}}」→「400 …」；网关的整页 HTML 只留标题。 */
function unwrap(text: string): string {
  const at = text.search(/[{[]/)
  if (at >= 0) {
    try {
      const inner = pick(JSON.parse(text.slice(at, Math.max(text.lastIndexOf('}'), text.lastIndexOf(']')) + 1)))
      if (inner) return text.slice(0, at) + (inner.startsWith('{') ? unwrap(inner) : inner)
    } catch { /* 不是 JSON，原样给出 */ }
  }
  const html = text.search(/<!doctype|<html/i)
  if (html < 0) return text
  const title = /<title>([^<]*)<\/title>/i.exec(text)?.[1] ?? text.slice(html).replace(/<(style|script)[\s\S]*?<\/\1>/gi, ' ').replace(/<[^>]*>/g, ' ')
  return text.slice(0, html) + title
}

export function reasonOf(e: unknown): string {
  let text = typeof e === 'string' ? e : e instanceof Error ? e.message : (pick(e) ?? String(e))
  // 连不上时外层只说 Connection error，真正的原因在 cause 里
  for (let cause = (e as { cause?: unknown } | null)?.cause, depth = 0; cause && depth < 4; cause = (cause as { cause?: unknown }).cause, depth++) {
    const inner = (cause as { message?: string }).message || (cause as { code?: string }).code
    if (inner && !text.includes(inner)) text += `（${inner}）`
  }
  const clean = scrub(unwrap(text)).replace(/\s+/g, ' ').trim()
    .replace(/^(\d{3}):?\s+(?:\1\s+)?/, '$1 ') // 「403: …」「403 403 …」统一成「403 …」
  return clean.length > LIMIT ? clean.slice(0, LIMIT) + '…' : clean || '没有返回原因'
}

/** 再试也没用的：地址、密钥、证书、额度、请求本身不对 */
const PERMANENT = /certificate|altnames|self.signed|\b(400|401|402|403|404|405|413|422)\b|unauthori|forbidden|api.?key|quota|insufficient|(Claude Code|Codex) 的.*额度|(Claude Code|Codex) 没有登录|没有找到 (Claude Code|Codex)|Codex 版本太旧/i
export const canRetry = (reason: string) => !PERMANENT.test(reason)

/** 要用户去处理的：密钥、额度、地址。换谁来做都一样，等处理好了从原处接着做 */
const ACCOUNT = /certificate|altnames|self.signed|\b(401|402|403|404)\b|unauthori|forbidden|api.?key|quota|insufficient|(Claude Code|Codex) 的.*额度|(Claude Code|Codex) 没有登录|没有找到 (Claude Code|Codex)|Codex 版本太旧/i
export const needsUser = (reason: string) => ACCOUNT.test(reason)

/** 重试时给人看的一句，不带原始报错 */
export function retryWords(reason: string, wait: number, attempt: number, max: number): string {
  const what = /没有回应|timed? ?out/i.test(reason) ? '模型太久没有回应' : /\b429\b|rate.?limit/i.test(reason) ? '接口限流' : /\b5\d\d\b|unavailable|overloaded/i.test(reason) ? '模型接口暂时出错' : '连接断了'
  return `${what}，${wait >= 60_000 ? Math.round(wait / 60_000) + ' 分钟' : Math.max(1, Math.round(wait / 1000)) + ' 秒'}后接着做（第 ${attempt}/${max} 次重试）`
}

export const modelError = (e: unknown) => `${MODEL_ERROR}：${reasonOf(e)}`
